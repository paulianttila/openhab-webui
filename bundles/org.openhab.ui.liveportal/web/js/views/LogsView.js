/**
 * Log Viewer & Logger Level Manager View
 */
import { OpenHabApi } from '../core/api.js';
import { Auth } from '../core/auth.js';
import { escapeHtml, downloadFile, formatBytes, estimateLogBytes, getTabHeapMemory } from '../core/utils.js';
import { Icons } from '../core/icons.js';

export class LogsView {
  constructor() {
    this.logs = [];
    const savedMax = typeof localStorage !== 'undefined' ? parseInt(localStorage.getItem('openhab_logs_max_buffer'), 10) : NaN;
    this.maxLogs = !isNaN(savedMax) && savedMax > 0 ? savedMax : 1000;
    this.totalBytes = 0;
    this.isPaused = false;
    this.followTail = true;
    this.levelFilter = 'ALL';
    this.searchQuery = '';
    this.loggers = [];
    this.loggerSearchQuery = '';
    this.isLoggerPanelOpen = false;
    this.wsClient = null;
    this.connectionStatus = 'closed';
    this.userDisconnected = false;
    this.logTimestamps = [];
    this.rateInterval = null;
  }

  mount() {
    this.bindEvents();
    const bufferSelect = document.getElementById('log-buffer-limit');
    if (bufferSelect) bufferSelect.value = String(this.maxLogs);
    this.startRateTracker();
    // Lazy-connect: do not open /ws/logs until the Log Viewer tab is opened or the user clicks WS/Connect
    this.updateStatusBadge(OpenHabApi.getApiToken() ? 'closed' : 'auth_required', true);
  }

  onTabActivated() {
    if (!OpenHabApi.getApiToken()) {
      this.updateStatusBadge('auth_required');
      return;
    }
    if (!this.wsClient && !this.userDisconnected) {
      this.connectLogStream();
    } else {
      this.render();
    }
  }

  connectLogStream() {
    if (this.wsClient) {
      this.wsClient.close();
      this.wsClient = null;
    }
    this.userDisconnected = false;
    this.updateStatusBadge('connecting');
    const initialTail = Math.min(Math.max(this.maxLogs, 150), 1000);
    this.wsClient = OpenHabApi.connectLogs(
      { loglevel: 'ALL', tail: initialTail },
      (entry) => this.addLog(entry),
      (status) => this.updateStatusBadge(status)
    );
  }

  disconnectLogStream() {
    this.userDisconnected = true;
    if (this.wsClient) {
      this.wsClient.close();
      this.wsClient = null;
    }
    this.updateStatusBadge('closed');
  }

  toggleLogConnection() {
    if (this.connectionStatus === 'connected' || this.connectionStatus === 'connecting') {
      this.disconnectLogStream();
      return;
    }
    if (!OpenHabApi.getApiToken()) {
      if (window.App && typeof window.App.switchTab === 'function') {
        window.App.switchTab('logs');
      }
      this.showAuthPrompt();
      return;
    }
    this.connectLogStream();
  }

  updateStatusBadge(status, silent = false) {
    this.connectionStatus = status;
    const headerBadge = document.getElementById('header-ws-badge');
    const headerText = document.getElementById('header-ws-text');
    const toggleBtn = document.getElementById('btn-toggle-ws-connect');

    if (headerBadge && headerText) {
      if (status === 'connected') {
        headerBadge.className = 'connection-badge connected';
        headerText.textContent = 'WS';
        headerBadge.title = 'openHAB Log Stream (WebSocket /ws/logs): Connected (Click to disconnect)';
      } else if (status === 'connecting') {
        headerBadge.className = 'connection-badge connecting';
        headerText.textContent = 'WS';
        headerBadge.title = 'openHAB Log Stream (WebSocket /ws/logs): Connecting... (Click to cancel)';
      } else if (status === 'auth_required') {
        headerBadge.className = 'connection-badge auth-required';
        headerText.textContent = 'WS 🔑';
        headerBadge.title = 'openHAB Log Stream: Admin Sign-in Required (Click to sign in)';
      } else if (status === 'closed') {
        headerBadge.className = 'connection-badge closed';
        headerText.textContent = 'WS';
        headerBadge.title = 'openHAB Log Stream (WebSocket /ws/logs): Disconnected (Click to connect)';
      } else {
        headerBadge.className = 'connection-badge disconnected';
        headerText.textContent = 'WS ⚠️';
        headerBadge.title = 'openHAB Log Stream: Connection Error (Click to reconnect)';
      }
    }

    if (toggleBtn) {
      const isActive = status === 'connected' || status === 'connecting';
      if (status === 'auth_required') {
        toggleBtn.title = 'Admin sign-in required for /ws/logs (Click to sign in)';
        toggleBtn.style.color = 'var(--accent-amber)';
        toggleBtn.style.borderColor = 'rgba(245, 158, 11, 0.45)';
      } else if (isActive) {
        toggleBtn.title = 'Disconnect log WebSocket stream (/ws/logs)';
        toggleBtn.style.color = 'var(--accent-emerald)';
        toggleBtn.style.borderColor = 'rgba(16, 185, 129, 0.45)';
      } else {
        toggleBtn.title = 'Connect log WebSocket stream (/ws/logs)';
        toggleBtn.style.color = '';
        toggleBtn.style.borderColor = '';
      }
      toggleBtn.setAttribute('aria-label', toggleBtn.title);
    }

    if (silent) return;

    if (status === 'auth_required') {
      this.showAuthPrompt();
    } else if (status === 'error' || status === 'disconnected') {
      if (this.logs.length === 0) {
        this.showConnectionError();
      }
    }
  }

  openTokenModal() {
    if (typeof window !== 'undefined' && window.openAuthTokenModal) {
      window.openAuthTokenModal();
    } else {
      const modal = document.getElementById('modal-auth-token');
      const inputToken = document.getElementById('modal-token-input');
      const inputServer = document.getElementById('modal-server-url-input');
      if (!modal) return;
      if (inputToken) inputToken.value = OpenHabApi.getApiToken();
      if (inputServer) inputServer.value = OpenHabApi.getServerUrl();
      modal.style.display = 'flex';
      if (inputServer && !inputServer.value) setTimeout(() => inputServer.focus(), 60);
      else if (inputToken) setTimeout(() => inputToken.focus(), 60);
    }
  }

  closeTokenModal() {
    if (typeof window !== 'undefined' && window.closeAuthTokenModal) {
      window.closeAuthTokenModal();
    } else {
      const modal = document.getElementById('modal-auth-token');
      if (modal) modal.style.display = 'none';
    }
  }

  showAuthPrompt() {
    const consoleEl = document.getElementById('log-console-output');
    if (!consoleEl || this.logs.length > 0) return;

    const currentToken = OpenHabApi.getApiToken();

    consoleEl.innerHTML = `
      <div class="log-auth-prompt" style="padding: 2.25rem 1.5rem; text-align: center; max-width: 520px; margin: 2.5rem auto; background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-lg); box-shadow: var(--shadow-card);">
        <div style="font-size: 2.25rem; margin-bottom: 0.75rem;">🔒</div>
        <h3 style="font-size: 1.15rem; font-weight: 700; color: var(--text-main); margin-bottom: 0.5rem;">
          Admin Authentication Required
        </h3>
        <p style="font-size: 0.85rem; color: var(--text-muted); line-height: 1.5; margin-bottom: 1.25rem;">
          openHAB's log stream (<code style="color: var(--accent-cyan); background: var(--bg-input); padding: 0.15rem 0.35rem; border-radius: 4px;">/ws/logs</code>) and logger manager (<code style="color: var(--accent-cyan); background: var(--bg-input); padding: 0.15rem 0.35rem; border-radius: 4px;">/rest/logging</code>) require administrator privileges.
        </p>
        <div style="margin-bottom: 1rem;">
          <button class="btn-export" id="btn-log-oauth-signin" style="background: var(--accent); color: var(--accent-on-solid); font-weight: 700; padding: 0.55rem 1.25rem; border-color: transparent;">
            Sign in with openHAB
          </button>
        </div>
        <div style="display: flex; gap: 0.5rem; margin-bottom: 0.75rem; align-items: center;">
          <input type="password" id="input-api-token" class="form-input" placeholder="Or paste openHAB API Token (oh.admin.xyz...)" style="flex: 1;" value="${escapeHtml(currentToken)}" />
          <button class="btn-export" id="btn-save-api-token" style="background: var(--accent-soft-bg); color: var(--accent-cyan); font-weight: 600; border-color: var(--accent-soft-border);">
            Connect
          </button>
        </div>
        <p style="font-size: 0.75rem; color: var(--text-dim); line-height: 1.4;">
          Sign in with your openHAB administrator account, or generate an API Token under <strong>Profile → API Tokens</strong>.
        </p>
      </div>
    `;

    const oauthBtn = document.getElementById('btn-log-oauth-signin');
    if (oauthBtn) {
      oauthBtn.addEventListener('click', () => Auth.signIn());
    }

    const tokenInput = document.getElementById('input-api-token');
    const saveBtn = document.getElementById('btn-save-api-token');
    if (saveBtn && tokenInput) {
      saveBtn.addEventListener('click', () => {
        const val = tokenInput.value.trim();
        OpenHabApi.setApiToken(val);
        if (this.wsClient) {
          this.wsClient.close();
        }
        this.connectLogStream();
        if (this.isLoggerPanelOpen) {
          this.loadLoggers();
        }
      });
      tokenInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          saveBtn.click();
        }
      });
    }
  }

  showConnectionError() {
    const consoleEl = document.getElementById('log-console-output');
    if (!consoleEl || this.logs.length > 0) return;

    const serverUrl = OpenHabApi.getServerUrl() || (typeof window !== 'undefined' ? window.location.origin : 'openHAB');
    const hasToken = Boolean(OpenHabApi.getApiToken());

    consoleEl.innerHTML = `
      <div class="log-auth-prompt" style="padding: 2.5rem 1.5rem; text-align: center; max-width: 580px; margin: 3rem auto; background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-lg); box-shadow: var(--shadow-card);">
        <div style="font-size: 2.25rem; margin-bottom: 0.75rem;">⚠️</div>
        <h3 style="font-size: 1.15rem; font-weight: 700; color: var(--accent-rose); margin-bottom: 0.5rem;">
          Log Stream Connection Failed
        </h3>
        <p style="font-size: 0.85rem; color: var(--text-muted); line-height: 1.5; margin-bottom: 1rem;">
          WebSocket connection to <code style="color: var(--accent-text); background: var(--bg-input); padding: 0.15rem 0.35rem; border-radius: 4px;">/ws/logs</code> on <strong>${escapeHtml(serverUrl)}</strong> failed.
        </p>

        <div style="text-align: left; font-size: 0.8rem; color: var(--text-muted); line-height: 1.5; background: var(--bg-subtle); padding: 1rem; border-radius: 6px; margin-bottom: 1.25rem; border-left: 3px solid var(--accent-amber);">
          <strong style="color: var(--text-main);">Common causes:</strong>
          <ul style="margin: 0.4rem 0 0 1.2rem; padding: 0;">
            <li style="margin-bottom: 0.4rem;">
              <strong>Admin authentication required:</strong> openHAB's log stream requires administrator privileges.
              ${!hasToken ? '<br><span style="color: var(--accent-amber);">⚠️ You are not currently signed in.</span>' : '<br><span style="color: var(--accent-emerald);">✓ Credentials are set, but the connection was rejected or interrupted.</span>'}
            </li>
            <li>
              <strong>Reverse proxy WebSocket forwarding:</strong> If using Nginx, Caddy, or another proxy in front of <code>${escapeHtml(serverUrl)}</code>, ensure WebSocket upgrades are forwarded for <code>/ws/</code> (<code>Upgrade</code> and <code>Connection: upgrade</code> headers).
            </li>
          </ul>
        </div>

        <div style="display: flex; gap: 0.5rem; justify-content: center; align-items: center;">
          <button class="btn-export" id="btn-reconnect-logs" style="background: var(--accent); color: var(--accent-on-solid); font-weight: 700; padding: 0.55rem 1rem; border-color: transparent;">
            Reconnect
          </button>
          <button class="btn-export" id="btn-open-settings-logs" style="padding: 0.55rem 1rem;">
            Settings ⚙️
          </button>
        </div>
      </div>
    `;

    const btnReconnect = document.getElementById('btn-reconnect-logs');
    if (btnReconnect) {
      btnReconnect.addEventListener('click', () => {
        this.connectLogStream();
      });
    }

    const btnSettings = document.getElementById('btn-open-settings-logs');
    if (btnSettings) {
      btnSettings.addEventListener('click', () => {
        this.openTokenModal();
      });
    }
  }

  promptApiToken() {
    this.openTokenModal();
  }

  addLog(raw) {
    if (this.isPaused) return;

    let timestamp = raw.timestamp || raw.time || Date.now();
    if (typeof timestamp === 'number' && timestamp < 1e12) timestamp *= 1000;
    const dateObj = new Date(timestamp);
    const timeStr = isNaN(dateObj.getTime()) ? '' : dateObj.toTimeString().split(' ')[0];

    const level = (raw.level || 'INFO').toUpperCase();
    const logger = raw.logger || raw.loggerName || 'openhab';
    const message = raw.message || raw.msg || (typeof raw === 'string' ? raw : JSON.stringify(raw));

    const entry = {
      timestamp: timeStr,
      rawTime: timestamp,
      level,
      logger,
      message
    };

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.logTimestamps.push(now);
    this.updateRateBadge();

    this.logs.push(entry);
    this.totalBytes += estimateLogBytes(entry);

    if (this.logs.length > this.maxLogs) {
      const shifted = this.logs.shift();
      if (shifted) {
        this.totalBytes -= estimateLogBytes(shifted);
      }
    }
    if (this.totalBytes < 0) this.totalBytes = 0;

    this.updateBadges();
    this.appendEntryToConsole(entry);
  }

  updateBadges() {
    const counter = document.getElementById('log-counter');
    if (counter) counter.textContent = `${this.logs.length} / ${this.maxLogs} lines`;

    const memBadge = document.getElementById('log-memory-badge');
    if (memBadge) {
      const formatted = formatBytes(this.totalBytes);
      memBadge.textContent = `~${formatted}`;
      const heap = getTabHeapMemory();
      const heapStr = heap ? ` | Tab Heap: ${formatBytes(heap)}` : '';
      memBadge.title = `Estimated in-memory buffer: ${formatted} (${this.logs.length} lines)${heapStr}`;
    }
  }

  startRateTracker() {
    if (this.rateInterval) clearInterval(this.rateInterval);
    this.rateInterval = setInterval(() => this.updateRateBadge(), 500);
  }

  updateRateBadge() {
    const rateBadge = document.getElementById('log-rate-badge');
    if (!rateBadge) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    while (this.logTimestamps.length > 0 && this.logTimestamps[0] < now - 2000) {
      this.logTimestamps.shift();
    }
    const ratePerSec = this.logTimestamps.length / 2;
    const rate = Math.round(ratePerSec * 60);
    rateBadge.textContent = `${rate} msg/min`;
    rateBadge.title = `Current log arrival rate: ${rate} msg/min (measured over 2s rolling window)`;

    if (rate > 3000) {
      rateBadge.style.background = 'rgba(245, 158, 11, 0.15)';
      rateBadge.style.color = 'var(--accent-amber)';
    } else if (rate > 0) {
      rateBadge.style.background = 'rgba(16, 185, 129, 0.15)';
      rateBadge.style.color = 'var(--accent-emerald)';
    } else {
      rateBadge.style.background = 'rgba(255, 255, 255, 0.06)';
      rateBadge.style.color = 'var(--text-dim)';
    }
  }

  appendEntryToConsole(entry) {
    const consoleEl = document.getElementById('log-console-output');
    if (!consoleEl) return;

    const emptyState = consoleEl.querySelector('.log-empty-state');
    if (emptyState) consoleEl.innerHTML = '';

    if (this.levelFilter !== 'ALL' && entry.level !== this.levelFilter) return;
    if (this.searchQuery) {
      const q = this.searchQuery;
      if (!entry.message.toLowerCase().includes(q) && !entry.logger.toLowerCase().includes(q)) return;
    }

    const row = document.createElement('div');
    row.className = `log-entry ${entry.level === 'ERROR' ? 'level-row-error' : (entry.level === 'WARN' ? 'level-row-warn' : '')}`;

    let levelClass = 'level-info';
    if (entry.level === 'ERROR') levelClass = 'level-error';
    else if (entry.level === 'WARN') levelClass = 'level-warn';
    else if (entry.level === 'DEBUG') levelClass = 'level-debug';
    else if (entry.level === 'TRACE') levelClass = 'level-trace';

    row.innerHTML = `
      <span class="log-time">${entry.timestamp}</span>
      <span class="log-level ${levelClass}">${entry.level}</span>
      <span class="log-logger" title="${entry.logger}">${entry.logger}</span>
      <span class="log-msg">${escapeHtml(entry.message)}</span>
    `;

    const loggerEl = row.querySelector('.log-logger');
    if (loggerEl) {
      loggerEl.addEventListener('click', () => {
        const searchInput = document.getElementById('log-search-input');
        if (searchInput) {
          searchInput.value = entry.logger;
          this.searchQuery = entry.logger.toLowerCase();
          this.render();
        }
      });
    }

    consoleEl.appendChild(row);

    while (consoleEl.children.length > this.maxLogs) {
      consoleEl.removeChild(consoleEl.firstChild);
    }

    if (this.followTail) {
      consoleEl.scrollTop = consoleEl.scrollHeight;
    }
  }

  render() {
    const consoleEl = document.getElementById('log-console-output');
    if (!consoleEl) return;

    this.updateBadges();

    const filtered = this.logs.filter(entry => {
      if (this.levelFilter !== 'ALL' && entry.level !== this.levelFilter) {
        return false;
      }
      if (this.searchQuery) {
        const q = this.searchQuery;
        return entry.message.toLowerCase().includes(q) || entry.logger.toLowerCase().includes(q);
      }
      return true;
    });

    if (filtered.length === 0) {
      if (this.logs.length === 0) {
        if (this.connectionStatus === 'auth_required' || !OpenHabApi.getApiToken()) {
          this.showAuthPrompt();
          return;
        }
        if (this.connectionStatus === 'error' || this.connectionStatus === 'disconnected') {
          this.showConnectionError();
          return;
        }
        if (this.connectionStatus === 'connecting') {
          consoleEl.innerHTML = `
            <div class="log-empty-state">
              <span class="pulse-dot" style="width: 14px; height: 14px; background-color: var(--accent-cyan); margin-bottom: 0.75rem;"></span>
              <p>Connecting to openHAB log stream (/ws/logs)...</p>
            </div>
          `;
          return;
        }
      }
      consoleEl.innerHTML = `
        <div class="log-empty-state">
          <svg style="width: 44px; height: 44px; fill: currentColor; margin-bottom: 0.5rem;" viewBox="0 0 24 24">
            <path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-5 14H7v-2h7v2zm3-4H7v-2h10v2zm0-4H7V7h10v2z"/>
          </svg>
          <p>No log entries matching current filter or search criteria</p>
        </div>
      `;
      return;
    }

    consoleEl.innerHTML = filtered.slice(-350).map(entry => {
      let levelClass = 'level-info';
      if (entry.level === 'ERROR') levelClass = 'level-error';
      else if (entry.level === 'WARN') levelClass = 'level-warn';
      else if (entry.level === 'DEBUG') levelClass = 'level-debug';
      else if (entry.level === 'TRACE') levelClass = 'level-trace';

      return `
        <div class="log-entry ${entry.level === 'ERROR' ? 'level-row-error' : (entry.level === 'WARN' ? 'level-row-warn' : '')}">
          <span class="log-time">${entry.timestamp}</span>
          <span class="log-level ${levelClass}">${entry.level}</span>
          <span class="log-logger" data-filter-logger="${entry.logger}" title="${entry.logger}">${entry.logger}</span>
          <span class="log-msg">${escapeHtml(entry.message)}</span>
        </div>
      `;
    }).join('');

    consoleEl.querySelectorAll('[data-filter-logger]').forEach(el => {
      el.addEventListener('click', (e) => {
        const logger = e.currentTarget.dataset.filterLogger;
        const searchInput = document.getElementById('log-search-input');
        if (searchInput) {
          searchInput.value = logger;
          this.searchQuery = logger.toLowerCase();
          this.render();
        }
      });
    });

    if (this.followTail) {
      consoleEl.scrollTop = consoleEl.scrollHeight;
    }
  }

  bindEvents() {
    // Level filters
    document.querySelectorAll('#log-level-filters .filter-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        document.querySelectorAll('#log-level-filters .filter-btn').forEach(b => b.classList.remove('active'));
        e.currentTarget.classList.add('active');
        this.levelFilter = e.currentTarget.dataset.logLevel;
        this.render();
      });
    });

    // Search input
    const searchInput = document.getElementById('log-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        this.searchQuery = e.target.value.trim().toLowerCase();
        this.render();
      });
    }

    // Buffer limit selector
    const bufferSelect = document.getElementById('log-buffer-limit');
    if (bufferSelect) {
      bufferSelect.addEventListener('change', (e) => {
        const val = parseInt(e.target.value, 10);
        if (!isNaN(val) && val > 0) {
          this.maxLogs = val;
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('openhab_logs_max_buffer', String(val));
          }
          if (this.logs.length > this.maxLogs) {
            const excess = this.logs.length - this.maxLogs;
            const removed = this.logs.slice(0, excess);
            for (const item of removed) {
              this.totalBytes -= estimateLogBytes(item);
            }
            this.logs = this.logs.slice(excess);
            if (this.totalBytes < 0) this.totalBytes = 0;
          }
          this.render();
        }
      });
    }

    // Auto-scroll tail toggle button
    const btnFollowTail = document.getElementById('btn-toggle-follow-tail');
    if (btnFollowTail) {
      const updateFollowBtn = () => {
        btnFollowTail.setAttribute('aria-pressed', String(this.followTail));
        btnFollowTail.title = this.followTail
          ? 'Auto-scroll: ON (click to disable)'
          : 'Auto-scroll: OFF (click to enable)';
        btnFollowTail.style.color = this.followTail ? 'var(--accent-text)' : '';
        btnFollowTail.style.borderColor = this.followTail ? 'var(--accent-soft-border)' : '';
        btnFollowTail.style.background = this.followTail ? 'var(--accent-soft-bg)' : '';
      };
      updateFollowBtn();
      btnFollowTail.addEventListener('click', () => {
        this.followTail = !this.followTail;
        updateFollowBtn();
        if (this.followTail) {
          this.scrollToBottom();
        }
      });
    }

    // Pause/Resume
    const pauseBtn = document.getElementById('btn-toggle-log-pause');
    if (pauseBtn) {
      pauseBtn.addEventListener('click', () => this.togglePause());
    }

    const fabPause = document.getElementById('btn-fab-log-pause');
    if (fabPause) {
      fabPause.addEventListener('click', () => this.togglePause());
    }

    const fabBottom = document.getElementById('btn-fab-log-bottom');
    if (fabBottom) {
      fabBottom.addEventListener('click', () => this.scrollToBottom());
    }

    // Clear
    const clearBtn = document.getElementById('btn-clear-logs');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        this.logs = [];
        this.totalBytes = 0;
        this.logTimestamps = [];
        this.updateRateBadge();
        this.render();
      });
    }

    // Export .log file
    const exportBtn = document.getElementById('btn-export-logs');
    if (exportBtn) {
      exportBtn.addEventListener('click', () => {
        if (this.logs.length === 0) return;
        const lines = this.logs.map(e => `${new Date(e.rawTime).toISOString()} [${e.level}] ${e.logger} - ${e.message}`);
        downloadFile(`openhab_${new Date().toISOString().slice(0, 10)}.log`, lines.join('\n'));
      });
    }

    const headerWsBadge = document.getElementById('header-ws-badge');
    if (headerWsBadge) {
      headerWsBadge.addEventListener('click', () => {
        this.toggleLogConnection();
      });
    }

    const wsToggleBtn = document.getElementById('btn-toggle-ws-connect');
    if (wsToggleBtn) {
      wsToggleBtn.addEventListener('click', () => {
        this.toggleLogConnection();
      });
    }

    // Toggle Logger Levels modal
    const toggleLoggersBtn = document.getElementById('btn-toggle-loggers');
    if (toggleLoggersBtn) {
      toggleLoggersBtn.addEventListener('click', () => {
        this.openLoggerModal();
      });
    }

    // Modal close controls
    const btnCloseModal = document.getElementById('btn-modal-close-loggers');
    if (btnCloseModal) {
      btnCloseModal.addEventListener('click', () => this.closeLoggerModal());
    }

    const btnCloseModalFooter = document.getElementById('btn-modal-close-loggers-footer');
    if (btnCloseModalFooter) {
      btnCloseModalFooter.addEventListener('click', () => this.closeLoggerModal());
    }

    const loggerModal = document.getElementById('logger-levels-panel');
    if (loggerModal) {
      loggerModal.addEventListener('click', (e) => {
        if (e.target === loggerModal) this.closeLoggerModal();
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isLoggerPanelOpen) {
        this.closeLoggerModal();
      }
    });

    // Logger search filter
    const loggerFilterInput = document.getElementById('logger-filter-input');
    if (loggerFilterInput) {
      loggerFilterInput.addEventListener('input', (e) => {
        this.loggerSearchQuery = e.target.value.trim().toLowerCase();
        this.renderLoggersTable();
      });
    }

    // Refresh loggers
    const refreshLoggersBtn = document.getElementById('btn-refresh-loggers');
    if (refreshLoggersBtn) {
      refreshLoggersBtn.addEventListener('click', () => {
        this.loadLoggers();
      });
    }

    // Add logger
    const addLoggerBtn = document.getElementById('btn-add-logger');
    if (addLoggerBtn) {
      addLoggerBtn.addEventListener('click', async () => {
        const nameInput = document.getElementById('new-logger-name');
        const levelSelect = document.getElementById('new-logger-level');
        const name = (nameInput ? nameInput.value : '').trim();
        const level = levelSelect ? levelSelect.value : 'INFO';
        if (!name) {
          alert('Please enter a logger package name (e.g. org.openhab.automation)');
          return;
        }
        try {
          await OpenHabApi.setLoggerLevel(name, level);
          if (nameInput) nameInput.value = '';
          await this.loadLoggers();
        } catch (err) {
          alert(`Failed to set logger level: ${err.message}`);
        }
      });
    }
  }

  openLoggerModal() {
    this.isLoggerPanelOpen = true;
    const modal = document.getElementById('logger-levels-panel');
    if (modal) {
      modal.style.display = 'flex';
      const input = document.getElementById('logger-filter-input');
      if (input) setTimeout(() => input.focus(), 60);
    }
    if (this.loggers.length === 0) {
      this.loadLoggers();
    }
  }

  closeLoggerModal() {
    this.isLoggerPanelOpen = false;
    const modal = document.getElementById('logger-levels-panel');
    if (modal) {
      modal.style.display = 'none';
    }
  }

  togglePause() {
    this.isPaused = !this.isPaused;
    const pauseBtn = document.getElementById('btn-toggle-log-pause');
    const fabPause = document.getElementById('btn-fab-log-pause');
    const label = this.isPaused ? 'Resume live logs' : 'Pause live logs';
    if (pauseBtn) {
      pauseBtn.innerHTML = this.isPaused ? Icons.play() : Icons.pause();
      pauseBtn.title = label;
      pauseBtn.setAttribute('aria-label', label);
      pauseBtn.style.borderColor = this.isPaused ? 'var(--accent)' : '';
      pauseBtn.style.color = this.isPaused ? 'var(--accent-text)' : '';
    }
    if (fabPause) {
      fabPause.textContent = this.isPaused ? '▶️' : '⏸️';
      fabPause.title = label;
    }
  }

  scrollToBottom() {
    const consoleEl = document.getElementById('log-console-output');
    if (consoleEl) {
      consoleEl.scrollTop = consoleEl.scrollHeight;
    }
  }

  async loadLoggers() {
    const list = await OpenHabApi.getLoggers();
    this.loggers = list;
    this.renderLoggersTable();
  }

  renderLoggersTable() {
    const tbody = document.getElementById('loggers-table-body');
    const countLabel = document.getElementById('loggers-count-label');
    if (!tbody) return;

    const filtered = (this.loggers || []).filter(l => {
      const name = l.loggerName || l.logger || '';
      if (!this.loggerSearchQuery) return true;
      return name.toLowerCase().includes(this.loggerSearchQuery);
    });

    if (countLabel) {
      countLabel.textContent = `Showing ${filtered.length} of ${this.loggers.length} loggers`;
    }

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="3" style="text-align: center; color: var(--text-dim); padding: 1.5rem;">No loggers found matching '${escapeHtml(this.loggerSearchQuery)}'</td></tr>`;
      return;
    }

    const levels = ['DEFAULT', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'TRACE', 'OFF'];

    tbody.innerHTML = filtered.map(l => {
      const name = l.loggerName || l.logger || '';
      const currentLevel = (l.level || 'DEFAULT').toUpperCase();
      return `
        <tr>
          <td><code style="color: var(--text-main); font-size: 0.8rem;">${name}</code></td>
          <td>
            <select class="logger-select-level" data-logger-target="${name}">
              ${levels.map(lvl => `<option value="${lvl}" ${lvl === currentLevel ? 'selected' : ''}>${lvl}</option>`).join('')}
            </select>
          </td>
          <td style="text-align: right;">
            <button class="btn-export" data-reset-logger="${name}" style="padding: 0.2rem 0.5rem; font-size: 0.75rem;">Reset</button>
          </td>
        </tr>
      `;
    }).join('');

    tbody.querySelectorAll('[data-logger-target]').forEach(sel => {
      sel.addEventListener('change', async (e) => {
        const name = e.currentTarget.dataset.loggerTarget;
        const level = e.currentTarget.value;
        try {
          await OpenHabApi.setLoggerLevel(name, level);
          sel.style.borderColor = 'var(--accent-emerald)';
          setTimeout(() => sel.style.borderColor = '', 1500);
        } catch (err) {
          alert(`Failed to set logger level: ${err.message}`);
        }
      });
    });

    tbody.querySelectorAll('[data-reset-logger]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const name = e.currentTarget.dataset.resetLogger;
        try {
          await OpenHabApi.resetLogger(name);
          await this.loadLoggers();
        } catch (err) {
          alert(`Failed to reset logger: ${err.message}`);
        }
      });
    });
  }
}

if (typeof window !== 'undefined') {
  window.openAuthTokenModal = () => {
    const modal = document.getElementById('modal-auth-token');
    const inputToken = document.getElementById('modal-token-input');
    const inputServer = document.getElementById('modal-server-url-input');
    if (modal) {
      if (inputToken) inputToken.value = OpenHabApi.getApiToken();
      if (inputServer) inputServer.value = OpenHabApi.getServerUrl();
      modal.style.display = 'flex';
      if (inputServer && !inputServer.value) setTimeout(() => inputServer.focus(), 60);
      else if (inputToken) setTimeout(() => inputToken.focus(), 60);
    }
  };

  window.closeAuthTokenModal = () => {
    const modal = document.getElementById('modal-auth-token');
    if (modal) modal.style.display = 'none';
  };

  window.saveAuthToken = () => {
    const inputToken = document.getElementById('modal-token-input');
    const inputServer = document.getElementById('modal-server-url-input');
    const token = inputToken ? inputToken.value.trim() : '';
    const serverUrl = inputServer ? inputServer.value.trim() : '';

    const prevServer = OpenHabApi.getServerUrl();
    OpenHabApi.setServerUrl(serverUrl);
    OpenHabApi.setApiToken(token);
    window.closeAuthTokenModal();

    // If server URL changed, reload the page to cleanly re-initialize items, SSE, and views with the new host
    if (prevServer !== OpenHabApi.getServerUrl()) {
      window.location.reload();
      return;
    }

    if (window.App && window.App.logsView) {
      if (window.App.logsView.wsClient) window.App.logsView.wsClient.close();
      window.App.logsView.connectLogStream();
      if (window.App.logsView.isLoggerPanelOpen) window.App.logsView.loadLoggers();
    }
  };

  window.clearAuthToken = () => {
    const prevServer = OpenHabApi.getServerUrl();
    OpenHabApi.setApiToken('');
    OpenHabApi.setServerUrl('');
    const inputToken = document.getElementById('modal-token-input');
    const inputServer = document.getElementById('modal-server-url-input');
    if (inputToken) inputToken.value = '';
    if (inputServer) inputServer.value = '';
    window.closeAuthTokenModal();

    if (prevServer) {
      window.location.reload();
    } else if (window.App && window.App.logsView) {
      if (window.App.logsView.wsClient) window.App.logsView.wsClient.close();
      window.App.logsView.connectLogStream();
    }
  };
}

export default LogsView;
