import { Auth, deriveBaseUrl } from './auth.js';
import { connectFetchSSE } from './sse.js';

let inMemoryToken = '';
let chartJsPromise = null;

export const OpenHabApi = {
  _baseUrl: null,

  get baseUrl() {
    return this._baseUrl !== null ? this._baseUrl : this.getServerUrl();
  },

  set baseUrl(val) {
    this._baseUrl = val;
  },

  /**
   * Fetch all items with current states, types, and labels
   */
  async getItems() {
    const res = await fetch(`${this.baseUrl}/rest/items?recursive=false`, {
      headers: { 'Accept': 'application/json', ...this.getAuthHeaders() }
    });
    if (!res.ok) throw new Error(`Failed to fetch items (${res.status} ${res.statusText})`);
    return await res.json();
  },

  /**
   * Fetch detailed metadata for a single item
   */
  async getItem(itemName) {
    const res = await fetch(`${this.baseUrl}/rest/items/${encodeURIComponent(itemName)}`, {
      headers: { 'Accept': 'application/json', ...this.getAuthHeaders() }
    });
    if (!res.ok) throw new Error(`Item ${itemName} not found (${res.status})`);
    return await res.json();
  },

  /**
   * Send a command to an item (e.g. ON, OFF, 75, UP, DOWN)
   */
  async sendCommand(itemName, command) {
    const res = await fetch(`${this.baseUrl}/rest/items/${encodeURIComponent(itemName)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain',
        ...this.getAuthHeaders()
      },
      body: String(command)
    });
    if (!res.ok) throw new Error(`Failed to send command to ${itemName} (${res.status})`);
    return true;
  },

  /**
   * Post a state update to an item
   */
  async postUpdate(itemName, state) {
    const res = await fetch(`${this.baseUrl}/rest/items/${encodeURIComponent(itemName)}/state`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'text/plain',
        ...this.getAuthHeaders()
      },
      body: String(state)
    });
    if (!res.ok) throw new Error(`Failed to update state of ${itemName} (${res.status})`);
    return true;
  },

  /**
   * Fetch available persistence services (e.g. rrd4j, jdbc, mapdb)
   */
  async getPersistenceServices() {
    try {
      const res = await fetch(`${this.baseUrl}/rest/persistence`, {
        headers: {
          'Accept': 'application/json',
          ...this.getAuthHeaders()
        }
      });
      if (res.ok) {
        const raw = await res.json();
        if (Array.isArray(raw) && raw.length > 0) {
          return raw.map(s => {
            if (typeof s === 'string') {
              let label = s.toUpperCase();
              if (s === 'jdbc') label = 'JDBC (SQLite / Relational)';
              else if (s === 'rrd4j') label = 'RRD4J (Round-Robin Archive)';
              else if (s === 'mapdb') label = 'MapDB (Latest State)';
              return { id: s, label, isDefault: false };
            }
            return {
              id: s.id || s.serviceId || '',
              label: s.label || s.id || 'Persistence Service',
              isDefault: !!s.isDefault
            };
          });
        }
      }
    } catch (err) {
      console.warn('Could not query /rest/persistence directly:', err.message);
    }

    return [
      { id: 'jdbc', label: 'JDBC (SQLite / Relational)', isDefault: true },
      { id: 'rrd4j', label: 'RRD4J (Round-Robin Archive)', isDefault: false },
      { id: 'mapdb', label: 'MapDB (Latest State)', isDefault: false }
    ];
  },

  /**
   * Fetch items that have persistence configurations or recorded data
   */
  async getPersistenceItems(serviceId = '') {
    try {
      const query = serviceId ? `?serviceId=${encodeURIComponent(serviceId)}` : '';
      const res = await fetch(`${this.baseUrl}/rest/persistence/items${query}`, {
        headers: {
          'Accept': 'application/json',
          ...this.getAuthHeaders()
        }
      });
      if (res.status === 401 || res.status === 403) {
        this.lastPersistenceAuthError = true;
        return [];
      }
      if (res.ok) {
        this.lastPersistenceAuthError = false;
        const data = await res.json();
        if (Array.isArray(data)) return data;
      }
    } catch (err) {
      console.warn('Could not query /rest/persistence/items:', err.message);
    }
    return [];
  },

  /**
   * Discover all persisted items across available services
   */
  async getAllPersistedItemNames() {
    const names = new Set();
    const defaultList = await this.getPersistenceItems();
    for (const it of defaultList) {
      if (it.name) names.add(it.name);
    }

    for (const s of ['jdbc', 'rrd4j', 'mapdb']) {
      try {
        const list = await this.getPersistenceItems(s);
        for (const it of list) {
          if (it.name) names.add(it.name);
        }
      } catch (e) {
        // Ignore service-specific error
      }
    }

    return Array.from(names);
  },

  /**
   * Fetch historical time series data for an item
   */
  async getHistoricData(itemName, options = {}) {
    const params = new URLSearchParams();
    if (options.serviceId) params.append('serviceId', options.serviceId);
    if (options.starttime) params.append('starttime', options.starttime);
    if (options.endtime) params.append('endtime', options.endtime);
    if (options.pagelength) params.append('pagelength', options.pagelength);

    const qs = params.toString() ? `?${params.toString()}` : '';
    const url = `${this.baseUrl}/rest/persistence/items/${encodeURIComponent(itemName)}${qs}`;

    const res = await fetch(url, {
      headers: {
        'Accept': 'application/json',
        ...this.getAuthHeaders()
      }
    });

    if (!res.ok) throw new Error(`Failed to fetch persistence data for ${itemName} (${res.status})`);
    return await res.json();
  },

  /**
   * Connect to openHAB Server-Sent Events (SSE) stream for real-time reactivity
   */
  connectEvents(onEvent, onStatusChange) {
    const sseUrl = `${this.baseUrl}/rest/events?topics=openhab/items/*`;
    const handleRawEvent = (rawStr) => {
      try {
        const raw = JSON.parse(rawStr);
        const topic = raw.topic || '';
        const payload = typeof raw.payload === 'string' ? JSON.parse(raw.payload) : (raw.payload || {});

        const parts = topic.split('/');
        const subTopic = parts[3];
        const itemName = parts[2];

        const isCommand = topic.includes('/command');
        if (subTopic === 'state' || subTopic === 'statechanged' || isCommand) {
          const newState = payload.value !== undefined ? String(payload.value) : (payload.state !== undefined ? String(payload.state) : null);
          const oldState = payload.oldValue !== undefined ? String(payload.oldValue) : null;

          if (itemName && newState !== null && onEvent) {
            const eventType = raw.type || (subTopic === 'statechanged' ? 'ItemStateChangedEvent' : (isCommand ? 'ItemCommandEvent' : 'ItemStateEvent'));
            onEvent({
              type: eventType,
              itemName,
              state: newState,
              oldState,
              timestamp: new Date()
            });
          }
        }
      } catch (e) {
        // Ignore non-json system ping packets
      }
    };

    const conn = connectFetchSSE(sseUrl, {
      getHeaders: () => this.getAuthHeaders(),
      onOpen: () => {
        if (onStatusChange) onStatusChange('connected');
      },
      onEvent: (eventName, data) => {
        if (eventName === 'message') {
          handleRawEvent(data);
        }
      },
      onError: () => {
        if (onStatusChange) onStatusChange('disconnected');
      },
      onClose: () => {
        if (onStatusChange) onStatusChange('disconnected');
      },
      autoReconnect: true,
      reconnectDelayMs: 3000
    });

    return () => conn.close();
  },

  /**
   * Fetch non-secret Live Portal add-on configuration from openHAB
   */
  async getPortalConfig() {
    try {
      const res = await fetch(`${this.baseUrl}/rest/ui/liveportal/config`, {
        headers: { Accept: 'application/json', ...this.getAuthHeaders() }
      });
      if (res.ok) {
        return await res.json();
      }
    } catch (e) {
      console.warn('Could not load /rest/ui/liveportal/config, using defaults:', e);
    }
    return {
      version: 'dev',
      defaultTab: 'items',
      defaultTheme: 'openhab',
      defaultStateFormat: 'formatted',
      eventBufferLimit: 300,
      logTailLines: 150,
      enableEventsMonitor: true,
      enableLogViewer: true,
      enableMqttMonitor: true,
      discoverMqttBrokerThings: true,
      defaultMqttTopicFilter: '#',
      mqttMaxPayloadBytes: 32768,
      mqttSessionTimeoutMinutes: 30
    };
  },

  /**
   * Fetch server-configured MQTT brokers (no credentials)
   */
  async getMqttBrokers() {
    const res = await fetch(`${this.baseUrl}/rest/ui/liveportal/mqtt/brokers`, {
      headers: { Accept: 'application/json', ...this.getAuthHeaders() }
    });
    if (res.status === 401 || res.status === 403) {
      const err = new Error('Admin sign-in required for MQTT Monitor');
      err.status = res.status;
      throw err;
    }
    if (!res.ok) throw new Error(`Failed to fetch MQTT brokers (${res.status})`);
    return await res.json();
  },

  /**
   * Open server-proxied MQTT SSE stream for a single configured broker
   */
  connectMqttBroker(brokerId, topicFilter, handlers = {}) {
    return this.connectMqttBrokers([brokerId], topicFilter, handlers);
  },

  /**
   * Open a single multiplexed SSE stream across one or more configured MQTT brokers
   */
  connectMqttBrokers(brokerIds, topicFilter, handlers = {}) {
    const ids = Array.isArray(brokerIds) ? brokerIds.filter(Boolean) : [brokerIds].filter(Boolean);
    const params = new URLSearchParams();
    for (const id of ids) {
      params.append('broker', id);
    }
    if (topicFilter) params.set('topic', topicFilter);
    const url = `${this.baseUrl}/rest/ui/liveportal/mqtt/events?${params.toString()}`;
    return connectFetchSSE(url, {
      getHeaders: () => this.getAuthHeaders(),
      onOpen: handlers.onOpen,
      onEvent: (eventName, data) => {
        try {
          const parsed = JSON.parse(data);
          if (eventName === 'message' && handlers.onMessage) handlers.onMessage(parsed);
          else if (eventName === 'status' && handlers.onStatus) handlers.onStatus(parsed);
          else if (eventName === 'timeout' && handlers.onTimeout) handlers.onTimeout(parsed);
          else if (eventName === 'alive' && handlers.onAlive) handlers.onAlive(parsed);
        } catch (e) {
          // ignore malformed event
        }
      },
      onError: handlers.onError,
      onClose: handlers.onClose,
      autoReconnect: true,
      reconnectDelayMs: 4000
    });
  },

  /**
   * Publish an MQTT message via the server-side proxy
   */
  async publishMqttMessage(brokerId, { topic, payload, qos = 0, retain = false }) {
    const res = await fetch(`${this.baseUrl}/rest/ui/liveportal/mqtt/brokers/${encodeURIComponent(brokerId)}/publish`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...this.getAuthHeaders()
      },
      body: JSON.stringify({ topic, payload, qos, retain })
    });
    if (!res.ok) throw new Error(`MQTT publish failed (${res.status})`);
    return await res.json();
  },

  /**
   * Lazy-load Chart.js on demand (avoids blocking initial page parse)
   */
  loadChartJs() {
    if (typeof window !== 'undefined' && window.Chart) {
      return Promise.resolve(window.Chart);
    }
    if (!chartJsPromise) {
      chartJsPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'js/vendor/chart.js';
        script.async = true;
        script.onload = () => resolve(window.Chart);
        script.onerror = (err) => {
          chartJsPromise = null;
          reject(err);
        };
        document.head.appendChild(script);
      });
    }
    return chartJsPromise;
  },

  /**
   * Get configured openHAB server base URL (auto-detects reverse-proxy subpaths before /liveportal)
   */
  getServerUrl() {
    if (typeof localStorage !== 'undefined') {
      const url = localStorage.getItem('openhab_server_url');
      if (url !== null && url !== undefined && url.trim() !== '') {
        return url.trim().replace(/\/+$/, '');
      }
    }
    return deriveBaseUrl();
  },

  /**
   * Check if the application is running in sidecar proxy / SSO mode
   */
  isProxyMode() {
    // If running directly on openHAB native ports (8080, 8443), it's direct mode unless explicitly set to /api
    if (typeof window !== 'undefined' && window.location) {
      const port = String(window.location.port || '');
      if ((port === '8080' || port === '8443') && this.getServerUrl() !== '/api') {
        return false;
      }
    }
    return this.getServerUrl() === '/api';
  },

  /**
   * Test connection to openHAB instance with optional serverUrl and token
   */
  async testConnection(serverUrl, token) {
    const targetUrl = (serverUrl && serverUrl.trim())
      ? serverUrl.trim().replace(/\/+$/, '')
      : this.getServerUrl();
    const effectiveToken = (token !== undefined && token !== null)
      ? token.trim()
      : this.getApiToken();

    const headers = { 'Accept': 'application/json' };
    if (effectiveToken) {
      if (effectiveToken.includes(':')) {
        headers['Authorization'] = `Basic ${btoa(effectiveToken)}`;
      } else {
        headers['Authorization'] = `Bearer ${effectiveToken}`;
      }
    }

    const testEndpoint = `${targetUrl}/rest/`;
    const res = await fetch(testEndpoint, { headers });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new Error(`Authentication failed (${res.status} ${res.statusText}). Check your API Token.`);
      }
      throw new Error(`Server returned HTTP ${res.status} (${res.statusText})`);
    }

    let version = 'openHAB';
    try {
      const data = await res.json();
      if (data && data.version) {
        version = `openHAB ${data.version}`;
      }
    } catch {
      // Non-fatal if JSON parsing fails
    }

    return { ok: true, version, url: targetUrl || (typeof window !== 'undefined' ? window.location.origin : '') };
  },

  /**
   * Set or or clear configured openHAB server base URL in localStorage
   */
  setServerUrl(url) {
    if (typeof localStorage !== 'undefined') {
      if (url && url.trim()) {
        const cleaned = url.trim().replace(/\/+$/, '');
        localStorage.setItem('openhab_server_url', cleaned);
      } else {
        localStorage.removeItem('openhab_server_url');
      }
    }
  },

  /**
   * Get configured openHAB token (prefers native OAuth2 access token, falls back to manual API token)
   */
  getApiToken() {
    const oauthToken = Auth.getAccessToken();
    if (oauthToken) {
      return oauthToken;
    }
    if (inMemoryToken) {
      return inMemoryToken;
    }
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem('openhab_api_token') || '';
    }
    return '';
  },

  /**
   * Set or clear optional manual openHAB API token in localStorage
   */
  async setApiToken(token) {
    const cleanToken = (token && token.trim()) ? token.trim() : '';
    inMemoryToken = cleanToken;
    if (typeof localStorage !== 'undefined') {
      if (cleanToken) {
        localStorage.setItem('openhab_api_token', cleanToken);
      } else {
        localStorage.removeItem('openhab_api_token');
      }
    }
  },

  /**
   * Helper to return Authorization / X-OPENHAB-TOKEN header
   */
  getAuthHeaders() {
    if (Auth.isAuthenticated()) {
      return Auth.getAuthHeaders();
    }
    const token = this.getApiToken();
    if (!token) return {};
    if (token.includes(':')) {
      return { 'Authorization': `Basic ${btoa(token)}` };
    }
    return { 'Authorization': `Bearer ${token}` };
  },

  /**
   * Fetch all configured loggers and their logging levels from /rest/logging
   */
  async getLoggers() {
    try {
      const headers = { 'Accept': 'application/json', ...this.getAuthHeaders() };
      const res = await fetch(`${this.baseUrl}/rest/logging`, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return Array.isArray(data) ? data : (data.loggers || []);
    } catch (err) {
      console.warn('Could not fetch loggers from /rest/logging:', err.message);
      return [];
    }
  },

  /**
   * Set or update logger level via /rest/logging/{loggerName}
   */
  async setLoggerLevel(loggerName, level) {
    const authHeaders = this.getAuthHeaders();
    const res = await fetch(`${this.baseUrl}/rest/logging/${encodeURIComponent(loggerName)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', ...authHeaders },
      body: JSON.stringify({ loggerName, level })
    });
    if (!res.ok) {
      const altRes = await fetch(`${this.baseUrl}/rest/logging`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ loggerName, level })
      });
      if (!altRes.ok) throw new Error(`Failed to set logger level (${res.status})`);
    }
    return true;
  },

  /**
   * Reset logger level to default via /rest/logging/{loggerName}
   */
  async resetLogger(loggerName) {
    const res = await fetch(`${this.baseUrl}/rest/logging/${encodeURIComponent(loggerName)}`, {
      method: 'DELETE',
      headers: this.getAuthHeaders()
    });
    return res.ok;
  },

  /**
   * Build WebSocket URL and subprotocol list for /ws/logs
   */
  _buildLogsWebSocketConfig(token) {
    const serverUrl = this.getServerUrl();
    let wsProtocol = (typeof window !== 'undefined' && window.location && window.location.protocol === 'https:') ? 'wss:' : 'ws:';
    let wsHost = (typeof window !== 'undefined' && window.location && window.location.host) ? window.location.host : 'localhost:8080';
    let wsBasePath = '/ws/logs';

    if (serverUrl) {
      if (serverUrl.startsWith('/')) {
        wsBasePath = `${serverUrl.replace(/\/+$/, '')}/ws/logs`;
      } else {
        try {
          const parsed = new URL(serverUrl);
          wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
          wsHost = parsed.host;
        } catch (e) {
          console.warn('Invalid serverUrl for WebSocket:', serverUrl);
        }
      }
    }

    let wsUrl = `${wsProtocol}//${wsHost}${wsBasePath}`;
    let protocols = [];
    if (token) {
      const encodedToken = token.includes(':') ? btoa(token) : token;
      wsUrl += `?accessToken=${encodeURIComponent(encodedToken)}`;
      const b64Subprotocol = btoa(token).replace(/=/g, '');
      protocols = ['org.openhab.ws.protocol.default', `org.openhab.ws.accessToken.base64.${b64Subprotocol}`];
    }
    return { wsUrl, protocols };
  },

  /**
   * Parse and dispatch a WebSocket log frame to the caller's callback
   */
  _dispatchLogFrame(rawData, onLog) {
    if (!onLog) return;
    try {
      const data = JSON.parse(rawData);
      if (Array.isArray(data)) {
        for (const entry of data) onLog(entry);
      } else if (typeof data === 'object' && data !== null) {
        onLog(data);
      }
    } catch {
      if (rawData) {
        onLog({
          timestamp: Date.now(),
          level: 'INFO',
          logger: 'openhab',
          message: String(rawData)
        });
      }
    }
  },

  /**
   * Connect to openHAB WebSocket log streaming service (/ws/logs)
   */
  connectLogs(options = {}, onLog, onStatusChange) {
    let ws = null;
    let reconnectTimeout = null;
    let keepaliveTimer = null;
    let isExplicitClose = false;
    let hasReceivedMessage = false;

    const stopKeepalive = () => {
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
    };

    const startKeepalive = () => {
      stopKeepalive();
      // openHAB LogWebSocket expects '{}' keepalive frames before Jetty's 10s idle timeout
      keepaliveTimer = setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          try {
            ws.send('{}');
          } catch {
            stopKeepalive();
          }
        }
      }, 9000);
    };

    const scheduleReconnect = () => {
      clearTimeout(reconnectTimeout);
      reconnectTimeout = setTimeout(connect, 5000);
    };

    const connect = () => {
      try {
        stopKeepalive();
        if (ws) ws.close();
        if (onStatusChange) onStatusChange('connecting');

        const token = options.token || this.getApiToken();
        const { wsUrl, protocols } = this._buildLogsWebSocketConfig(token);

        try {
          ws = protocols.length > 0 ? new WebSocket(wsUrl, protocols) : new WebSocket(wsUrl);
        } catch {
          ws = new WebSocket(wsUrl);
        }

        ws.onopen = () => {
          if (onStatusChange) onStatusChange('connected');
          const filterPayload = {
            loglevel: options.loglevel || 'ALL',
            tail: options.tail || 150
          };
          if (options.logger) filterPayload.logger = options.logger;
          ws.send(JSON.stringify(filterPayload));
          startKeepalive();
        };

        ws.onmessage = (event) => {
          hasReceivedMessage = true;
          this._dispatchLogFrame(event.data, onLog);
        };

        ws.onerror = () => {
          if (isExplicitClose || !onStatusChange) return;
          onStatusChange(!token && !this.isProxyMode() ? 'auth_required' : 'error');
        };

        ws.onclose = (event) => {
          stopKeepalive();
          if (isExplicitClose) {
            if (onStatusChange) onStatusChange('closed');
            return;
          }
          const authFailed = event.code === 1008 || event.code === 4401 || event.code === 4403
            || (!token && !this.isProxyMode() && !hasReceivedMessage);
          if (onStatusChange) {
            onStatusChange(authFailed ? 'auth_required' : 'disconnected');
          }
          if (token || this.isProxyMode() || hasReceivedMessage) {
            scheduleReconnect();
          }
        };
      } catch {
        if (onStatusChange) onStatusChange('disconnected');
        if (!isExplicitClose && (this.getApiToken() || this.isProxyMode())) {
          scheduleReconnect();
        }
      }
    };

    connect();

    return {
      sendFilter: (newFilter) => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(newFilter));
        }
      },
      close: () => {
        isExplicitClose = true;
        stopKeepalive();
        clearTimeout(reconnectTimeout);
        if (ws) ws.close();
      },
      reconnect: () => {
        isExplicitClose = false;
        hasReceivedMessage = false;
        connect();
      }
    };
  }
};

if (typeof window !== 'undefined') {
  window.OpenHabApi = OpenHabApi;
}

export default OpenHabApi;
