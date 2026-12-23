/**
 * MQTT Monitor & Live Topic Inspector View
 * Real-time browser-based MQTT client over WebSockets
 * Features:
 *  - Hierarchical Topic Tree Explorer
 *  - Selected Topic Inspector with multiple formats:
 *    1. Raw plain-text payload
 *    2. Syntax-highlighted formatted JSON
 *    3. Diff vs Previous update (JSON property delta & line diff)
 *    4. Historical values table with search & export
 *    5. Historical values Chart.js time-series graph with property picker
 *    6. Live streaming feed
 *  - Message Publisher drawer
 *  - Profile Switcher & Settings Modal
 */

import { OpenHabApi } from '../core/api.js';
import { escapeHtml } from '../core/utils.js';
import { Icons } from '../core/icons.js';

export class MqttView {
  constructor() {
    this.client = null;
    this.status = 'disconnected'; // 'disconnected' | 'connecting' | 'connected' | 'error' | 'timeout'
    this.activeProfile = null;
    this.activeFormat = 'raw'; // 'raw' | 'json' | 'diff' | 'table' | 'graph' | 'stream' | 'publish'
    this.selectedTopic = null;
    this._hiddenTimer = null;

    // Buffers
    this.messages = []; // all messages (max buffer size)
    const savedMax = typeof localStorage !== 'undefined' ? parseInt(localStorage.getItem('openhab_mqtt_max_buffer'), 10) : NaN;
    this.maxGlobalMessages = !isNaN(savedMax) && savedMax > 0 ? savedMax : 500;
    this.topicHistory = new Map(); // topic -> Array<msg> (max 100 per topic)
    this.maxTopicHistory = 100;

    // Topic Tree Trie
    this.treeRoot = this.createTreeNode('', '');
    this.expandedPaths = new Set();
    this.treeSearchQuery = '';

    // Graph state
    this.chartInstance = null;
    this.selectedGraphProperty = null;

    // Stream & Table controls
    this.isPaused = false;
    this.autoScroll = true;
    this.tableSearchQuery = '';

    // Rate calculation
    this.messageRate = 0;
    this._recentMsgTimestamps = [];
    this._rateInterval = null;
    this.totalBytes = 0;
    this.totalMessages = 0;

    // Server-managed brokers (populated via /rest/ui/liveportal/mqtt/brokers)
    this.profiles = {};
    this.activeProfile = null;

    // Mobile Master-Detail State
    this.mobileView = 'tree';

    // Lifecycle cleanup: abort on pagehide, auto-pause if entire browser tab is hidden > 5 min
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => this.disconnect());
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          if (this.client && !this._hiddenTimer) {
            this._hiddenTimer = setTimeout(() => {
              this._hiddenTimer = null;
              if (document.hidden && this.client) {
                this.disconnect();
                this.updateStatusUI('disconnected', 'Paused (background tab) — Click Connect to resume');
              }
            }, 5 * 60 * 1000);
          }
        } else if (this._hiddenTimer) {
          clearTimeout(this._hiddenTimer);
          this._hiddenTimer = null;
        }
      });
    }
  }

  createTreeNode(segment, fullPath) {
    return {
      segment,
      fullPath,
      children: new Map(), // segment -> node
      count: 0,
      lastSeen: null,
      lastPayload: '',
      isLeaf: false
    };
  }

  async refreshBrokers() {
    try {
      const brokers = await OpenHabApi.getMqttBrokers();
      const nextProfiles = {};
      for (const b of brokers) {
        nextProfiles[b.id] = {
          id: b.id,
          name: b.name || b.id,
          url: `${b.secure ? 'mqtts' : 'mqtt'}://${b.host}:${b.port}`,
          source: b.source,
          subscribeTopic: b.defaultTopicFilter || '#'
        };
      }
      this.profiles = nextProfiles;
      const keys = Object.keys(this.profiles);
      const savedActive = typeof localStorage !== 'undefined' ? localStorage.getItem('openhab_portal_mqtt_active_profile') : null;
      this.activeProfile = (savedActive && this.profiles[savedActive]) ? savedActive : (keys[0] || null);
      this.renderBrokerTabs();
      if (keys.length === 0) {
        this.updateStatusUI('disconnected', 'No MQTT brokers configured in openHAB');
      }
    } catch (err) {
      if (err && (err.status === 401 || err.status === 403)) {
        this.updateStatusUI('error', 'Admin sign-in required');
      } else {
        this.updateStatusUI('error', err.message || 'Could not load brokers');
      }
    }
  }

  loadProfiles() {
    return this.profiles;
  }

  renderBrokerTabs() {
    const select = document.getElementById('mqtt-broker-select');
    if (!select) return;

    select.innerHTML = '';
    const profileKeys = Object.keys(this.profiles);

    if (profileKeys.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.disabled = true;
      opt.selected = true;
      opt.textContent = 'No MQTT brokers configured';
      select.appendChild(opt);
      return;
    }

    if (!this.profiles[this.activeProfile]) {
      this.activeProfile = profileKeys[0];
    }

    profileKeys.forEach(key => {
      const p = this.profiles[key];
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = p.name || key;
      opt.selected = key === this.activeProfile;
      select.appendChild(opt);
    });
  }

  mount() {
    this.renderBrokerTabs();
    this.bindEvents();
    const bufferSelect = document.getElementById('mqtt-buffer-limit');
    if (bufferSelect) bufferSelect.value = String(this.maxGlobalMessages);
    this.startRateMonitor();
    this.updateStatsUI();
    this.renderFormatView();
    this.refreshBrokers();
  }

  bindEvents() {
    // 1. Broker Profile Switcher
    const brokerSelect = document.getElementById('mqtt-broker-select');
    if (brokerSelect) {
      brokerSelect.addEventListener('change', (e) => {
        if (e.target.value) this.switchProfile(e.target.value);
      });
    }

    // 2. Connect / Disconnect button
    const btnConnect = document.getElementById('btn-mqtt-connect');
    if (btnConnect) {
      btnConnect.addEventListener('click', () => {
        if (this.client && (this.status === 'connected' || this.status === 'connecting')) {
          this.disconnect();
        } else {
          this.connect();
        }
      });
    }

    // 3. Broker Refresh (brokers are configured on the openHAB server)
    const btnConfig = document.getElementById('btn-mqtt-config');
    if (btnConfig) {
      btnConfig.title = 'Refresh MQTT brokers configured in openHAB';
      btnConfig.addEventListener('click', () => this.refreshBrokers());
    }

    // 4. Subscription Bar
    const btnSub = document.getElementById('btn-mqtt-sub');
    const inputSub = document.getElementById('mqtt-sub-input');
    if (btnSub && inputSub) {
      btnSub.addEventListener('click', () => {
        const topic = inputSub.value.trim() || '#';
        this.setSubscription(topic);
      });
      inputSub.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.setSubscription(inputSub.value.trim() || '#');
        }
      });
    }

    // 5. Global Toolbar: Clear, Pause, Export
    const btnClear = document.getElementById('btn-mqtt-clear');
    if (btnClear) {
      btnClear.addEventListener('click', () => this.clearAllData());
    }

    const btnPause = document.getElementById('btn-mqtt-pause');
    if (btnPause) {
      btnPause.addEventListener('click', () => {
        this.isPaused = !this.isPaused;
        const label = this.isPaused ? 'Resume live message feed' : 'Pause live message feed';
        btnPause.innerHTML = this.isPaused ? Icons.play() : Icons.pause();
        btnPause.title = label;
        btnPause.setAttribute('aria-label', label);
        btnPause.style.color = this.isPaused ? 'var(--accent-text)' : '';
        btnPause.style.borderColor = this.isPaused ? 'var(--accent)' : '';
      });
    }

    const btnExport = document.getElementById('btn-mqtt-export');
    if (btnExport) {
      btnExport.addEventListener('click', () => this.exportMessages());
    }

    // Buffer limit selector
    const bufferSelect = document.getElementById('mqtt-buffer-limit');
    if (bufferSelect) {
      bufferSelect.addEventListener('change', (e) => {
        this.setBufferLimit(e.target.value);
      });
    }

    // 6. Tree Controls: Search, Expand All, Collapse All, All Topics
    const treeSearch = document.getElementById('mqtt-tree-search');
    if (treeSearch) {
      treeSearch.addEventListener('input', (e) => {
        this.treeSearchQuery = e.target.value.toLowerCase().trim();
        this.renderTopicTree();
      });
    }

    const btnExpandTree = document.getElementById('btn-mqtt-expand-tree');
    if (btnExpandTree) {
      btnExpandTree.addEventListener('click', () => this.expandAllTree());
    }

    const btnCollapseTree = document.getElementById('btn-mqtt-collapse-tree');
    if (btnCollapseTree) {
      btnCollapseTree.addEventListener('click', () => this.collapseAllTree());
    }

    const btnResetTree = document.getElementById('btn-mqtt-reset-tree');
    const btnUnselectTopic = document.getElementById('btn-mqtt-unselect-topic');
    if (btnResetTree) btnResetTree.addEventListener('click', () => this.unselectTopic());
    if (btnUnselectTopic) btnUnselectTopic.addEventListener('click', () => this.unselectTopic());

    // 6.5 Mobile Segmented View Switcher (Tree vs Inspector vs Publish)
    document.querySelectorAll('.mqtt-mobile-tab-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const view = e.currentTarget.dataset.mobView;
        this.setMobileView(view);
      });
    });

    // 7. Format Pills: Raw, JSON, Diff, Table, Graph, Live Feed
    document.querySelectorAll('.mqtt-format-pill').forEach(pill => {
      pill.addEventListener('click', (e) => {
        const fmt = e.currentTarget.dataset.format;
        this.switchFormat(fmt);
      });
    });

    // 8. Inspector Top Action: Copy Topic Name, Copy Payload, Export Topic History
    const flashCopied = (btn, originalTitle) => {
      btn.innerHTML = Icons.check();
      btn.title = 'Copied!';
      btn.style.borderColor = 'var(--accent-emerald)';
      setTimeout(() => {
        btn.innerHTML = Icons.copy();
        btn.title = originalTitle;
        btn.style.borderColor = '';
      }, 1500);
    };

    const btnCopyTopic = document.getElementById('btn-copy-topic-name');
    if (btnCopyTopic) {
      btnCopyTopic.addEventListener('click', () => {
        if (!this.selectedTopic) return;
        navigator.clipboard.writeText(this.selectedTopic).then(() => {
          flashCopied(btnCopyTopic, 'Copy topic name');
        });
      });
    }

    const btnCopyPayload = document.getElementById('btn-copy-payload');
    if (btnCopyPayload) {
      btnCopyPayload.addEventListener('click', () => {
        const latest = this.getLatestMessage(this.selectedTopic);
        if (!latest) return;
        navigator.clipboard.writeText(latest.payload).then(() => {
          flashCopied(btnCopyPayload, 'Copy current payload');
        });
      });
    }

    const btnExportTopic = document.getElementById('btn-export-topic-history');
    if (btnExportTopic) {
      btnExportTopic.addEventListener('click', () => this.exportTopicHistory());
    }

    // Auto-scroll icon toggle button
    const btnAutoScroll = document.getElementById('mqtt-autoscroll-btn');
    if (btnAutoScroll) {
      const updateAutoScrollBtn = () => {
        btnAutoScroll.setAttribute('aria-pressed', String(this.autoScroll));
        btnAutoScroll.title = this.autoScroll
          ? 'Auto-scroll: ON (click to disable)'
          : 'Auto-scroll: OFF (click to enable)';
        btnAutoScroll.style.color = this.autoScroll ? 'var(--accent-text)' : '';
        btnAutoScroll.style.borderColor = this.autoScroll ? 'var(--accent-soft-border)' : '';
        btnAutoScroll.style.background = this.autoScroll ? 'var(--accent-soft-bg)' : '';
      };
      updateAutoScrollBtn();
      btnAutoScroll.addEventListener('click', () => {
        this.autoScroll = !this.autoScroll;
        updateAutoScrollBtn();
        if (this.autoScroll) {
          const listEl = document.getElementById('mqtt-messages-list');
          if (listEl) listEl.scrollTop = listEl.scrollHeight;
        }
      });
    }

    // Table Search
    const tableSearch = document.getElementById('mqtt-table-search');
    if (tableSearch) {
      tableSearch.addEventListener('input', (e) => {
        this.tableSearchQuery = e.target.value.toLowerCase().trim();
        this.renderHistoryTable();
      });
    }

    // Graph Property Picker
    const propSelect = document.getElementById('mqtt-graph-prop');
    if (propSelect) {
      propSelect.addEventListener('change', (e) => {
        this.selectedGraphProperty = e.target.value;
        this.renderHistoryGraph();
      });
    }

    // 9. Publisher Form, Payload Type & Copy Current Value
    const selPayloadType = document.getElementById('mqtt-pub-type');
    if (selPayloadType) {
      selPayloadType.addEventListener('change', (e) => {
        this.handlePayloadTypeChange(e.target.value, true);
      });
    }

    const btnCopyCurrent = document.getElementById('btn-copy-current-to-payload');
    if (btnCopyCurrent) {
      btnCopyCurrent.addEventListener('click', () => {
        this.copyCurrentToPayload();
      });
    }

    const btnFormatJson = document.getElementById('btn-format-json-payload');
    const inputPayload = document.getElementById('mqtt-pub-payload');
    if (btnFormatJson && inputPayload) {
      btnFormatJson.addEventListener('click', () => {
        try {
          const val = inputPayload.value.trim();
          if (val) {
            const parsed = JSON.parse(val);
            inputPayload.value = JSON.stringify(parsed, null, 2);
          }
        } catch (err) {
          alert('Payload is not valid JSON: ' + err.message);
        }
      });
    }

    const pubForm = document.getElementById('mqtt-publish-form');
    if (pubForm) {
      pubForm.addEventListener('submit', (e) => {
        e.preventDefault();
        this.handlePublish();
      });
    }
  }

  // ==========================================================================
  // Connection Management
  // ==========================================================================
  switchProfile(profileKey) {
    if (!this.profiles[profileKey]) return;
    if (this.activeProfile === profileKey && this.status === 'connected') return;

    if (this.status === 'connected' || this.status === 'connecting') {
      const currentName = this.profiles[this.activeProfile]?.name || this.activeProfile;
      const targetName = this.profiles[profileKey]?.name || profileKey;
      const confirmSwitch = typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm(`Disconnect from ${currentName} and switch to ${targetName}?`)
        : true;
      if (!confirmSwitch) return;
      this.disconnect();
    }

    this.activeProfile = profileKey;
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem('openhab_portal_mqtt_active_profile', profileKey);
      } catch (e) {}
    }

    document.querySelectorAll('[data-broker-profile]').forEach(btn => {
      const isActive = btn.dataset.brokerProfile === profileKey;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-checked', isActive ? 'true' : 'false');
    });

    const cfg = this.profiles[profileKey];
    const subInput = document.getElementById('mqtt-sub-input');
    if (subInput && cfg && cfg.subscribeTopic) {
      subInput.value = cfg.subscribeTopic;
    }

    this.updateStatusUI('disconnected');
    this.clearAllData();
  }

  connect() {
    const cfg = this.profiles[this.activeProfile];
    if (!cfg) {
      this.refreshBrokers();
      return;
    }

    this.disconnect();
    this.updateStatusUI('connecting');

    const topic = cfg.subscribeTopic || '#';
    this.client = OpenHabApi.connectMqttBroker(cfg.id, topic, {
      onOpen: () => {
        this.updateStatusUI('connected');
      },
      onStatus: (statusEvt) => {
        if (statusEvt && statusEvt.state === 'connected') {
          this.updateStatusUI('connected');
        } else if (statusEvt && statusEvt.state === 'error') {
          this.updateStatusUI('error', 'Broker connection error');
        }
      },
      onMessage: (msg) => {
        if (this.isPaused) return;
        const payload = msg.payload !== undefined ? String(msg.payload) : '';
        this.handleIncomingMessage(msg.topic, payload, { qos: 0, retain: false, truncated: msg.truncated, binary: msg.binary });
      },
      onTimeout: () => {
        this.client = null;
        this.updateStatusUI('disconnected', 'Session timed out — Click Connect to resume');
      },
      onError: (err, status) => {
        if (status === 401 || status === 403) {
          this.updateStatusUI('error', 'Admin sign-in required');
        } else {
          this.updateStatusUI('error', (err && err.message) || 'Stream error');
        }
      },
      onClose: () => {
        if (this.status !== 'disconnected') {
          this.updateStatusUI('disconnected');
        }
      }
    });
  }

  disconnect() {
    if (this._hiddenTimer) {
      clearTimeout(this._hiddenTimer);
      this._hiddenTimer = null;
    }
    if (this.client) {
      try {
        this.client.close();
      } catch (e) {
        // Ignore
      }
      this.client = null;
    }
    this.updateStatusUI('disconnected');
  }

  setSubscription(topic) {
    if (this.profiles[this.activeProfile]) {
      this.profiles[this.activeProfile].subscribeTopic = topic;
    }
    if (this.client) {
      this.connect();
    }
  }

  setBufferLimit(limit) {
    const val = parseInt(limit, 10);
    if (!isNaN(val) && val > 0) {
      this.maxGlobalMessages = val;
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem('openhab_mqtt_max_buffer', String(val));
        } catch (e) {}
      }
      const bufferSelect = document.getElementById('mqtt-buffer-limit');
      if (bufferSelect && bufferSelect.value !== String(val)) {
        bufferSelect.value = String(val);
      }
      if (this.messages.length > this.maxGlobalMessages) {
        this.messages = this.messages.slice(this.messages.length - this.maxGlobalMessages);
      }
      const streamContainer = document.getElementById('mqtt-messages-list');
      if (streamContainer) {
        while (streamContainer.children.length > this.maxGlobalMessages) {
          streamContainer.removeChild(streamContainer.firstElementChild);
        }
      }
      this.updateStatsUI();
    }
  }

  clearAllData() {
    this.messages = [];
    this.totalMessages = 0;
    this.topicHistory.clear();
    this.treeRoot = this.createTreeNode('', '');
    this.expandedPaths.clear();
    this.totalBytes = 0;
    this.selectedTopic = null;

    if (this.chartInstance) {
      this.chartInstance.destroy();
      this.chartInstance = null;
    }

    this.renderTopicTree();
    this.renderFormatView();
    this.updateStatsUI();
  }

  // ==========================================================================
  // Incoming Message Ingestion & Trie Tree Construction
  // ==========================================================================
  handleIncomingMessage(topic, payloadBuffer, packet) {
    const rawPayload = payloadBuffer.toString('utf8');
    const bytes = payloadBuffer.byteLength || rawPayload.length;
    this.totalBytes += bytes;
    this.totalMessages = (this.totalMessages || 0) + 1;

    const now = Date.now();
    this._recentMsgTimestamps.push(now);

    const msg = {
      id: Math.random().toString(36).substring(2, 9),
      timestamp: new Date(),
      topic,
      payload: rawPayload,
      qos: packet.qos || 0,
      retain: Boolean(packet.retain),
      bytes
    };

    // 1. Append to global message buffer
    this.messages.push(msg);
    if (this.messages.length > this.maxGlobalMessages) {
      this.messages.shift();
    }

    // 2. Append to per-topic history
    let history = this.topicHistory.get(topic);
    if (!history) {
      history = [];
      this.topicHistory.set(topic, history);
    }
    history.push(msg);
    if (history.length > this.maxTopicHistory) {
      history.shift();
    }

    // 3. Insert / update in Topic Tree Trie
    this.insertIntoTrie(topic, rawPayload, msg.timestamp);

    // 4. Update UI with counter indication
    this.updateStatsUI(true);
    this.renderTopicTree();

    // If active view is selected for this topic or global stream, re-render
    if (this.activeFormat === 'stream') {
      this.renderStreamMessage(msg);
    } else if (this.selectedTopic === topic) {
      this.renderTopicHeader(true);
      if (this.activeFormat !== 'publish') {
        this.renderFormatView();
      }
    }
  }

  insertIntoTrie(topic, payload, timestamp) {
    const segments = topic.split('/');
    let current = this.treeRoot;
    let pathAcc = '';

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      pathAcc = pathAcc ? `${pathAcc}/${seg}` : seg;

      if (!current.children.has(seg)) {
        current.children.set(seg, this.createTreeNode(seg, pathAcc));
        // Auto-expand top 2 levels by default
        if (i < 2) {
          this.expandedPaths.add(pathAcc);
        }
      }

      current = current.children.get(seg);
      current.count++;
      current.lastSeen = timestamp;

      if (i === segments.length - 1) {
        current.isLeaf = true;
        current.lastPayload = payload;
      }
    }
  }

  // ==========================================================================
  // Topic Tree Explorer View (Left Pane)
  // ==========================================================================
  renderTopicTree() {
    const container = document.getElementById('mqtt-tree-container');
    if (!container) return;

    if (this.treeRoot.children.size === 0) {
      container.innerHTML = '<div class="mqtt-empty-tree">Waiting for incoming messages...</div>';
      return;
    }

    container.innerHTML = '';
    const fragment = document.createDocumentFragment();

    const sortedTopChildren = Array.from(this.treeRoot.children.entries()).sort((a, b) => a[0].localeCompare(b[0]));

    for (const [, node] of sortedTopChildren) {
      const el = this.buildTreeNodeElement(node, 0);
      if (el) fragment.appendChild(el);
    }

    container.appendChild(fragment);
  }

  buildTreeNodeElement(node, depth) {
    // Check if node or any of its descendants matches search
    if (this.treeSearchQuery && !this.nodeMatchesSearch(node, this.treeSearchQuery)) {
      return null;
    }

    const hasChildren = node.children.size > 0;
    const isExpanded = this.expandedPaths.has(node.fullPath) || Boolean(this.treeSearchQuery);
    const isSelected = this.selectedTopic === node.fullPath;

    const itemWrapper = document.createElement('div');
    itemWrapper.className = 'mqtt-tree-item';

    const isRecentlyUpdated = Boolean(node.lastSeen && (Date.now() - (node.lastSeen.getTime ? node.lastSeen.getTime() : node.lastSeen) < 600));

    const row = document.createElement('div');
    row.className = 'mqtt-tree-row' + (isSelected ? ' selected' : '') + (isRecentlyUpdated ? ' pulse-update' : '');
    row.dataset.topicPath = node.fullPath;

    // Toggle arrow for folders
    let toggleHtml = '<span class="mqtt-tree-toggle" style="visibility: hidden;">•</span>';
    if (hasChildren) {
      toggleHtml = `<span class="mqtt-tree-toggle ${isExpanded ? 'expanded' : ''}" data-action="toggle">▶</span>`;
    }

    const icon = hasChildren ? '📁' : '📄';

    row.innerHTML = `
      <div class="mqtt-tree-main">
        ${toggleHtml}
        <span class="mqtt-tree-icon">${icon}</span>
        <span class="mqtt-tree-name" title="${this.escapeHtml(node.fullPath)}">${this.escapeHtml(node.segment)}</span>
      </div>
      <span class="mqtt-tree-count ${isRecentlyUpdated ? 'pulse' : ''}" title="${node.count} updates">${node.count}</span>
    `;

    // Click handler for toggle chevron
    const toggleBtn = row.querySelector('[data-action="toggle"]');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.expandedPaths.has(node.fullPath)) {
          this.expandedPaths.delete(node.fullPath);
        } else {
          this.expandedPaths.add(node.fullPath);
        }
        this.renderTopicTree();
      });
    }

    // Click handler for row -> selects topic!
    row.addEventListener('click', () => {
      this.selectTopic(node.fullPath);
    });

    itemWrapper.appendChild(row);

    // Render children if expanded
    if (hasChildren && isExpanded) {
      const childrenWrapper = document.createElement('div');
      childrenWrapper.className = 'mqtt-tree-children';

      const sortedChildren = Array.from(node.children.entries()).sort((a, b) => a[0].localeCompare(b[0]));
      for (const [, childNode] of sortedChildren) {
        const childEl = this.buildTreeNodeElement(childNode, depth + 1);
        if (childEl) childrenWrapper.appendChild(childEl);
      }
      itemWrapper.appendChild(childrenWrapper);
    }

    return itemWrapper;
  }

  nodeMatchesSearch(node, query) {
    if (node.fullPath.toLowerCase().includes(query)) return true;
    for (const [, child] of node.children) {
      if (this.nodeMatchesSearch(child, query)) return true;
    }
    return false;
  }

  expandAllTree() {
    const collectPaths = (node) => {
      if (node.children.size > 0 && node.fullPath) {
        this.expandedPaths.add(node.fullPath);
      }
      for (const [, child] of node.children) {
        collectPaths(child);
      }
    };
    collectPaths(this.treeRoot);
    this.renderTopicTree();
  }

  collapseAllTree() {
    this.expandedPaths.clear();
    this.renderTopicTree();
  }

  selectTopic(topicPath) {
    this.selectedTopic = topicPath;
    this.renderTopicTree();
    this.renderTopicHeader();

    // Default to raw if on stream, otherwise stay on active format
    if (this.activeFormat === 'stream') {
      this.switchFormat('raw');
    } else {
      this.renderFormatView();
    }

    // Auto-fill publish topic field with selected topic
    const pubTopic = document.getElementById('mqtt-pub-topic');
    if (pubTopic && (!pubTopic.value || this.activeFormat === 'publish')) {
      pubTopic.value = topicPath;
    }

    // On mobile screens, automatically show the inspector
    if (typeof window !== 'undefined' && window.innerWidth <= 768) {
      this.setMobileView('inspector');
    }
  }

  unselectTopic() {
    this.selectedTopic = null;
    this.renderTopicTree();
    this.renderTopicHeader();
    this.switchFormat('stream');

    // On mobile screens, return to tree view when unselecting
    if (typeof window !== 'undefined' && window.innerWidth <= 768) {
      this.setMobileView('tree');
    }
  }

  setMobileView(view) {
    this.mobileView = view;
    const splitEl = document.querySelector('.mqtt-main-split');
    if (splitEl) {
      splitEl.classList.remove('show-mob-tree', 'show-mob-inspector', 'show-mob-publish');
      splitEl.classList.add(`show-mob-${view}`);
    }

    document.querySelectorAll('.mqtt-mobile-tab-btn').forEach(btn => {
      const isMatch = btn.dataset.mobView === view;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
    });

    if (view === 'publish') {
      this.switchFormat('publish');
    } else if (view === 'inspector' && this.activeFormat === 'publish') {
      this.switchFormat('raw');
    }
  }

  // ==========================================================================
  // Topic Inspector Header
  // ==========================================================================
  renderTopicHeader(indicateUpdate = false) {
    const titleEl = document.getElementById('mqtt-selected-topic-title');
    const unselectBtn = document.getElementById('btn-mqtt-unselect-topic');
    const copyBtn = document.getElementById('btn-copy-topic-name');
    const metaChips = document.getElementById('mqtt-topic-meta-chips');
    const qosChip = document.getElementById('chip-topic-qos');
    const retainChip = document.getElementById('chip-topic-retain');
    const countChip = document.getElementById('chip-topic-count');
    const timeChip = document.getElementById('chip-topic-time');

    if (!this.selectedTopic) {
      if (titleEl) titleEl.textContent = 'Global Message Stream (All Topics)';
      if (unselectBtn) {
        if (typeof window !== 'undefined' && window.innerWidth <= 768) {
          unselectBtn.style.display = 'inline-flex';
          unselectBtn.textContent = '← Topics';
        } else {
          unselectBtn.style.display = 'none';
        }
      }
      if (copyBtn) copyBtn.style.display = 'none';
      if (metaChips) metaChips.style.display = 'none';
      return;
    }

    if (titleEl) titleEl.textContent = this.selectedTopic;
    if (unselectBtn) {
      unselectBtn.style.display = 'inline-flex';
      unselectBtn.textContent = (typeof window !== 'undefined' && window.innerWidth <= 768) ? '← Topics' : '← All Topics';
    }
    if (copyBtn) copyBtn.style.display = 'inline-block';
    if (metaChips) metaChips.style.display = 'flex';

    const history = this.topicHistory.get(this.selectedTopic) || [];
    const latest = history[history.length - 1];

    if (countChip) {
      countChip.textContent = `${history.length} msgs`;
      if (indicateUpdate) {
        this.indicateCountUpdate(countChip);
      }
    }
    if (latest) {
      if (qosChip) qosChip.textContent = `QoS ${latest.qos}`;
      if (retainChip) retainChip.style.display = latest.retain ? 'inline-block' : 'none';
      if (timeChip) {
        const timeStr = latest.timestamp.toTimeString().split(' ')[0] + '.' + String(latest.timestamp.getMilliseconds()).padStart(3, '0');
        timeChip.textContent = timeStr;
      }
    }
  }

  // ==========================================================================
  // Format Switcher & Panels (Raw, JSON, Diff, Table, Graph, Live Stream)
  // ==========================================================================
  switchFormat(fmt) {
    this.activeFormat = fmt;

    // Update pill states
    document.querySelectorAll('.mqtt-format-pill').forEach(btn => {
      const isActive = btn.dataset.format === fmt;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });

    // Toggle panels
    const panelMap = {
      raw: document.getElementById('mqtt-view-raw'),
      json: document.getElementById('mqtt-view-json'),
      diff: document.getElementById('mqtt-view-diff'),
      table: document.getElementById('mqtt-view-table'),
      graph: document.getElementById('mqtt-view-graph'),
      stream: document.getElementById('mqtt-view-stream'),
      publish: document.getElementById('mqtt-view-publish')
    };

    for (const [key, el] of Object.entries(panelMap)) {
      if (el && el.style) {
        const isCurrent = key === fmt;
        el.style.display = isCurrent ? 'flex' : 'none';
      }
    }

    const autoScrollBtn = document.getElementById('mqtt-autoscroll-btn');
    if (autoScrollBtn && autoScrollBtn.style) {
      autoScrollBtn.style.display = fmt === 'stream' ? 'inline-flex' : 'none';
    }

    const btnCopyPayload = document.getElementById('btn-copy-payload');
    const btnExportTopic = document.getElementById('btn-export-topic-history');
    if (btnCopyPayload && btnCopyPayload.style) btnCopyPayload.style.display = fmt === 'publish' ? 'none' : 'inline-block';
    if (btnExportTopic && btnExportTopic.style) btnExportTopic.style.display = fmt === 'publish' ? 'none' : 'inline-block';

    this.renderFormatView();
  }

  renderFormatView() {
    switch (this.activeFormat) {
      case 'raw':
        this.renderRawView();
        break;
      case 'json':
        this.renderJsonView();
        break;
      case 'diff':
        this.renderDiffView();
        break;
      case 'table':
        this.renderHistoryTable();
        break;
      case 'graph':
        this.renderHistoryGraph();
        break;
      case 'stream':
        this.renderStreamView();
        break;
      case 'publish':
        this.renderPublishView();
        break;
    }
  }

  renderPublishView() {
    const pubTopic = document.getElementById('mqtt-pub-topic');
    if (pubTopic && this.selectedTopic && !pubTopic.value) {
      pubTopic.value = this.selectedTopic;
    }
  }

  getLatestMessage(topic) {
    if (!topic) return this.messages[this.messages.length - 1] || null;
    const history = this.topicHistory.get(topic) || [];
    return history[history.length - 1] || null;
  }

  // 1. Raw Plain-Text View
  renderRawView() {
    const container = document.getElementById('mqtt-raw-payload-content');
    if (!container) return;

    const latest = this.getLatestMessage(this.selectedTopic);
    if (!latest) {
      container.innerHTML = '<div class="mqtt-empty-box">No messages received yet for this topic.</div>';
      return;
    }

    container.innerHTML = `<code>${this.escapeHtml(latest.payload)}</code>`;
  }

  // 2. Syntax-Highlighted JSON View
  renderJsonView() {
    const container = document.getElementById('mqtt-json-payload-content');
    if (!container) return;

    const latest = this.getLatestMessage(this.selectedTopic);
    if (!latest) {
      container.innerHTML = '<div class="mqtt-empty-box">No messages received yet for this topic.</div>';
      return;
    }

    try {
      const parsed = JSON.parse(latest.payload);
      const highlighted = this.syntaxHighlightJson(parsed);
      container.innerHTML = `<pre>${highlighted}</pre>`;
    } catch (e) {
      container.innerHTML = `
        <div style="margin-bottom: 0.75rem; color: var(--accent-amber); font-size: 0.8rem;">
          ℹ Payload is plain text (not JSON). Showing raw output:
        </div>
        <code>${this.escapeHtml(latest.payload)}</code>
      `;
    }
  }

  syntaxHighlightJson(json) {
    let str = JSON.stringify(json, null, 2);
    str = this.escapeHtml(str);
    return str.replace(/("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g, (match) => {
      let cls = 'json-num';
      if (/^"/.test(match)) {
        if (/:$/.test(match)) {
          cls = 'json-key';
        } else {
          cls = 'json-str';
        }
      } else if (/true|false/.test(match)) {
        cls = 'json-bool';
      } else if (/null/.test(match)) {
        cls = 'json-null';
      }
      return `<span class="${cls}">${match}</span>`;
    });
  }

  // 3. Diff vs Previous Update View
  renderDiffView() {
    const summaryEl = document.getElementById('mqtt-diff-summary');
    const contentEl = document.getElementById('mqtt-diff-content');
    if (!contentEl) return;

    if (!this.selectedTopic) {
      contentEl.innerHTML = '<div class="mqtt-empty-box">Select a topic on the left to inspect updates and diffs.</div>';
      return;
    }

    const history = this.topicHistory.get(this.selectedTopic) || [];
    if (history.length < 2) {
      contentEl.innerHTML = '<div class="mqtt-empty-box">Topic has only 1 message so far. Waiting for next update to display difference.</div>';
      if (summaryEl) summaryEl.innerHTML = '<span>Only 1 update recorded for this topic.</span>';
      return;
    }

    const curr = history[history.length - 1];
    const prev = history[history.length - 2];

    const prevTime = prev.timestamp.toTimeString().split(' ')[0] + '.' + String(prev.timestamp.getMilliseconds()).padStart(3, '0');
    const currTime = curr.timestamp.toTimeString().split(' ')[0] + '.' + String(curr.timestamp.getMilliseconds()).padStart(3, '0');

    // Attempt JSON property delta comparison
    let isBothJson = false;
    let prevJson, currJson;
    try {
      prevJson = JSON.parse(prev.payload);
      currJson = JSON.parse(curr.payload);
      isBothJson = typeof prevJson === 'object' && prevJson !== null && typeof currJson === 'object' && currJson !== null;
    } catch (e) {
      isBothJson = false;
    }

    if (isBothJson) {
      const deltas = this.calculateJsonDeltas(prevJson, currJson);
      if (summaryEl) {
        summaryEl.innerHTML = `
          <span>Comparing: <strong>${prevTime}</strong> ➔ <strong>${currTime}</strong></span>
          <span class="mqtt-chip chip-accent">${deltas.length} property changes</span>
        `;
      }

      if (deltas.length === 0) {
        contentEl.innerHTML = '<div class="mqtt-empty-box" style="color: var(--accent-emerald);">✓ Payload is identical to previous update. Zero field changes.</div>';
        return;
      }

      let deltaHtml = '<div style="display: flex; flex-direction: column; gap: 0.35rem;">';
      deltas.forEach(d => {
        deltaHtml += `
          <div class="diff-row ${d.type === 'added' ? 'diff-add' : d.type === 'removed' ? 'diff-del' : 'diff-add'}">
            <span style="font-weight: 700; width: 180px; flex-shrink: 0;">${this.escapeHtml(d.key)}:</span>
            <span>${this.escapeHtml(String(d.oldVal))} ➔ <strong style="color: var(--text-main);">${this.escapeHtml(String(d.newVal))}</strong></span>
          </div>
        `;
      });
      deltaHtml += '</div>';
      contentEl.innerHTML = deltaHtml;

    } else {
      // Plain text line-by-line diff
      if (summaryEl) {
        summaryEl.innerHTML = `<span>Comparing text update: <strong>${prevTime}</strong> ➔ <strong>${currTime}</strong></span>`;
      }

      if (curr.payload === prev.payload) {
        contentEl.innerHTML = '<div class="mqtt-empty-box" style="color: var(--accent-emerald);">✓ Payload is identical to previous update.</div>';
        return;
      }

      contentEl.innerHTML = `
        <div class="diff-row diff-del">- ${this.escapeHtml(prev.payload)}</div>
        <div class="diff-row diff-add">+ ${this.escapeHtml(curr.payload)}</div>
      `;
    }
  }

  calculateJsonDeltas(prev, curr, prefix = '') {
    const changes = [];
    const allKeys = new Set([...Object.keys(prev || {}), ...Object.keys(curr || {})]);

    for (const key of allKeys) {
      const fullKey = prefix ? `${prefix}.${key}` : key;
      const vOld = prev ? prev[key] : undefined;
      const vNew = curr ? curr[key] : undefined;

      if (vOld === undefined) {
        changes.push({ key: fullKey, type: 'added', oldVal: 'undefined', newVal: JSON.stringify(vNew) });
      } else if (vNew === undefined) {
        changes.push({ key: fullKey, type: 'removed', oldVal: JSON.stringify(vOld), newVal: 'undefined' });
      } else if (typeof vOld === 'object' && vOld !== null && typeof vNew === 'object' && vNew !== null && !Array.isArray(vOld)) {
        changes.push(...this.calculateJsonDeltas(vOld, vNew, fullKey));
      } else if (JSON.stringify(vOld) !== JSON.stringify(vNew)) {
        changes.push({ key: fullKey, type: 'modified', oldVal: JSON.stringify(vOld), newVal: JSON.stringify(vNew) });
      }
    }

    return changes;
  }

  // 4. Historical Values Table View
  renderHistoryTable() {
    const tbody = document.getElementById('mqtt-history-tbody');
    const countLabel = document.getElementById('mqtt-table-count-label');
    if (!tbody) return;

    if (!this.selectedTopic) {
      tbody.innerHTML = '<tr><td colspan="7" class="mqtt-empty-box" style="padding: 2rem;">Select a topic on the left to inspect its historical values table.</td></tr>';
      if (countLabel) countLabel.textContent = '0 entries';
      return;
    }

    const history = this.topicHistory.get(this.selectedTopic) || [];
    const filtered = history.filter(item => {
      if (!this.tableSearchQuery) return true;
      return item.payload.toLowerCase().includes(this.tableSearchQuery);
    });

    if (countLabel) countLabel.textContent = `${filtered.length} of ${history.length} updates`;

    if (filtered.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="mqtt-empty-box" style="padding: 2rem;">No historical values match the search filter.</td></tr>';
      return;
    }

    tbody.innerHTML = '';
    // Show newest first
    filtered.slice().reverse().forEach((msg, idx) => {
      const tr = document.createElement('tr');
      const timeStr = msg.timestamp.toTimeString().split(' ')[0] + '.' + String(msg.timestamp.getMilliseconds()).padStart(3, '0');

      tr.innerHTML = `
        <td style="color: var(--text-dim);">${filtered.length - idx}</td>
        <td>${timeStr}</td>
        <td class="mqtt-payload-cell" title="${this.escapeHtml(msg.payload)}"><code>${this.escapeHtml(msg.payload)}</code></td>
        <td><span class="mqtt-chip">${msg.bytes} B</span></td>
        <td><span class="mqtt-chip badge-qos">Q${msg.qos}</span></td>
        <td>${msg.retain ? '<span class="mqtt-chip badge-retained">Retain</span>' : '<span style="color: var(--text-dim);">-</span>'}</td>
        <td>
          <button class="mqtt-copy-btn" title="Copy value" data-copy-val="${this.escapeHtml(msg.payload)}">Copy</button>
        </td>
      `;

      tr.querySelector('.mqtt-copy-btn').addEventListener('click', (e) => {
        navigator.clipboard.writeText(msg.payload).then(() => {
          e.target.textContent = 'Copied!';
          setTimeout(() => { e.target.textContent = 'Copy'; }, 1500);
        });
      });

      tbody.appendChild(tr);
    });
  }

  // 5. Historical Values Graph View (Chart.js)
  renderHistoryGraph() {
    const canvas = document.getElementById('mqtt-topic-chart');
    const emptyEl = document.getElementById('mqtt-chart-empty');
    const propBox = document.getElementById('mqtt-graph-prop-select-box');
    const propSelect = document.getElementById('mqtt-graph-prop');
    const statMin = document.getElementById('mqtt-graph-stat-min');
    const statMax = document.getElementById('mqtt-graph-stat-max');
    const statAvg = document.getElementById('mqtt-graph-stat-avg');
    const statCur = document.getElementById('mqtt-graph-stat-cur');

    if (!canvas) return;

    if (!this.selectedTopic) {
      if (emptyEl) {
        emptyEl.textContent = 'Select a topic on the left to visualize historical data.';
        emptyEl.style.display = 'flex';
      }
      if (propBox) propBox.style.display = 'none';
      if (this.chartInstance) {
        this.chartInstance.destroy();
        this.chartInstance = null;
      }
      return;
    }

    const history = this.topicHistory.get(this.selectedTopic) || [];
    if (history.length === 0) {
      if (emptyEl) {
        emptyEl.textContent = 'No messages received for this topic yet.';
        emptyEl.style.display = 'flex';
      }
      return;
    }

    // Inspect historical payloads to extract numeric points
    const numericKeys = new Set();
    history.forEach(h => {
      try {
        const obj = JSON.parse(h.payload);
        if (typeof obj === 'object' && obj !== null) {
          for (const [k, v] of Object.entries(obj)) {
            if (typeof v === 'number' || (!isNaN(parseFloat(v)) && isFinite(v))) {
              numericKeys.add(k);
            }
          }
        }
      } catch (e) {
        // Plain text
      }
    });

    const isDirectNumber = history.some(h => !isNaN(parseFloat(h.payload)) && isFinite(h.payload));

    // Handle JSON property dropdown
    if (numericKeys.size > 0) {
      if (propBox) propBox.style.display = 'flex';
      if (propSelect) {
        const currentSelected = this.selectedGraphProperty || Array.from(numericKeys)[0];
        propSelect.innerHTML = '';
        numericKeys.forEach(k => {
          const opt = document.createElement('option');
          opt.value = k;
          opt.textContent = k;
          opt.selected = k === currentSelected;
          propSelect.appendChild(opt);
        });
        this.selectedGraphProperty = currentSelected;
      }
    } else {
      if (propBox) propBox.style.display = 'none';
      this.selectedGraphProperty = null;
    }

    // Extract datapoints
    const labels = [];
    const values = [];

    history.forEach(h => {
      const timeStr = h.timestamp.toTimeString().split(' ')[0];
      let val = null;

      if (this.selectedGraphProperty) {
        try {
          const obj = JSON.parse(h.payload);
          if (obj && obj[this.selectedGraphProperty] !== undefined) {
            val = parseFloat(obj[this.selectedGraphProperty]);
          }
        } catch (e) {
          val = null;
        }
      } else if (isDirectNumber) {
        val = parseFloat(h.payload);
      }

      if (val !== null && !isNaN(val)) {
        labels.push(timeStr);
        values.push(val);
      }
    });

    if (values.length === 0) {
      if (emptyEl) {
        emptyEl.textContent = 'Payloads for this topic do not contain numeric data to chart.';
        emptyEl.style.display = 'flex';
      }
      if (this.chartInstance) {
        this.chartInstance.destroy();
        this.chartInstance = null;
      }
      return;
    }

    if (emptyEl) emptyEl.style.display = 'none';

    // Calculate metrics
    const minVal = Math.min(...values);
    const maxVal = Math.max(...values);
    const avgVal = (values.reduce((a, b) => a + b, 0) / values.length).toFixed(2);
    const curVal = values[values.length - 1];

    if (statMin) statMin.textContent = `Min: ${minVal}`;
    if (statMax) statMax.textContent = `Max: ${maxVal}`;
    if (statAvg) statAvg.textContent = `Avg: ${avgVal}`;
    if (statCur) statCur.textContent = `Current: ${curVal}`;

    // Render Chart.js
    if (typeof window.Chart === 'undefined') {
      if (emptyEl) {
        emptyEl.textContent = 'Chart.js library not available.';
        emptyEl.style.display = 'flex';
      }
      return;
    }

    if (this.chartInstance) {
      this.chartInstance.destroy();
      this.chartInstance = null;
    }

    const ctx = canvas.getContext('2d');
    const gradient = ctx.createLinearGradient(0, 0, 0, 300);
    gradient.addColorStop(0, 'rgba(6, 182, 212, 0.45)');
    gradient.addColorStop(1, 'rgba(6, 182, 212, 0.0)');

    const datasetLabel = this.selectedGraphProperty ? `${this.selectedTopic} (${this.selectedGraphProperty})` : this.selectedTopic;

    this.chartInstance = new window.Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [{
          label: datasetLabel,
          data: values,
          borderColor: '#06b6d4',
          borderWidth: 2,
          backgroundColor: gradient,
          fill: true,
          tension: 0.2,
          pointRadius: values.length > 40 ? 0 : 3,
          pointHoverRadius: 6,
          pointBackgroundColor: '#06b6d4'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: '#161e2e',
            titleColor: '#f3f4f6',
            bodyColor: '#06b6d4',
            borderColor: 'rgba(255, 255, 255, 0.1)',
            borderWidth: 1,
            padding: 8
          }
        },
        scales: {
          x: {
            grid: { color: 'rgba(255, 255, 255, 0.05)' },
            ticks: { color: '#6b7280', maxTicksLimit: 8 }
          },
          y: {
            grid: { color: 'rgba(255, 255, 255, 0.05)' },
            ticks: { color: '#6b7280' }
          }
        }
      }
    });
  }

  // 6. Live Streaming View
  renderStreamView() {
    const container = document.getElementById('mqtt-messages-list');
    if (!container) return;

    container.innerHTML = '';
    const filtered = this.selectedTopic
      ? this.messages.filter(m => m.topic === this.selectedTopic || m.topic.startsWith(this.selectedTopic + '/'))
      : this.messages;

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="mqtt-stream-empty">
          <svg viewBox="0 0 24 24" aria-hidden="true" style="width: 44px; height: 44px; fill: var(--text-dim); margin-bottom: 0.5rem;">
            <path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm1 14.93V17a1 1 0 0 1-2 0v-.07A8 8 0 0 1 4.07 10H5a1 1 0 0 1 0-2h-.93A8 8 0 0 1 11 4.07V5a1 1 0 0 1 2 0v-.93A8 8 0 0 1 19.93 11H19a1 1 0 0 1 0 2h.93A8 8 0 0 1 13 16.93zM12 8a4 4 0 1 0 4 4 4 4 0 0 0-4-4z"/>
          </svg>
          <p>No messages match the current stream filter.</p>
        </div>
      `;
      return;
    }

    filtered.forEach(msg => {
      container.appendChild(this.createMessageCard(msg));
    });

    if (this.autoScroll) {
      container.scrollTop = container.scrollHeight;
    }
  }

  renderStreamMessage(msg) {
    const container = document.getElementById('mqtt-messages-list');
    if (!container) return;

    if (this.selectedTopic && msg.topic !== this.selectedTopic && !msg.topic.startsWith(this.selectedTopic + '/')) {
      return;
    }

    const empty = container.querySelector('.mqtt-stream-empty');
    if (empty) empty.remove();

    const card = this.createMessageCard(msg);
    container.appendChild(card);

    while (container.children.length > this.maxGlobalMessages) {
      container.removeChild(container.firstElementChild);
    }

    if (this.autoScroll) {
      container.scrollTop = container.scrollHeight;
    }
  }

  createMessageCard(msg) {
    const card = document.createElement('div');
    card.className = 'mqtt-msg-card';
    card.id = `mqtt-msg-${msg.id}`;

    const timeStr = msg.timestamp.toTimeString().split(' ')[0] + '.' + String(msg.timestamp.getMilliseconds()).padStart(3, '0');

    let formattedPayload = msg.payload;
    try {
      const obj = JSON.parse(msg.payload);
      formattedPayload = JSON.stringify(obj, null, 2);
    } catch (e) {
      // Raw string
    }

    card.innerHTML = `
      <div class="mqtt-msg-header">
        <span class="mqtt-msg-topic" title="Click to inspect this topic">${this.escapeHtml(msg.topic)}</span>
        <div class="mqtt-msg-meta">
          <span class="mqtt-msg-badge badge-qos">QoS ${msg.qos}</span>
          ${msg.retain ? '<span class="mqtt-msg-badge badge-retained">Retained</span>' : ''}
          <span class="mqtt-msg-time">${timeStr} (${msg.bytes} B)</span>
        </div>
      </div>
      <div class="mqtt-msg-payload">
        <code>${this.escapeHtml(formattedPayload)}</code>
        <button class="mqtt-copy-btn" title="Copy payload">Copy</button>
      </div>
    `;

    // Click topic in message card -> selects topic!
    card.querySelector('.mqtt-msg-topic').addEventListener('click', () => {
      this.selectTopic(msg.topic);
    });

    // Copy payload button
    card.querySelector('.mqtt-copy-btn').addEventListener('click', (e) => {
      navigator.clipboard.writeText(msg.payload).then(() => {
        e.target.textContent = 'Copied!';
        setTimeout(() => { e.target.textContent = 'Copy'; }, 1500);
      });
    });

    return card;
  }

  // ==========================================================================
  // Publisher Logic
  // ==========================================================================
  handlePayloadTypeChange(type, setTemplateIfEmpty = false) {
    const inputPayload = document.getElementById('mqtt-pub-payload');
    const btnFormatJson = document.getElementById('btn-format-json-payload');

    if (btnFormatJson && btnFormatJson.style) {
      btnFormatJson.style.display = type === 'json' ? 'inline-block' : 'none';
    }

    if (!inputPayload) return;

    const placeholders = {
      json: '{\n  "state": "ON"\n}',
      plain: 'Enter plain text message...',
      number: 'e.g. 21.5 or 100',
      boolean: 'true or false',
      openhab: 'ON, OFF, OPEN, CLOSED, etc.'
    };

    inputPayload.placeholder = placeholders[type] || '';

    if (setTemplateIfEmpty && !inputPayload.value.trim()) {
      const templates = {
        json: '{\n  \n}',
        boolean: 'true',
        openhab: 'ON',
        number: '0',
        plain: ''
      };
      if (templates[type] !== undefined) {
        inputPayload.value = templates[type];
      }
    }
  }

  copyCurrentToPayload() {
    const inputTopic = document.getElementById('mqtt-pub-topic');
    const inputPayload = document.getElementById('mqtt-pub-payload');
    const selType = document.getElementById('mqtt-pub-type');
    const btnCopyCurrent = document.getElementById('btn-copy-current-to-payload');
    const statusEl = document.getElementById('mqtt-pub-status');

    const targetTopic = (inputTopic?.value.trim()) || this.selectedTopic;
    if (!targetTopic) {
      if (statusEl) this.showPublishStatus(statusEl, 'Select or enter a topic first', false);
      return;
    }

    const latest = this.getLatestMessage(targetTopic);
    if (!latest) {
      if (statusEl) this.showPublishStatus(statusEl, `No messages received yet for "${targetTopic}"`, false);
      return;
    }

    let payloadVal = latest.payload;
    let detectedType = 'plain';

    try {
      const parsed = JSON.parse(payloadVal);
      if (typeof parsed === 'object' && parsed !== null) {
        detectedType = 'json';
        payloadVal = JSON.stringify(parsed, null, 2);
      } else if (typeof parsed === 'number') {
        detectedType = 'number';
      } else if (typeof parsed === 'boolean') {
        detectedType = 'boolean';
      }
    } catch {
      const trimmed = payloadVal.trim();
      if (['ON', 'OFF', 'OPEN', 'CLOSED'].includes(trimmed)) {
        detectedType = 'openhab';
      } else if (trimmed === 'true' || trimmed === 'false') {
        detectedType = 'boolean';
      } else if (!isNaN(Number(trimmed)) && trimmed !== '') {
        detectedType = 'number';
      } else {
        detectedType = 'plain';
      }
    }

    if (inputPayload) inputPayload.value = payloadVal;
    if (selType) {
      selType.value = detectedType;
      this.handlePayloadTypeChange(detectedType, false);
    }

    if (btnCopyCurrent) {
      const origHtml = btnCopyCurrent.innerHTML;
      btnCopyCurrent.textContent = 'Copied!';
      setTimeout(() => { btnCopyCurrent.innerHTML = origHtml; }, 1500);
    }

    if (statusEl) {
      this.showPublishStatus(statusEl, `Copied latest payload from ${targetTopic}`, true);
    }
  }

  handlePublish() {
    const inputTopic = document.getElementById('mqtt-pub-topic');
    const inputQos = document.getElementById('mqtt-pub-qos');
    const chkRetain = document.getElementById('mqtt-pub-retain');
    const inputPayload = document.getElementById('mqtt-pub-payload');
    const statusEl = document.getElementById('mqtt-pub-status');
    const selType = document.getElementById('mqtt-pub-type');

    if (!this.client || this.status !== 'connected') {
      this.showPublishStatus(statusEl, 'Error: Broker not connected', false);
      return;
    }

    const topic = inputTopic.value.trim();
    if (!topic) {
      this.showPublishStatus(statusEl, 'Error: Topic is required', false);
      return;
    }

    const payloadType = selType ? selType.value : 'plain';
    const payload = inputPayload.value;

    // Validate based on payload type if payload is provided
    if (payload.trim()) {
      if (payloadType === 'json') {
        try {
          JSON.parse(payload);
        } catch (err) {
          this.showPublishStatus(statusEl, 'Error: Payload is not valid JSON (' + err.message + ')', false);
          return;
        }
      } else if (payloadType === 'number') {
        if (isNaN(Number(payload.trim()))) {
          this.showPublishStatus(statusEl, 'Error: Payload must be a valid number', false);
          return;
        }
      } else if (payloadType === 'boolean') {
        const lower = payload.trim().toLowerCase();
        if (lower !== 'true' && lower !== 'false') {
          this.showPublishStatus(statusEl, 'Error: Payload must be "true" or "false"', false);
          return;
        }
      }
    }

    const qos = parseInt(inputQos.value, 10) || 0;
    const retain = Boolean(chkRetain && chkRetain.checked);

    OpenHabApi.publishMqttMessage(this.activeProfile, { topic, payload, qos, retain })
      .then(() => {
        this.showPublishStatus(statusEl, `Published successfully to ${topic}`, true);
      })
      .catch((err) => {
        this.showPublishStatus(statusEl, 'Failed to publish: ' + err.message, false);
      });
  }

  showPublishStatus(el, msg, isSuccess) {
    if (!el) return;
    el.textContent = msg;
    el.className = 'mqtt-pub-status ' + (isSuccess ? 'success' : 'error');
    el.style.display = 'block';
    setTimeout(() => {
      el.style.display = 'none';
    }, 4000);
  }

  // ==========================================================================
  // Stats & Status Bar
  // ==========================================================================
  startRateMonitor() {
    if (this._rateInterval) clearInterval(this._rateInterval);

    this._rateInterval = setInterval(() => {
      const now = Date.now();
      const cutoff = now - 1000;
      this._recentMsgTimestamps = this._recentMsgTimestamps.filter(t => t > cutoff);
      this.messageRate = this._recentMsgTimestamps.length;

      const rateEl = document.getElementById('stat-mqtt-rate');
      if (rateEl) rateEl.textContent = `${this.messageRate} msg/s`;
    }, 1000);
  }

  indicateCountUpdate(element) {
    if (!element) return;

    const now = Date.now();
    // Throttle visual indication to at most once every 80ms to remain silky-smooth under high throughput
    if (element._lastIndicate && now - element._lastIndicate < 80) {
      return;
    }
    element._lastIndicate = now;

    if (typeof element.animate === 'function') {
      try {
        element.animate([
          { transform: 'scale(1.35)', color: '#38bdf8', textShadow: '0 0 10px rgba(56, 189, 248, 0.85)' },
          { transform: 'scale(1.15)', color: '#7dd3fc', textShadow: '0 0 6px rgba(56, 189, 248, 0.5)', offset: 0.5 },
          { transform: 'scale(1)', color: 'var(--accent-cyan)', textShadow: 'none' }
        ], {
          duration: 400,
          easing: 'ease-out'
        });
      } catch (e) {}
    }

    if (element.classList) {
      element.classList.remove('count-updated');
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          element.classList.add('count-updated');
          if (element._indicateTimer) clearTimeout(element._indicateTimer);
          element._indicateTimer = setTimeout(() => {
            element.classList.remove('count-updated');
          }, 400);
        });
      } else {
        element.classList.add('count-updated');
        if (element._indicateTimer) clearTimeout(element._indicateTimer);
        element._indicateTimer = setTimeout(() => {
          element.classList.remove('count-updated');
        }, 400);
      }
    }

    const chip = element.closest ? element.closest('.mqtt-stat-chip') : null;
    if (chip) {
      if (typeof chip.animate === 'function') {
        try {
          chip.animate([
            { borderColor: 'rgba(56, 189, 248, 0.7)', boxShadow: '0 0 10px rgba(6, 182, 212, 0.35)' },
            { borderColor: 'var(--border-color)', boxShadow: 'none' }
          ], {
            duration: 400,
            easing: 'ease-out'
          });
        } catch (e) {}
      }
      if (chip.classList) {
        chip.classList.remove('stat-updated');
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            chip.classList.add('stat-updated');
            if (chip._indicateTimer) clearTimeout(chip._indicateTimer);
            chip._indicateTimer = setTimeout(() => {
              chip.classList.remove('stat-updated');
            }, 400);
          });
        } else {
          chip.classList.add('stat-updated');
          if (chip._indicateTimer) clearTimeout(chip._indicateTimer);
          chip._indicateTimer = setTimeout(() => {
            chip.classList.remove('stat-updated');
          }, 400);
        }
      }
    }
  }

  updateStatsUI(indicateUpdate = false) {
    const countEl = document.getElementById('stat-mqtt-count');
    const topicsEl = document.getElementById('stat-mqtt-topics');
    const bytesEl = document.getElementById('stat-mqtt-bytes');

    const total = this.totalMessages !== undefined ? this.totalMessages : this.messages.length;
    if (countEl) {
      countEl.textContent = `${total.toLocaleString()} msgs`;
      if (indicateUpdate) {
        this.indicateCountUpdate(countEl);
      }
    }
    if (topicsEl) topicsEl.textContent = `${this.topicHistory.size} topics`;
    if (bytesEl) {
      const kb = (this.totalBytes / 1024).toFixed(1);
      bytesEl.textContent = `${kb} KB`;
    }
  }

  updateStatusUI(status, detail = '') {
    this.status = status;
    const badge = document.getElementById('mqtt-connection-badge');
    const text = document.getElementById('mqtt-connection-text');
    const btn = document.getElementById('btn-mqtt-connect');

    if (badge && text) {
      badge.className = 'connection-badge ' + (status === 'connected' ? 'connected' : status === 'connecting' ? 'connecting' : status === 'error' ? 'disconnected' : 'closed');
      if (status === 'connected') {
        text.textContent = 'Connected';
      } else if (status === 'connecting') {
        text.textContent = detail || 'Connecting...';
      } else if (status === 'error') {
        text.textContent = detail || 'Connection Error';
      } else {
        text.textContent = 'Disconnected';
      }
    }

    if (btn) {
      const isActive = status === 'connected' || status === 'connecting';
      btn.title = status === 'connected'
        ? 'Disconnect from MQTT broker'
        : status === 'connecting'
          ? 'Connecting to MQTT broker (click to cancel)'
          : 'Connect to MQTT broker';
      btn.setAttribute('aria-label', btn.title);
      btn.style.color = isActive ? 'var(--accent-emerald)' : '';
      btn.style.borderColor = isActive ? 'rgba(16, 185, 129, 0.45)' : '';
    }
  }

  // ==========================================================================
  // Export Helpers
  // ==========================================================================
  exportMessages() {
    if (this.messages.length === 0) {
      alert('No messages to export');
      return;
    }
    this.downloadJson(this.messages, `mqtt-all-${this.activeProfile}-${this.formatDateForFile(new Date())}.json`);
  }

  exportTopicHistory() {
    if (!this.selectedTopic) {
      this.exportMessages();
      return;
    }
    const history = this.topicHistory.get(this.selectedTopic) || [];
    if (history.length === 0) {
      alert('No history captured for this topic');
      return;
    }
    const safeTopic = this.selectedTopic.replace(/[\/\\?%*:|"<>]/g, '_');
    this.downloadJson(history, `mqtt-${safeTopic}-${this.formatDateForFile(new Date())}.json`);
  }

  downloadJson(data, filename) {
    const jsonStr = JSON.stringify(data, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  formatDateForFile(d) {
    return d.toISOString().replace(/[:.]/g, '-');
  }

  escapeHtml(str) {
    return escapeHtml(str);
  }
}

export default MqttView;
