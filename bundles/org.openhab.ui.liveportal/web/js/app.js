/**
 * openHAB Web Portal & Application Hub - Main Application Bootstrap
 */
import { store } from './core/store.js';
import { OpenHabApi } from './core/api.js';
import { Auth } from './core/auth.js';
import { Theme } from './core/theme.js';
import { trapModalFocus, releaseModalFocus } from './core/utils.js';
import { ItemsView } from './views/ItemsView.js';
import { PersistenceView } from './views/PersistenceView.js';
import { EventsView } from './views/EventsView.js';
import { LogsView } from './views/LogsView.js';
import { SemanticView } from './views/SemanticView.js';
import { MqttView } from './views/MqttView.js';

export const App = {
  activeTab: 'items',
  portalConfig: null,
  disconnectEvents: null,

  async init() {
    this.updateConnectionStatus('connecting');

    // 0. Native openHAB OAuth2 PKCE + server config + Main UI theme sync
    await Auth.init();
    this.portalConfig = await OpenHabApi.getPortalConfig();
    Theme.init(this.portalConfig.defaultTheme || 'openhab');

    // Apply default state format if user hasn't explicitly overridden it
    if (typeof localStorage !== 'undefined' && !localStorage.getItem('openhab_state_format') && this.portalConfig.defaultStateFormat) {
      localStorage.setItem('openhab_state_format', this.portalConfig.defaultStateFormat);
    }

    // 1. Initialize Views
    this.itemsView = new ItemsView(store, (item) => this.openChartForItem(item));
    this.semanticView = new SemanticView(
      store,
      (item) => this.openChartForItem(item),
      (itemName) => this.itemsView.openCommandModal(itemName)
    );
    this.persistenceView = new PersistenceView(store);
    this.eventsView = new EventsView((item) => this.openChartForItem(item));
    if (this.portalConfig.eventBufferLimit && typeof localStorage !== 'undefined' && !localStorage.getItem('openhab_events_max_buffer')) {
      this.eventsView.maxEvents = this.portalConfig.eventBufferLimit;
    }
    this.logsView = this.portalConfig.enableLogViewer !== false ? new LogsView() : null;
    this.mqttView = this.portalConfig.enableMqttMonitor !== false ? new MqttView() : null;

    // 2. Mount Enabled Views
    this.itemsView.mount();
    this.semanticView.mount();
    this.persistenceView.mount();
    if (this.portalConfig.enableEventsMonitor !== false) {
      this.eventsView.mount();
    }
    if (this.logsView) {
      this.logsView.mount();
    }
    if (this.mqttView) {
      this.mqttView.mount();
    }

    // 2.5 Apply configurable tab visibility
    this.applyPortalConfig(this.portalConfig);

    // 3. Bind Navigation, Auth & Settings Modal
    this.bindNavigation();
    this.bindSettingsModal();
    this.initRouting();
    this.updateAuthUI();
    Auth.onChange(() => {
      this.updateAuthUI();
      this.reconnectAll();
      if (this.mqttView && typeof this.mqttView.refreshBrokers === 'function') {
        this.mqttView.refreshBrokers();
      }
    });

    // 4. Delegated toolbar actions (resilient event handling)
    document.addEventListener('click', (e) => {
      const btnAuth = e.target.closest('#btn-header-auth');
      if (btnAuth) {
        if (Auth.isAuthenticated()) {
          if (confirm('Sign out of openHAB Live Portal?')) {
            Auth.signOut();
          }
        } else {
          Auth.signIn();
        }
        return;
      }
      const btnSettings = e.target.closest('#btn-header-settings');
      if (btnSettings) {
        this.openSettingsModal();
        return;
      }
      const sseBadge = e.target.closest('#connection-badge');
      if (sseBadge) {
        this.toggleEventStream();
        return;
      }
      const btnSseToggle = e.target.closest('#btn-toggle-sse-connect');
      if (btnSseToggle) {
        this.toggleEventStream();
        return;
      }
      const btnTable = e.target.closest('#btn-table-mode');
      if (btnTable) {
        this.persistenceView.setDisplayMode('table');
        return;
      }
      const btnChart = e.target.closest('#btn-chart-mode');
      if (btnChart) {
        this.persistenceView.setDisplayMode('chart');
        return;
      }
    });

    try {
      // 5. Initial registry loads
      await store.loadItems();
      await store.loadPersistenceMeta();

      // 6. Connect Real-Time SSE Stream
      this.connectEventStream();

      // 7. Handle Initial Routing from URL Hash / Search Query
      this.handleRoute(true);

    } catch (err) {
      console.error('App initialization error:', err);
      this.updateConnectionStatus('disconnected');
    }
  },

  _lastProcessedEvent: new Map(),
  sseStatus: 'connecting',
  sseUserDisconnected: false,

  disconnectEventStream() {
    this.sseUserDisconnected = true;
    if (this.disconnectEvents) {
      this.disconnectEvents();
      this.disconnectEvents = null;
    }
    this.updateConnectionStatus('closed');
  },

  toggleEventStream() {
    if (this.sseStatus === 'connected' || this.sseStatus === 'connecting') {
      this.disconnectEventStream();
    } else {
      this.sseUserDisconnected = false;
      this.connectEventStream();
    }
  },

  connectEventStream() {
    this.sseUserDisconnected = false;
    if (this.disconnectEvents) {
      this.disconnectEvents();
      this.disconnectEvents = null;
    }
    this.disconnectEvents = OpenHabApi.connectEvents(
      (event) => {
        if (event.type === 'ItemStateChangedEvent' || event.type === 'ItemStateEvent') {
          const now = Date.now();
          const prev = this._lastProcessedEvent.get(event.itemName);

          // Check if states match strictly (e.g. 'ON' === 'ON') or numerically for Quantity items ('88' vs '88 W/m²')
          const statesMatch = prev && (
            prev.state === event.state ||
            (!isNaN(parseFloat(prev.state)) && !isNaN(parseFloat(event.state)) && parseFloat(prev.state) === parseFloat(event.state))
          );

          // openHAB broadcasts both ItemStateEvent and ItemStateChangedEvent for the same state change.
          // Deduplicate if we received a matching state update for this item within 600ms.
          const isDuplicate = prev &&
            statesMatch &&
            (now - prev.time < 600) &&
            ((prev.type === 'ItemStateEvent' && event.type === 'ItemStateChangedEvent') ||
             (prev.type === 'ItemStateChangedEvent' && event.type === 'ItemStateEvent'));

          if (!isDuplicate) {
            this._lastProcessedEvent.set(event.itemName, {
              type: event.type,
              state: event.state,
              time: now
            });
            store.updateItemState(event.itemName, event.state, true, event.type);
          } else {
            // Refine state with the richer representation (e.g. '88 W/m²' after '88') without incrementing update counter
            const refinedState = (event.state && String(event.state).length >= String(prev.state).length) ? event.state : prev.state;
            this._lastProcessedEvent.set(event.itemName, {
              type: event.type,
              state: refinedState,
              time: now
            });
            store.updateItemState(event.itemName, refinedState, false, event.type);
          }
        }
        if (this.eventsView) this.eventsView.addEvent(event);
      },
      (status) => this.updateConnectionStatus(status)
    );
  },

  openSettingsModal() {
    const modal = document.getElementById('modal-auth-token');
    const selectTheme = document.getElementById('modal-theme-select');
    const inputToken = document.getElementById('modal-token-input');
    const statusMsg = document.getElementById('modal-auth-status');
    if (!modal) return;

    if (selectTheme) selectTheme.value = Theme.getPreset();
    if (inputToken) inputToken.value = (typeof localStorage !== 'undefined' && localStorage.getItem('openhab_api_token')) || '';
    if (statusMsg) {
      statusMsg.style.display = 'none';
      statusMsg.className = 'modal-cmd-status';
      statusMsg.textContent = '';
    }

    modal.style.display = 'flex';
    trapModalFocus(modal);
  },

  closeSettingsModal() {
    const modal = document.getElementById('modal-auth-token');
    if (modal) {
      modal.style.display = 'none';
      releaseModalFocus(modal);
    }
  },

  bindSettingsModal() {
    const modal = document.getElementById('modal-auth-token');
    const btnClose = document.getElementById('btn-modal-close-token');
    const btnCancel = document.getElementById('btn-modal-cancel-token');
    const btnClear = document.getElementById('btn-modal-clear-token');
    const form = document.getElementById('form-auth-token');
    const selectTheme = document.getElementById('modal-theme-select');
    const inputToken = document.getElementById('modal-token-input');
    const statusMsg = document.getElementById('modal-auth-status');

    if (btnClose) btnClose.addEventListener('click', () => this.closeSettingsModal());
    if (btnCancel) btnCancel.addEventListener('click', () => this.closeSettingsModal());
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) this.closeSettingsModal();
      });
    }

    if (btnClear) {
      btnClear.addEventListener('click', () => {
        Theme.setPreset(null);
        if (selectTheme) selectTheme.value = Theme.getPreset();
        if (inputToken) inputToken.value = '';
        OpenHabApi.setServerUrl('');
        OpenHabApi.setApiToken('');
        if (statusMsg) {
          statusMsg.className = 'modal-cmd-status status-success';
          statusMsg.textContent = 'Local overrides reset to openHAB Add-on Settings.';
          statusMsg.style.display = 'block';
        }
        this.reconnectAll();
      });
    }

    if (form) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (selectTheme) {
          Theme.setPreset(selectTheme.value);
        }
        const token = inputToken ? inputToken.value.trim() : '';
        OpenHabApi.setApiToken(token);
        this.closeSettingsModal();
        this.reconnectAll();
      });
    }

    if (typeof window !== 'undefined') {
      window.openSettingsModal = () => this.openSettingsModal();
      window.openAuthTokenModal = () => this.openSettingsModal();
      window.closeAuthTokenModal = () => this.closeSettingsModal();
    }
  },

  // ==========================================================================
  // Portal Configuration & Auth UI
  // ==========================================================================

  getEnabledTabs() {
    const cfg = this.portalConfig || {};
    const tabs = ['items', 'semantic', 'persistence'];
    if (cfg.enableEventsMonitor !== false) tabs.push('events');
    if (cfg.enableLogViewer !== false) tabs.push('logs');
    if (cfg.enableMqttMonitor !== false) tabs.push('mqtt');
    return tabs;
  },

  applyPortalConfig(cfg) {
    if (!cfg) return;
    const toggleTab = (tabId, enabled) => {
      const navBtn = document.getElementById(`tab-${tabId}`);
      if (navBtn) navBtn.style.display = enabled ? '' : 'none';
      const moreItem = document.querySelector(`.nav-more-item[data-tab="${tabId}"]`);
      if (moreItem) moreItem.style.display = enabled ? '' : 'none';
      const launchCard = document.querySelector(`.app-card[data-launch="${tabId}"]`);
      if (launchCard) launchCard.style.display = enabled ? '' : 'none';
      const viewPanel = document.getElementById(`view-${tabId}`);
      if (viewPanel && !enabled) viewPanel.style.display = 'none';
    };

    toggleTab('events', cfg.enableEventsMonitor !== false);
    toggleTab('logs', cfg.enableLogViewer !== false);
    toggleTab('mqtt', cfg.enableMqttMonitor !== false);

    const wsBadge = document.getElementById('header-ws-badge');
    if (wsBadge) {
      wsBadge.style.display = cfg.enableLogViewer !== false ? '' : 'none';
    }
  },

  updateAuthUI() {
    const btn = document.getElementById('btn-header-auth');
    const icon = document.getElementById('header-auth-icon');
    const text = document.getElementById('header-auth-text');
    if (!btn || !text) return;

    if (Auth.isAuthenticated()) {
      const user = Auth.getUser();
      const label = (user && user.name) ? user.name : 'Signed in';
      if (icon) icon.textContent = '✓';
      text.textContent = label;
      btn.title = `Signed in as ${label} (click to sign out)`;
    } else {
      if (icon) icon.textContent = '👤';
      text.textContent = 'Sign in';
      btn.title = 'Sign in with openHAB (OAuth2 PKCE)';
    }
  },

  async reconnectAll() {
    this.updateConnectionStatus('connecting');
    try {
      await store.loadItems();
      await store.loadPersistenceMeta();
      this.itemsView.render();
      this.semanticView.render();
      if (!this.sseUserDisconnected) {
        this.connectEventStream();
      }
      if (this.eventsView && typeof this.eventsView.connectStream === 'function') {
        this.eventsView.connectStream();
      }
      if (this.logsView) {
        if (OpenHabApi.getApiToken()) {
          if (this.activeTab === 'logs' || this.logsView.wsClient) {
            if (!this.logsView.userDisconnected) {
              this.logsView.connectLogStream();
            }
          } else {
            this.logsView.updateStatusBadge('closed', true);
          }
        } else {
          if (this.logsView.wsClient) {
            this.logsView.wsClient.close();
            this.logsView.wsClient = null;
          }
          this.logsView.updateStatusBadge('auth_required', this.activeTab !== 'logs');
        }
      }
    } catch (err) {
      console.warn('Reconnection refresh encountered warning:', err);
    }
  },

  bindNavigation() {
    const tabButtons = Array.from(document.querySelectorAll('.nav-tab-btn'));
    tabButtons.forEach(btn => {
      btn.addEventListener('click', (e) => {
        const tab = e.currentTarget.dataset.tab;
        if (tab === 'more') {
          this.toggleMoreSheet();
          return;
        }
        this.closeMoreSheet();
        this.switchTab(tab);
      });

      // WCAG 2.1 Tablist arrow navigation
      btn.addEventListener('keydown', (e) => {
        const currentIndex = tabButtons.indexOf(e.currentTarget);
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          const nextBtn = tabButtons[(currentIndex + 1) % tabButtons.length];
          nextBtn.focus();
          if (nextBtn.dataset.tab === 'more') {
            this.toggleMoreSheet();
          } else {
            this.closeMoreSheet();
            this.switchTab(nextBtn.dataset.tab);
          }
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault();
          const prevBtn = tabButtons[(currentIndex - 1 + tabButtons.length) % tabButtons.length];
          prevBtn.focus();
          if (prevBtn.dataset.tab === 'more') {
            this.toggleMoreSheet();
          } else {
            this.closeMoreSheet();
            this.switchTab(prevBtn.dataset.tab);
          }
        }
      });
    });

    // Mobile More Applications sheet bindings
    const btnCloseMore = document.getElementById('btn-close-more-sheet');
    const backdropMore = document.getElementById('nav-more-backdrop');
    if (btnCloseMore) {
      btnCloseMore.addEventListener('click', () => this.closeMoreSheet());
    }
    if (backdropMore) {
      backdropMore.addEventListener('click', () => this.closeMoreSheet());
    }

    document.querySelectorAll('.nav-more-item').forEach(item => {
      item.addEventListener('click', (e) => {
        const tab = e.currentTarget.dataset.tab;
        if (tab) {
          this.closeMoreSheet();
          this.switchTab(tab);
        }
      });
    });

    // Global Escape key to dismiss topmost open modal or more sheet
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.closeTopmostModal();
      }
    });
  },

  toggleMoreSheet() {
    const sheet = document.getElementById('nav-more-sheet');
    const backdrop = document.getElementById('nav-more-backdrop');
    const btnMore = document.getElementById('nav-tab-more');
    if (!sheet || !backdrop) return;
    const isVisible = sheet.style.display === 'flex';
    if (isVisible) {
      this.closeMoreSheet();
    } else {
      backdrop.style.display = 'block';
      sheet.style.display = 'flex';
      if (btnMore) btnMore.setAttribute('aria-expanded', 'true');
    }
  },

  closeMoreSheet() {
    const sheet = document.getElementById('nav-more-sheet');
    const backdrop = document.getElementById('nav-more-backdrop');
    const btnMore = document.getElementById('nav-tab-more');
    if (sheet) sheet.style.display = 'none';
    if (backdrop) backdrop.style.display = 'none';
    if (btnMore) btnMore.setAttribute('aria-expanded', 'false');
  },

  closeTopmostModal() {
    const moreSheet = document.getElementById('nav-more-sheet');
    if (moreSheet && moreSheet.style.display === 'flex') {
      this.closeMoreSheet();
      return;
    }

    const visibleModal = Array.from(document.querySelectorAll('.app-modal-overlay')).reverse().find(
      m => m.style.display === 'flex' || m.style.display === 'block'
    );
    if (!visibleModal) return;

    if (visibleModal.id === 'modal-auth-token') this.closeSettingsModal();
    else if (visibleModal.id === 'modal-item-command' && this.itemsView) this.itemsView.closeCommandModal();
    else if (visibleModal.id === 'modal-image-preview' && this.itemsView) this.itemsView.closeImageModal();
    else if (visibleModal.id === 'logger-levels-panel' && this.logsView) this.logsView.closeLoggerPanel();
    else {
      visibleModal.style.display = 'none';
      releaseModalFocus(visibleModal);
    }
  },

  initRouting() {
    if (typeof window !== 'undefined') {
      window.addEventListener('hashchange', () => this.handleRoute(false));
      window.addEventListener('popstate', () => this.handleRoute(false));
    }
  },

  handleRoute(isInitial = false) {
    if (typeof window === 'undefined') return;
    const rawHash = window.location.hash.replace(/^#\/?/, '');
    const validTabs = ['items', 'semantic', 'persistence', 'events', 'logs', 'mqtt'];

    const enabledTabs = this.getEnabledTabs();
    const configuredDefault = (this.portalConfig && this.portalConfig.defaultTab) || 'items';
    const fallbackTab = enabledTabs.includes(configuredDefault) ? configuredDefault : enabledTabs[0];

    if (!rawHash) {
      const urlParams = new URLSearchParams(window.location.search);
      const targetItem = urlParams.get('item');
      const targetTab = urlParams.get('tab');

      if (targetItem && store.items.has(targetItem)) {
        this.openChartForItem(targetItem);
      } else if (targetTab && enabledTabs.includes(targetTab)) {
        this.switchTab(targetTab, false);
      } else if (isInitial) {
        this.switchTab(fallbackTab, false);
      }
      return;
    }

    const [tabPart, queryPart] = rawHash.split('?');
    const tab = enabledTabs.includes(tabPart) ? tabPart : fallbackTab;

    if (queryPart) {
      const params = new URLSearchParams(queryPart);
      const targetItem = params.get('item');
      if (targetItem && tab === 'persistence' && this.persistenceView) {
        OpenHabApi.loadChartJs().then(() => this.persistenceView.selectItem(targetItem));
      }
    }

    this.switchTab(tab, false);
  },

  switchTab(tabName, updateUrl = true) {
    const enabledTabs = this.getEnabledTabs();
    if (!enabledTabs.includes(tabName)) {
      tabName = enabledTabs[0];
    }
    this.activeTab = tabName;
    if (tabName === 'persistence' || tabName === 'mqtt') {
      OpenHabApi.loadChartJs().catch((e) => console.warn('Failed to lazy-load Chart.js:', e));
    }

    if (updateUrl && typeof window !== 'undefined' && window.history) {
      const targetHash = `#${tabName}`;
      if (window.location.hash !== targetHash) {
        window.history.pushState({ tab: tabName }, '', targetHash);
      }
    }

    // Update active nav button & ARIA states
    document.querySelectorAll('.nav-tab-btn').forEach(btn => {
      if (btn.id === 'nav-tab-more') return;
      const isActive = btn.dataset.tab === tabName;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      btn.setAttribute('tabindex', isActive ? '0' : '-1');
      if (isActive && typeof btn.scrollIntoView === 'function') {
        try {
          btn.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
        } catch (_) {}
      }
    });

    // Mobile More tab & sheet item syncing
    const moreTabs = ['semantic', 'logs', 'mqtt'];
    const isMoreActive = moreTabs.includes(tabName);
    const moreBtn = document.getElementById('nav-tab-more');
    const moreLabel = document.getElementById('nav-more-label');

    if (moreBtn) {
      moreBtn.classList.toggle('active', isMoreActive);
      moreBtn.setAttribute('aria-selected', isMoreActive ? 'true' : 'false');
    }

    if (moreLabel) {
      if (tabName === 'semantic') moreLabel.textContent = 'Semantic';
      else if (tabName === 'logs') moreLabel.textContent = 'Logs';
      else if (tabName === 'mqtt') moreLabel.textContent = 'MQTT';
      else moreLabel.textContent = 'More';
    }

    document.querySelectorAll('.nav-more-item').forEach(item => {
      const isActive = item.dataset.tab === tabName;
      item.classList.toggle('active', isActive);
      item.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });

    // Toggle view containers
    const views = {
      home: document.getElementById('view-home'),
      items: document.getElementById('view-items'),
      semantic: document.getElementById('view-semantic'),
      persistence: document.getElementById('view-persistence'),
      events: document.getElementById('view-events'),
      logs: document.getElementById('view-logs'),
      mqtt: document.getElementById('view-mqtt')
    };

    for (const [key, el] of Object.entries(views)) {
      if (el) {
        const isActive = tabName === key;
        el.hidden = !isActive;
        el.style.display = isActive ? 'flex' : 'none';
      }
    }

    if (tabName === 'semantic') {
      this.semanticView.render();
    } else if (tabName === 'persistence' && this.persistenceView.selectedItem) {
      this.persistenceView.loadAndRenderChart();
    } else if (tabName === 'logs' && this.logsView) {
      this.logsView.onTabActivated();
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  openChartForItem(itemName) {
    this.persistenceView.selectItem(itemName);
    if (typeof window !== 'undefined' && window.history) {
      const targetHash = `#persistence?item=${encodeURIComponent(itemName)}`;
      if (window.location.hash !== targetHash) {
        window.history.pushState({ tab: 'persistence', item: itemName }, '', targetHash);
      }
    }
    this.switchTab('persistence', false);
  },

  updateConnectionStatus(status) {
    this.sseStatus = status;
    const badge = document.getElementById('connection-badge');
    const text = document.getElementById('connection-text');
    const toggleBtn = document.getElementById('btn-toggle-sse-connect');

    if (badge && text) {
      badge.className = 'connection-badge ' + status;
      text.textContent = 'SSE';
      if (status === 'connected') {
        badge.title = 'openHAB Event Stream (SSE): Connected (Click to disconnect)';
      } else if (status === 'connecting') {
        badge.title = 'openHAB Event Stream (SSE): Connecting... (Click to cancel)';
      } else if (status === 'closed') {
        badge.title = 'openHAB Event Stream (SSE): Disconnected (Click to connect)';
      } else {
        badge.title = 'openHAB Event Stream (SSE): Connection Error (Click to reconnect)';
      }
    }

    if (toggleBtn) {
      const isActive = status === 'connected' || status === 'connecting';
      toggleBtn.title = isActive
        ? 'Disconnect SSE event stream (/rest/events)'
        : 'Connect SSE event stream (/rest/events)';
      toggleBtn.setAttribute('aria-label', toggleBtn.title);
      toggleBtn.style.color = isActive ? 'var(--accent-emerald)' : '';
      toggleBtn.style.borderColor = isActive ? 'rgba(16, 185, 129, 0.45)' : '';
    }
  }
};

if (typeof window !== 'undefined') {
  window.App = App;
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', () => App.init());
  } else {
    App.init();
  }
}

export default App;
