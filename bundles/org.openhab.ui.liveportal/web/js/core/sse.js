/**
 * Lightweight Fetch-based SSE Client with Auth Headers & 401 Refresh Support
 *
 * Unlike native EventSource, this attaches `Authorization` / `X-OPENHAB-TOKEN` headers,
 * parses named SSE events (`alive`, `timeout`, `status`, `message`), and supports clean AbortController teardown.
 */
import { Auth } from './auth.js';

export function connectFetchSSE(url, options = {}) {
  const {
    getHeaders = () => Auth.getAuthHeaders(),
    onOpen,
    onEvent,
    onError,
    onClose,
    autoReconnect = true,
    reconnectDelayMs = 3000
  } = options;

  let controller = null;
  let reconnectTimer = null;
  let closed = false;
  let stopReconnect = false;

  async function start() {
    if (closed) return;
    controller = new AbortController();
    try {
      const headers = {
        Accept: 'text/event-stream',
        'Cache-Control': 'no-cache',
        ...getHeaders()
      };
      const res = await fetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal
      });

      if (res.status === 401) {
        const refreshed = await Auth.refreshAccessToken();
        if (refreshed && !closed) {
          scheduleReconnect(500);
          return;
        }
        if (onError) onError(new Error('Unauthorized (401)'), 401);
        stopReconnect = true;
        return;
      }

      if (res.status === 403 || res.status === 404) {
        if (onError) onError(new Error(`HTTP ${res.status}`), res.status);
        stopReconnect = true;
        return;
      }

      if (!res.ok || !res.body) {
        throw new Error(`SSE HTTP ${res.status}`);
      }

      if (onOpen) onOpen();

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let eventName = 'message';
      let dataLines = [];

      const flushEvent = () => {
        if (dataLines.length === 0) return;
        const data = dataLines.join('\n');
        const currentName = eventName || 'message';
        eventName = 'message';
        dataLines = [];
        if (currentName === 'timeout') {
          stopReconnect = true;
        }
        if (onEvent) {
          onEvent(currentName, data);
        }
      };

      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line === '') {
            flushEvent();
          } else if (line.startsWith(':')) {
            // SSE comment / heartbeat
          } else if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
      }
      flushEvent();

      if (!closed) {
        if (onClose) onClose();
        if (autoReconnect && !stopReconnect) {
          scheduleReconnect(reconnectDelayMs);
        }
      }
    } catch (err) {
      if (closed || (err && err.name === 'AbortError')) {
        return;
      }
      if (onError) onError(err, 0);
      if (autoReconnect && !stopReconnect) {
        scheduleReconnect(reconnectDelayMs);
      }
    }
  }

  function scheduleReconnect(delay) {
    clearTimeout(reconnectTimer);
    if (closed || stopReconnect) return;
    reconnectTimer = setTimeout(() => {
      start();
    }, delay);
  }

  start();

  return {
    close() {
      closed = true;
      clearTimeout(reconnectTimer);
      if (controller) {
        try {
          controller.abort();
        } catch (e) {
          // ignore
        }
      }
    }
  };
}
