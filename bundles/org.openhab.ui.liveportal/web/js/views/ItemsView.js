/**
 * Items & Controls View (Card Grid & Dense List)
 */
import { OpenHabApi } from '../core/api.js';
import { Icons } from '../core/icons.js';
import { ItemsExplorer } from './ItemsExplorer.js';
import { renderCommandEditor } from '../components/CommandEditor.js';
import {
  formatItemState,
  cleanItemLabel,
  isImageItem,
  getImageDataUri,
  isItemSwitch,
  isItemDimmer,
  isItemColor,
  isItemRollershutter,
  isItemOn,
  getItemBrightness,
  hsbToRgbHex,
  escapeHtml,
  trapModalFocus,
  releaseModalFocus,
  formatTimestamp
} from '../core/utils.js';

export class ItemsView {
  constructor(store, onOpenChart) {
    this.store = store;
    this.onOpenChart = onOpenChart;
    const savedView = typeof localStorage !== 'undefined' ? localStorage.getItem('openhab_items_view_mode') : null;
    this.viewMode = savedView === 'explorer' ? 'explorer' : 'list';
    this.stateFormat = localStorage.getItem('openhab_state_format') || 'formatted'; // 'formatted' | 'raw'
    this.typeFilter = 'ALL';
    this.searchQuery = '';
    this.sortColumn = 'name'; // 'name' | 'type' | 'state' | 'activity' | 'lastUpdated'
    this.sortDirection = 'asc'; // 'asc' | 'desc'
    this._activityReorderTimer = null;
    this.activeModalItemName = null;
    this.activeModalDetailedItem = null;
    this.activeDialogMode = 'command'; // 'command' | 'update'
    this.explorer = new ItemsExplorer(store, this);
  }

  mount() {
    this.bindEvents();
    this.explorer.mount();
    this.updateViewMode();
    this.updateFormatButton();
    this.updateSortHeaders();
    this.render();

    this.store.on('itemsLoaded', () => this.render());
    this.store.on('itemUpdated', (item) => this.updateItemDOM(item));
    this.store.on('itemCountersReset', () => {
      this.updateSortHeaders();
      this.render();
    });
  }

  setSort(column, direction = null) {
    if (this.sortColumn === column) {
      this.sortDirection = direction || (this.sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      this.sortColumn = column;
      this.sortDirection = direction || (column === 'activity' || column === 'lastUpdated' ? 'desc' : 'asc');
    }
    this.updateSortHeaders();
    this.render();
  }

  updateSortHeaders() {
    document.querySelectorAll('.sortable-th, .sortable-th-link').forEach(el => {
      const col = el.dataset.sortCol;
      if (!col) return;
      const isActive = (this.sortColumn === col);
      el.classList.toggle('active-sort', isActive);

      const icon = el.querySelector('.sort-icon');
      if (icon) {
        if (isActive) {
          icon.textContent = this.sortDirection === 'asc' ? '▲' : '▼';
          icon.style.opacity = '1';
        } else {
          icon.textContent = (col === 'activity' || col === 'lastUpdated') ? '▼' : '▲';
          icon.style.opacity = '0.35';
        }
      }
    });
  }

  bindEvents() {
    // Search input
    const searchInput = document.getElementById('item-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        this.searchQuery = e.target.value.toLowerCase().trim();
        this.render();
      });
    }

    // Type filters
    document.querySelectorAll('.type-filter-group .filter-btn').forEach(btn => {
      if (btn.closest('#event-type-filters') || btn.closest('#log-level-filters')) return;
      btn.addEventListener('click', (e) => {
        document.querySelectorAll('.type-filter-group .filter-btn').forEach(b => {
          if (!b.closest('#event-type-filters') && !b.closest('#log-level-filters')) {
            b.classList.remove('active');
          }
        });
        e.currentTarget.classList.add('active');
        this.typeFilter = e.currentTarget.dataset.type;
        this.render();
      });
    });

    // State format toggle button (Raw vs Formatted)
    const btnToggleFormat = document.getElementById('btn-toggle-state-format');
    if (btnToggleFormat) {
      btnToggleFormat.addEventListener('click', () => this.toggleStateFormat());
    }

    // View mode toggle buttons (Table vs Explorer)
    const btnTableMode = document.getElementById('btn-items-table-mode');
    const btnExplorerMode = document.getElementById('btn-items-explorer-mode');
    if (btnTableMode) {
      btnTableMode.addEventListener('click', () => this.setViewMode('list'));
    }
    if (btnExplorerMode) {
      btnExplorerMode.addEventListener('click', () => this.setViewMode('explorer'));
    }

    // Delegated column header & counter reset sorting
    document.addEventListener('click', (e) => {
      const sortEl = e.target.closest('[data-sort-col]');
      if (sortEl) {
        const col = sortEl.dataset.sortCol;
        if (col) {
          this.setSort(col);
          return;
        }
      }

      const btnResetCounters = e.target.closest('#btn-reset-item-counters');
      if (btnResetCounters) {
        this.store.resetItemCounters();
        return;
      }
    });

    // Image lightbox modal close
    const btnModalClose = document.getElementById('btn-modal-close-image');
    if (btnModalClose) {
      btnModalClose.addEventListener('click', () => this.closeImageModal());
    }
    const modalImageOverlay = document.getElementById('modal-image-preview');
    if (modalImageOverlay) {
      modalImageOverlay.addEventListener('click', (e) => {
        if (e.target === modalImageOverlay) this.closeImageModal();
      });
    }

    // Command & State Update modal bindings
    const btnCmdClose = document.getElementById('btn-modal-close-cmd');
    if (btnCmdClose) {
      btnCmdClose.addEventListener('click', () => this.closeCommandModal());
    }
    const modalCmdOverlay = document.getElementById('modal-item-command');
    if (modalCmdOverlay) {
      modalCmdOverlay.addEventListener('click', (e) => {
        if (e.target === modalCmdOverlay) this.closeCommandModal();
      });
    }

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.closeImageModal();
        this.closeCommandModal();
      }
    });

    // Event delegation for direct controls in Card Grid and Table List
    const handleControlClick = async (e) => {
      const cmdDialogBtn = e.target.closest('[data-cmd-dialog]');
      if (cmdDialogBtn) {
        const itemName = cmdDialogBtn.dataset.cmdDialog;
        if (itemName) await this.openCommandModal(itemName);
        return;
      }

      const toggleBtn = e.target.closest('[data-action="toggle"]');
      if (toggleBtn) {
        const itemName = toggleBtn.dataset.item;
        if (itemName) await this.handleToggle(itemName, toggleBtn);
        return;
      }

      const cmdBtn = e.target.closest('[data-cmd]');
      if (cmdBtn) {
        const itemName = cmdBtn.dataset.item;
        const cmd = cmdBtn.dataset.cmd;
        if (itemName && cmd) await this.handleCommand(itemName, cmd, cmdBtn);
        return;
      }

      const chartBtn = e.target.closest('[data-chart-for]');
      if (chartBtn) {
        const itemName = chartBtn.dataset.chartFor;
        if (itemName && this.onOpenChart) this.onOpenChart(itemName);
        return;
      }

      const imgView = e.target.closest('[data-view-image]');
      if (imgView) {
        const itemName = imgView.dataset.viewImage;
        if (itemName) this.openImageModal(itemName);
        return;
      }
    };

    const handleSliderInput = (e) => {
      const slider = e.target.closest('[data-action="dimmer-slider"]');
      if (slider) {
        const itemName = slider.dataset.item;
        const val = slider.value;
        document.querySelectorAll(`[data-slider-val="${itemName}"]`).forEach(badge => {
          badge.textContent = `${val}%`;
          badge.classList.add('sliding');
        });
      }
    };

    const handleSliderChange = async (e) => {
      const slider = e.target.closest('[data-action="dimmer-slider"]');
      if (slider) {
        const itemName = slider.dataset.item;
        document.querySelectorAll(`[data-slider-val="${itemName}"]`).forEach(badge => {
          badge.classList.remove('sliding');
        });
        await this.handleSlider(itemName, slider.value);
      }
    };

    const gridEl = document.getElementById('items-grid');
    if (gridEl) {
      gridEl.addEventListener('click', handleControlClick);
      gridEl.addEventListener('input', handleSliderInput);
      gridEl.addEventListener('change', handleSliderChange);
    }

    const listWrapperEl = document.getElementById('items-list-wrapper');
    if (listWrapperEl) {
      listWrapperEl.addEventListener('click', handleControlClick);
      listWrapperEl.addEventListener('input', handleSliderInput);
      listWrapperEl.addEventListener('change', handleSliderChange);
    }
  }

  indicateCommandSent(itemName) {
    const card = document.getElementById(`card-${itemName}`);
    if (card) {
      if (typeof card.animate === 'function') {
        card.animate([
          { boxShadow: '0 0 18px 2px rgba(245, 158, 11, 0.45)', borderColor: 'var(--accent-amber)' },
          { boxShadow: 'var(--shadow-card)', borderColor: 'var(--border-color)' }
        ], { duration: 1200, easing: 'ease-out' });
      }
      card.classList.add('cmd-sent');
      setTimeout(() => card.classList.remove('cmd-sent'), 1200);
    }
    const row = document.getElementById(`row-${itemName}`);
    if (row) {
      if (typeof row.animate === 'function') {
        const cells = row.cells;
        for (let i = 0; i < cells.length; i++) {
          cells[i].animate([
            { backgroundColor: 'rgba(55, 40, 20, 0.95)', boxShadow: 'inset 0 0 0 1px rgba(245, 158, 11, 0.45)' },
            { backgroundColor: 'rgba(14, 20, 32, 0.85)', boxShadow: 'inset 0 0 0 1px rgba(245, 158, 11, 0)' }
          ], { duration: 1200, easing: 'ease-out' });
        }
      }
      row.classList.add('cmd-sent');
      setTimeout(() => row.classList.remove('cmd-sent'), 1200);
    }
  }

  async handleToggle(itemName, targetBtn) {
    const item = this.store.items.get(itemName);
    if (!item) return;

    const isOn = isItemOn(item);
    const isDimmer = isItemDimmer(item);
    const isColor = isItemColor(item);

    let nextCmd = 'ON';
    if (isDimmer || isColor) {
      nextCmd = isOn ? 'OFF' : '100';
    } else {
      nextCmd = isOn ? 'OFF' : 'ON';
    }

    const origText = targetBtn ? targetBtn.textContent : '';
    if (targetBtn) {
      targetBtn.disabled = true;
      targetBtn.classList.add('cmd-sending');
    }

    try {
      await OpenHabApi.sendCommand(item.name, nextCmd);
      this.indicateCommandSent(item.name);
      if (targetBtn) {
        targetBtn.classList.remove('cmd-sending');
        targetBtn.classList.add('cmd-sent');
        targetBtn.textContent = 'Sent ✓';
        setTimeout(() => {
          targetBtn.classList.remove('cmd-sent');
          const currentItem = this.store.items.get(itemName) || item;
          const currentIsOn = isItemOn(currentItem);
          targetBtn.classList.toggle('active', currentIsOn);
          targetBtn.textContent = currentIsOn ? (isDimmer || isColor ? 'OFF' : 'Turn OFF') : (isDimmer || isColor ? 'ON' : 'Turn ON');
        }, 1200);
      }
    } catch (err) {
      console.error(`Failed to send command to ${item.name}:`, err);
      if (targetBtn) {
        targetBtn.classList.remove('cmd-sending');
        targetBtn.textContent = origText;
      }
      if (err.message && (err.message.includes('401') || err.message.includes('403'))) {
        const proceed = confirm(`openHAB authentication required (${err.message}).\n\nWould you like to configure your API Token now?`);
        if (proceed && typeof window !== 'undefined' && window.openAuthTokenModal) {
          window.openAuthTokenModal();
        }
      } else {
        alert(`Failed to send command to ${item.name}: ${err.message}`);
      }
    } finally {
      if (targetBtn) {
        targetBtn.disabled = false;
      }
    }
  }

  async handleSlider(itemName, value) {
    const item = this.store.items.get(itemName);
    if (!item) return;

    const strVal = String(value);

    try {
      await OpenHabApi.sendCommand(item.name, strVal);
      this.indicateCommandSent(item.name);
    } catch (err) {
      console.error(`Failed to send dimmer command to ${item.name}:`, err);
      if (err.message && (err.message.includes('401') || err.message.includes('403'))) {
        const proceed = confirm(`openHAB authentication required (${err.message}).\n\nWould you like to configure your API Token now?`);
        if (proceed && typeof window !== 'undefined' && window.openAuthTokenModal) {
          window.openAuthTokenModal();
        }
      } else {
        alert(`Failed to send dimmer command: ${err.message}`);
      }
    }
  }

  async handleCommand(itemName, cmd, targetBtn) {
    const item = this.store.items.get(itemName);
    if (!item) return;

    const origText = targetBtn ? targetBtn.textContent : '';
    if (targetBtn) {
      targetBtn.disabled = true;
      targetBtn.classList.add('cmd-sending');
    }

    try {
      await OpenHabApi.sendCommand(item.name, cmd);
      this.indicateCommandSent(item.name);
      if (targetBtn) {
        targetBtn.classList.remove('cmd-sending');
        targetBtn.classList.add('cmd-sent');
        setTimeout(() => {
          targetBtn.classList.remove('cmd-sent');
          targetBtn.textContent = origText;
        }, 1200);
      }
    } catch (err) {
      console.error(`Failed to send command ${cmd} to ${item.name}:`, err);
      if (targetBtn) {
        targetBtn.classList.remove('cmd-sending');
        targetBtn.textContent = origText;
      }
      if (err.message && (err.message.includes('401') || err.message.includes('403'))) {
        const proceed = confirm(`openHAB authentication required (${err.message}).\n\nWould you like to configure your API Token now?`);
        if (proceed && typeof window !== 'undefined' && window.openAuthTokenModal) {
          window.openAuthTokenModal();
        }
      } else {
        alert(`Failed to send command: ${err.message}`);
      }
    } finally {
      if (targetBtn) {
        targetBtn.disabled = false;
      }
    }
  }

  openImageModal(itemName) {
    const item = this.store.items.get(itemName);
    if (!item) return;
    const imgUri = getImageDataUri(item.state);
    if (!imgUri) return;

    const modal = document.getElementById('modal-image-preview');
    const title = document.getElementById('modal-image-title');
    const img = document.getElementById('modal-image-img');

    if (title) title.textContent = cleanItemLabel(item.label) || item.name;
    if (img) img.src = imgUri;
    if (modal) {
      modal.style.display = 'flex';
      trapModalFocus(modal);
    }
  }

  closeImageModal() {
    const modal = document.getElementById('modal-image-preview');
    if (modal) {
      modal.style.display = 'none';
      releaseModalFocus(modal);
    }
  }

  openCommandModal(itemName) {
    const item = this.store.items.get(itemName);
    if (!item) return;

    if (this.activeCommandEditor) {
      this.activeCommandEditor.dispose();
      this.activeCommandEditor = null;
    }

    this.activeModalItemName = itemName;

    const modal = document.getElementById('modal-item-command');
    const subTitle = document.getElementById('modal-cmd-subtitle');
    const editorContainer = document.getElementById('modal-cmd-editor-container');

    if (subTitle) subTitle.textContent = item.name;

    if (editorContainer) {
      this.activeCommandEditor = renderCommandEditor(editorContainer, item, {
        mode: 'command',
        stateFormat: this.stateFormat,
        prefillCurrentState: false,
        showCancel: true,
        stateElId: 'modal-cmd-item-state',
        autoFocus: true,
        fetchMetadata: true,
        onCancel: () => this.closeCommandModal(),
        onSuccess: ({ itemName: sentName }) => {
          this.indicateCommandSent(sentName);
          setTimeout(() => {
            if (this.activeModalItemName === sentName) {
              this.closeCommandModal();
            }
          }, 1200);
        }
      });
    }

    if (modal) {
      modal.style.display = 'flex';
      trapModalFocus(modal);
    }
  }

  closeCommandModal() {
    if (this.activeCommandEditor) {
      this.activeCommandEditor.dispose();
      this.activeCommandEditor = null;
    }
    const modal = document.getElementById('modal-item-command');
    if (modal) {
      modal.style.display = 'none';
      releaseModalFocus(modal);
    }
    this.activeModalItemName = null;
  }

  toggleStateFormat() {
    this.stateFormat = this.stateFormat === 'formatted' ? 'raw' : 'formatted';
    localStorage.setItem('openhab_state_format', this.stateFormat);
    this.updateFormatButton();
    this.render();
  }

  updateFormatButton() {
    const btn = document.getElementById('btn-toggle-state-format');
    if (!btn) return;

    const isFormatted = this.stateFormat === 'formatted';
    btn.classList.toggle('mode-formatted', isFormatted);
    btn.classList.toggle('mode-raw', !isFormatted);
    btn.setAttribute('aria-pressed', isFormatted ? 'true' : 'false');
    btn.title = isFormatted
      ? 'State display: Formatted (click to show Raw values)'
      : 'State display: Raw (click to show Formatted values)';
    btn.innerHTML = isFormatted ? Icons.sparkles() : Icons.code();
  }

  setViewMode(mode) {
    this.viewMode = mode === 'explorer' ? 'explorer' : 'list';
    try { localStorage.setItem('openhab_items_view_mode', this.viewMode); } catch (e) {}
    this.updateViewMode();
    this.render();
  }

  updateViewMode() {
    const isExplorer = this.viewMode === 'explorer';
    const listWrapperEl = document.getElementById('items-list-wrapper');
    const explorerWrapperEl = document.getElementById('items-explorer-wrapper');
    const btnTable = document.getElementById('btn-items-table-mode');
    const btnExplorer = document.getElementById('btn-items-explorer-mode');

    if (listWrapperEl) listWrapperEl.style.display = isExplorer ? 'none' : 'block';
    if (explorerWrapperEl) explorerWrapperEl.style.display = isExplorer ? 'flex' : 'none';
    if (btnTable) {
      btnTable.classList.toggle('active', !isExplorer);
      btnTable.setAttribute('aria-pressed', !isExplorer ? 'true' : 'false');
    }
    if (btnExplorer) {
      btnExplorer.classList.toggle('active', isExplorer);
      btnExplorer.setAttribute('aria-pressed', isExplorer ? 'true' : 'false');
    }
  }

  getFilteredItems() {
    const list = Array.from(this.store.items.values()).filter(it => {
      if (this.typeFilter !== 'ALL') {
        if (this.typeFilter === 'Group') {
          if (it.type !== 'Group') return false;
        } else if (this.typeFilter === 'Color') {
          if (!isItemColor(it)) return false;
        } else if (this.typeFilter === 'Image') {
          if (!isImageItem(it)) return false;
        } else if (!it.type.startsWith(this.typeFilter)) {
          return false;
        }
      }
      if (this.searchQuery) {
        const nameMatch = it.name.toLowerCase().includes(this.searchQuery);
        const labelMatch = (it.label || '').toLowerCase().includes(this.searchQuery);
        const typeMatch = it.type.toLowerCase().includes(this.searchQuery);
        return nameMatch || labelMatch || typeMatch;
      }
      return true;
    });

    list.sort((a, b) => {
      let result = 0;
      if (this.sortColumn === 'activity') {
        const countA = a.updateCount || 0;
        const countB = b.updateCount || 0;
        result = countA - countB;
      } else if (this.sortColumn === 'lastUpdated') {
        const timeA = a.lastUpdated || 0;
        const timeB = b.lastUpdated || 0;
        result = timeA - timeB;
      } else if (this.sortColumn === 'type') {
        const typeA = a.type || '';
        const typeB = b.type || '';
        result = typeA.localeCompare(typeB, undefined, { sensitivity: 'base' });
      } else if (this.sortColumn === 'state') {
        const numA = parseFloat(a.state);
        const numB = parseFloat(b.state);
        if (!isNaN(numA) && !isNaN(numB)) {
          result = numA - numB;
        } else {
          const stateA = String(a.state || '');
          const stateB = String(b.state || '');
          result = stateA.localeCompare(stateB, undefined, { numeric: true, sensitivity: 'base' });
        }
      } else {
        // default 'name' - pure item.name alphabetical order
        result = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      }

      if (result !== 0) {
        return this.sortDirection === 'desc' ? -result : result;
      }
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });

    return list;
  }

  render() {
    this.updateCounter();
    if (this.viewMode === 'explorer') {
      this.explorer.render(this.getFilteredItems());
    } else {
      this.renderList();
    }
  }

  updateCounter() {
    const counterEl = document.getElementById('items-counter');
    if (!counterEl) return;
    const totalCount = this.store.items.size;
    const filteredCount = this.getFilteredItems().length;
    const isFiltered = (this.typeFilter !== 'ALL') || (this.searchQuery && this.searchQuery.length > 0);

    if (isFiltered) {
      counterEl.textContent = `Showing ${filteredCount} of ${totalCount} items`;
    } else {
      counterEl.textContent = `${totalCount} items`;
    }
  }

  renderControlsHTML(item) {
    const isSwitch = isItemSwitch(item);
    const isDimmer = isItemDimmer(item);
    const isColor = isItemColor(item);
    const isRollershutter = isItemRollershutter(item);
    const isOn = isItemOn(item);
    const brightness = getItemBrightness(item);

    if (isSwitch) {
      return `
        <button class="btn-toggle ${isOn ? 'active' : ''}" data-action="toggle" data-item="${escapeHtml(item.name)}">
          ${isOn ? 'Turn OFF' : 'Turn ON'}
        </button>
      `;
    }

    if (isDimmer || isColor) {
      return `
        <div class="slider-container">
          <input type="range" class="range-slider" min="0" max="100" value="${brightness}" data-action="dimmer-slider" data-item="${escapeHtml(item.name)}">
          <span class="slider-value" data-slider-val="${escapeHtml(item.name)}">${brightness}%</span>
          <button class="btn-toggle ${isOn ? 'active' : ''}" data-action="toggle" data-item="${escapeHtml(item.name)}">
            ${isOn ? 'OFF' : 'ON'}
          </button>
        </div>
      `;
    }

    if (isRollershutter) {
      return `
        <button class="btn-toggle" data-cmd="UP" data-item="${escapeHtml(item.name)}">▲</button>
        <button class="btn-toggle" data-cmd="STOP" data-item="${escapeHtml(item.name)}">■</button>
        <button class="btn-toggle" data-cmd="DOWN" data-item="${escapeHtml(item.name)}">▼</button>
      `;
    }

    return '';
  }

  renderList() {
    const tbody = document.getElementById('items-table-body');
    if (!tbody) return;

    const filtered = this.getFilteredItems();

    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" style="text-align: center; padding: 3rem 1rem; color: var(--text-dim);">
            No items found matching criteria
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = filtered.map(it => this.createRowHTML(it)).join('');
  }

  createRowHTML(item) {
    const isFormatted = this.stateFormat === 'formatted';
    const isImage = isImageItem(item);
    const imageUri = (isImage && isFormatted) ? getImageDataUri(item.state) : null;
    const isColor = isItemColor(item);
    const colorHex = isColor ? hsbToRgbHex(item.state) : null;
    const displayState = formatItemState(item, isFormatted);
    const rawState = item.state !== undefined && item.state !== null ? String(item.state) : 'NULL';
    let stateClass = 'state-null';
    if (rawState === 'ON') stateClass = 'state-on';
    else if (rawState === 'OFF') stateClass = 'state-off';
    else if (rawState !== 'NULL' && rawState !== 'UNDEF') stateClass = '';

    if (!isFormatted && rawState.length > 50) {
      stateClass += ' raw-long';
    }

    const displayName = cleanItemLabel(item.label) || item.name;
    const itemLabelAttr = item.label ? escapeHtml(item.label) : '';
    const baseType = item.type ? item.type.split(':')[0] : 'String';

    return `
      <tr class="table-item-row" id="row-${item.name}" data-item="${item.name}">
        <td style="width: 330px;">
          <div class="table-item-name" title="${item.name}">${escapeHtml(item.name)}</div>
          <div class="table-item-label" title="${itemLabelAttr}">${escapeHtml(displayName)}</div>
        </td>
        <td style="width: 140px;">
          <span class="item-type-badge type-${escapeHtml(baseType.toLowerCase())}" title="${escapeHtml(item.type)}">${escapeHtml(item.type)}</span>
        </td>
        <td style="width: 240px;">
          <div class="table-item-state-wrap">
            ${imageUri ? `
              <div class="item-table-image-wrapper" id="row-state-${item.name}" data-view-image="${item.name}" title="Click to view full image">
                <img src="${imageUri}" alt="${escapeHtml(item.name)}" class="item-table-image-thumb" loading="lazy" />
                <span style="font-size: 0.75rem; color: var(--text-dim);">Image</span>
              </div>
            ` : `
              <span class="item-state-value ${stateClass}" id="row-state-${item.name}" title="${escapeHtml(displayState)}">${isColor && colorHex ? `<span class="item-color-dot" id="row-color-dot-${item.name}" style="background: ${colorHex}; box-shadow: 0 0 6px ${colorHex}88;" title="Color: ${colorHex}"></span>` : ''}${escapeHtml(displayState)}</span>
            `}
          </div>
        </td>
        <td style="width: 85px; text-align: center;">
          <span class="item-update-count ${(item.updateCount || 0) > 0 ? 'has-updates' : ''}" id="row-updates-${item.name}" title="${item.updateCount || 0} update(s) received this session">${item.updateCount || 0}</span>
        </td>
        <td style="width: 180px;">
          <span class="item-last-update-time ${item.lastUpdated ? 'has-timestamp' : ''}" id="row-time-${item.name}" title="${item.lastUpdated ? new Date(item.lastUpdated).toLocaleString() : 'No updates received this session'}">${formatTimestamp(item.lastUpdated)}</span>
        </td>
        <td style="width: 75px; text-align: right;">
          <div style="display: inline-flex; align-items: center; justify-content: flex-end; gap: 0.35rem;">
            <button class="btn-cmd-link" data-cmd-dialog="${item.name}" title="Send command or post update" aria-label="Actions for ${escapeHtml(item.name)}">
              ⚡
            </button>
            <button class="btn-chart-link" data-chart-for="${item.name}" title="View persistence chart" aria-label="View persistence chart">
              <svg style="width: 14px; height: 14px; fill: currentColor;" viewBox="0 0 24 24"><path d="M5 9.2h3V19H5zM10.6 5h2.8v14h-2.8zm5.6 8H19v6h-2.8z"/></svg>
            </button>
          </div>
        </td>
      </tr>
    `;
  }

  updateItemDOM(item) {
    const isImage = isImageItem(item);
    const isFormatted = this.stateFormat === 'formatted';

    if (isImage) {
      const imageUri = isFormatted ? getImageDataUri(item.state) : null;
      const rowImg = document.querySelector(`#row-${item.name} .item-table-image-thumb`);
      if (rowImg && imageUri) rowImg.src = imageUri;

      if (!rowImg && imageUri) {
        this.render();
        return;
      }
    }

    const displayState = formatItemState(item, isFormatted);
    const rawState = item.state !== undefined && item.state !== null ? String(item.state) : 'NULL';
    const isOn = isItemOn(item);
    const isDimmer = isItemDimmer(item);
    const isColor = isItemColor(item);
    const brightness = getItemBrightness(item);

    // Update Table Row DOM
    const row = document.getElementById(`row-${item.name}`);
    if (row) {
      if (this.sortColumn === 'activity') {
        this.bubbleRowInPlace(row, item);
      }

      if (typeof row.animate === 'function') {
        const styles = getComputedStyle(document.documentElement);
        const flashBg = styles.getPropertyValue('--row-flash-bg').trim() || 'rgba(230, 74, 25, 0.22)';
        const flashBorder = styles.getPropertyValue('--row-flash-border').trim() || 'rgba(230, 74, 25, 0.45)';
        const baseBg = styles.getPropertyValue('--row-bg').trim() || 'transparent';
        const cells = row.cells;
        for (let i = 0; i < cells.length; i++) {
          cells[i].animate([
            { backgroundColor: flashBg, boxShadow: `inset 0 0 0 1px ${flashBorder}` },
            { backgroundColor: baseBg, boxShadow: 'inset 0 0 0 1px transparent' }
          ], {
            duration: 1200,
            easing: 'ease-out'
          });
        }
      } else {
        row.classList.remove('state-updated');
        row.classList.add('state-updated');
      }

      const stateEl = document.getElementById(`row-state-${item.name}`);
      if (stateEl) {
        stateEl.title = displayState;
        if (isColor) {
          const hex = hsbToRgbHex(item.state);
          stateEl.innerHTML = `<span class="item-color-dot" id="row-color-dot-${item.name}" style="background: ${hex}; box-shadow: 0 0 6px ${hex}88;" title="Color: ${hex}"></span>${escapeHtml(displayState)}`;
        } else {
          stateEl.textContent = displayState;
        }
        stateEl.className = 'item-state-value';
        if (rawState === 'ON') stateEl.classList.add('state-on');
        else if (rawState === 'OFF') stateEl.classList.add('state-off');
        else if (rawState === 'NULL' || rawState === 'UNDEF') stateEl.classList.add('state-null');
        if (!isFormatted && rawState.length > 50) stateEl.classList.add('raw-long');
      }

      const rowTime = document.getElementById(`row-time-${item.name}`);
      if (rowTime) {
        if (item.lastUpdated) {
          rowTime.textContent = formatTimestamp(item.lastUpdated);
          rowTime.title = new Date(item.lastUpdated).toLocaleString();
          rowTime.classList.add('has-timestamp');
        } else {
          rowTime.textContent = '—';
          rowTime.title = 'No updates received this session';
          rowTime.classList.remove('has-timestamp');
        }
      }
    }

    // Update update-counter in Table view
    const updateCount = item.updateCount || 0;
    const rowUpdates = document.getElementById(`row-updates-${item.name}`);
    if (rowUpdates) {
      rowUpdates.textContent = String(updateCount);
      rowUpdates.title = `${updateCount} update(s) received this session`;
      rowUpdates.classList.toggle('has-updates', updateCount > 0);
      if (typeof rowUpdates.animate === 'function') {
        rowUpdates.animate([
          { transform: 'scale(1.4)' },
          { transform: 'scale(1)' }
        ], {
          duration: 400,
          easing: 'ease-out'
        });
      } else {
        rowUpdates.classList.remove('pulse');
        rowUpdates.classList.add('pulse');
      }
    }

    // 4. Update Modal State display if modal is currently open for this item
    if (this.activeModalItemName === item.name) {
      const modalStateEl = document.getElementById('modal-cmd-item-state');
      if (modalStateEl) {
        modalStateEl.textContent = displayState;
      }
    }

    // 5. Update Explorer view if active
    if (this.viewMode === 'explorer' && this.explorer) {
      this.explorer.onItemUpdated(item);
    }

    // 5. If sorted by activity or recency, ensure row position is updated
    if (this.sortColumn === 'activity') {
      this.scheduleActivityReorder(item);
    } else if (this.sortColumn === 'lastUpdated' && this.sortDirection === 'desc' && row) {
      const parent = row.parentElement;
      if (parent && parent.firstElementChild !== row) {
        parent.insertBefore(row, parent.firstElementChild);
      }
    }
  }

  scheduleActivityReorder(item) {
    if (this.sortColumn !== 'activity') return;
    if (item) {
      const row = document.getElementById(`row-${item.name}`);
      if (row) this.bubbleRowInPlace(row, item);
    }
  }

  bubbleRowInPlace(row, item) {
    if (!row || !row.parentElement || !item) return;

    const count = item.updateCount || 0;
    const name = item.name;
    const isDesc = this.sortDirection === 'desc';
    const parent = row.parentElement;

    if (isDesc) {
      let prev = row.previousElementSibling;
      let target = null;
      while (prev) {
        const prevName = prev.dataset ? prev.dataset.item : null;
        if (!prevName) break;
        const prevItem = this.store.items.get(prevName);
        if (!prevItem) break;
        const prevCount = prevItem.updateCount || 0;

        const shouldBeAbove = (count > prevCount) ||
          (count === prevCount && name.localeCompare(prevName, undefined, { sensitivity: 'base' }) < 0);

        if (shouldBeAbove) {
          target = prev;
          prev = prev.previousElementSibling;
        } else {
          break;
        }
      }

      if (target) {
        parent.insertBefore(row, target);
      }
    } else {
      let next = row.nextElementSibling;
      let target = null;
      while (next) {
        const nextName = next.dataset ? next.dataset.item : null;
        if (!nextName) break;
        const nextItem = this.store.items.get(nextName);
        if (!nextItem) break;
        const nextCount = nextItem.updateCount || 0;

        const shouldBeBelow = (count > nextCount) ||
          (count === nextCount && name.localeCompare(nextName, undefined, { sensitivity: 'base' }) > 0);

        if (shouldBeBelow) {
          next = next.nextElementSibling;
          target = next;
        } else {
          break;
        }
      }

      if (target !== null) {
        parent.insertBefore(row, target);
      }
    }
  }
}

export default ItemsView;
