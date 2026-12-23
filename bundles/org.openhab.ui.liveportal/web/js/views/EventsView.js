/**
 * Real-Time Event Stream (SSE) Monitor View
 */
import { escapeHtml, formatBytes, estimateEventBytes, getTabHeapMemory } from '../core/utils.js';
import { Icons } from '../core/icons.js';

export class EventsView {
  constructor(onOpenChart) {
    this.onOpenChart = onOpenChart;
    this.events = [];
    const savedMax = typeof localStorage !== 'undefined' ? parseInt(localStorage.getItem('openhab_events_max_buffer'), 10) : NaN;
    this.maxEvents = !isNaN(savedMax) && savedMax > 0 ? savedMax : 300;
    this.totalBytes = 0;
    this.isPaused = false;
    this.typeFilter = 'ALL';
    this.searchQuery = '';
    this.eventTimestamps = [];
    this.rateInterval = null;
  }

  mount() {
    this.bindEvents();
    const bufferSelect = document.getElementById('event-buffer-limit');
    if (bufferSelect) bufferSelect.value = String(this.maxEvents);
    this.startRateTracker();
    this.render();
  }

  bindEvents() {
    // Type filters
    document.querySelectorAll('#event-type-filters .filter-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        document.querySelectorAll('#event-type-filters .filter-btn').forEach(b => b.classList.remove('active'));
        e.currentTarget.classList.add('active');
        this.typeFilter = e.currentTarget.dataset.eventType;
        this.render();
      });
    });

    // Buffer limit selector
    const bufferSelect = document.getElementById('event-buffer-limit');
    if (bufferSelect) {
      bufferSelect.addEventListener('change', (e) => {
        const val = parseInt(e.target.value, 10);
        if (!isNaN(val) && val > 0) {
          this.maxEvents = val;
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('openhab_events_max_buffer', String(val));
          }
          if (this.events.length > this.maxEvents) {
            const removed = this.events.slice(this.maxEvents);
            for (const ev of removed) {
              this.totalBytes -= estimateEventBytes(ev);
            }
            this.events.length = this.maxEvents;
            if (this.totalBytes < 0) this.totalBytes = 0;
          }
          this.render();
        }
      });
    }

    // Search input
    const searchInput = document.getElementById('event-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        this.searchQuery = e.target.value.trim().toLowerCase();
        this.render();
      });
    }

    // Pause/Resume
    const pauseBtn = document.getElementById('btn-toggle-stream-pause');
    if (pauseBtn) {
      pauseBtn.addEventListener('click', () => this.togglePause());
    }

    const fabPause = document.getElementById('btn-fab-event-pause');
    if (fabPause) {
      fabPause.addEventListener('click', () => this.togglePause());
    }

    const fabBottom = document.getElementById('btn-fab-event-bottom');
    if (fabBottom) {
      fabBottom.addEventListener('click', () => this.scrollToBottom());
    }

    // Clear
    const clearBtn = document.getElementById('btn-clear-event-feed');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        this.events = [];
        this.totalBytes = 0;
        this.eventTimestamps = [];
        this.updateRateBadge();
        this.render();
      });
    }
  }

  togglePause() {
    this.isPaused = !this.isPaused;
    const pauseBtn = document.getElementById('btn-toggle-stream-pause');
    const fabPause = document.getElementById('btn-fab-event-pause');
    const label = this.isPaused ? 'Resume live event stream' : 'Pause live event stream';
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
    const list = document.getElementById('dedicated-event-feed-list');
    if (list) {
      list.scrollTop = list.scrollHeight;
    }
  }

  startRateTracker() {
    if (this.rateInterval) clearInterval(this.rateInterval);
    this.rateInterval = setInterval(() => this.updateRateBadge(), 500);
  }

  updateRateBadge() {
    const rateBadge = document.getElementById('event-stream-rate');
    if (!rateBadge) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    while (this.eventTimestamps.length > 0 && this.eventTimestamps[0] < now - 2000) {
      this.eventTimestamps.shift();
    }
    const ratePerSec = this.eventTimestamps.length / 2;
    const rate = Math.round(ratePerSec * 60);
    rateBadge.textContent = `${rate} msg/min`;
    rateBadge.title = `Current event arrival rate: ${rate} msg/min (measured over 2s rolling window)`;

    if (rate > 3000) {
      rateBadge.style.background = 'rgba(245, 158, 11, 0.15)';
      rateBadge.style.color = 'var(--accent-amber)';
    } else if (rate > 0) {
      rateBadge.style.background = 'rgba(16, 185, 129, 0.15)';
      rateBadge.style.color = 'var(--accent-emerald)';
    } else {
      rateBadge.style.background = '';
      rateBadge.style.color = '';
    }
  }

  scheduleRender() {
    if (this._renderScheduled) return;
    this._renderScheduled = true;
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 16);
    raf(() => {
      this._renderScheduled = false;
      this.render();
    });
  }

  addEvent(event) {
    if (this.isPaused) return;

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.eventTimestamps.push(now);
    this.updateRateBadge();

    this.events.unshift(event);
    this.totalBytes += estimateEventBytes(event);

    if (this.events.length > this.maxEvents) {
      const popped = this.events.pop();
      if (popped) {
        this.totalBytes -= estimateEventBytes(popped);
      }
    }
    if (this.totalBytes < 0) this.totalBytes = 0;

    this.scheduleRender();
  }

  render() {
    const list = document.getElementById('dedicated-event-feed-list');
    const counter = document.getElementById('event-stream-counter');
    const memoryBadge = document.getElementById('event-memory-badge');
    if (!list) return;

    if (counter) {
      counter.textContent = `${this.events.length} / ${this.maxEvents} Live Events`;
    }
    if (memoryBadge) {
      const formatted = formatBytes(this.totalBytes);
      memoryBadge.textContent = `~${formatted}`;
      const heap = getTabHeapMemory();
      const heapStr = heap ? ` | Tab Heap: ${formatBytes(heap)}` : '';
      memoryBadge.title = `Estimated in-memory buffer: ${formatted} (${this.events.length} events)${heapStr}`;
    }

    const filtered = this.events.filter(ev => {
      if (this.typeFilter !== 'ALL' && ev.type !== this.typeFilter) {
        return false;
      }
      if (this.searchQuery) {
        const itemMatch = ev.itemName && ev.itemName.toLowerCase().includes(this.searchQuery);
        const stateMatch = ev.state && String(ev.state).toLowerCase().includes(this.searchQuery);
        const typeMatch = ev.type && ev.type.toLowerCase().includes(this.searchQuery);
        return itemMatch || stateMatch || typeMatch;
      }
      return true;
    });

    if (filtered.length === 0) {
      list.innerHTML = `
        <div style="text-align: center; padding: 3rem 1rem; color: var(--text-dim);">
          <svg style="width: 40px; height: 40px; fill: currentColor; margin-bottom: 0.5rem;" viewBox="0 0 24 24">
            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 14h-2v-2h2v2zm0-4h-2V7h2v5z"/>
          </svg>
          <p>No events matching current filter or search criteria</p>
        </div>
      `;
      return;
    }

    list.innerHTML = filtered.slice(0, 150).map(ev => {
      const timeStr = ev.timestamp ? ev.timestamp.toTimeString().split(' ')[0] : '';
      let typeBadgeClass = 'event-type-state';
      if (ev.type === 'ItemCommandEvent') typeBadgeClass = 'event-type-cmd';
      else if (ev.type === 'ItemStateChangedEvent') typeBadgeClass = 'event-type-changed';

      const safeItem = escapeHtml(ev.itemName || '');
      const safeState = escapeHtml(ev.state !== undefined && ev.state !== null ? String(ev.state) : '');
      const safeType = escapeHtml((ev.type || '').replace('Item', ''));

      return `
        <div class="event-entry">
          <span class="event-time">${timeStr}</span>
          <span class="event-type-tag ${typeBadgeClass}">${safeType}</span>
          <span class="event-name" title="${safeItem}">${safeItem}</span>
          <span class="event-val" title="${safeState}">${safeState}</span>
          <button class="btn-chart-link" data-event-chart="${safeItem}" title="Open Persistence Chart for ${safeItem}" aria-label="Open Persistence Chart for ${safeItem}">
            <svg style="width: 12px; height: 12px; fill: currentColor;" viewBox="0 0 24 24"><path d="M5 9.2h3V19H5zM10.6 5h2.8v14h-2.8zm5.6 8H19v6h-2.8z"/></svg>
          </button>
        </div>
      `;
    }).join('');

    list.querySelectorAll('[data-event-chart]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const itemName = e.currentTarget.dataset.eventChart;
        if (this.onOpenChart) this.onOpenChart(itemName);
      });
    });
  }
}

export default EventsView;
