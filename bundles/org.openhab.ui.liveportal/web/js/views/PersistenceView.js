/**
 * Persistence Explorer View & Time-Series Analytics
 */
import { OpenHabApi } from '../core/api.js';
import { Auth } from '../core/auth.js';
import { escapeHtml } from '../core/utils.js';

const COLOR_PALETTE = [
  '#06b6d4', // cyan
  '#10b981', // emerald
  '#f59e0b', // amber
  '#ef4444', // rose
  '#a855f7', // purple
  '#38bdf8', // sky
  '#ec4899', // pink
  '#6366f1', // indigo
  '#14b8a6', // teal
  '#f97316'  // orange
];

export class PersistenceView {
  constructor(store) {
    this.store = store;
    this.selectedItem = null;
    this.selectedService = '';
    this.selectedTimeRange = '24h';
    const now = new Date();
    const duration24h = 24 * 3600 * 1000;
    this.timeWindow = {
      startTime: new Date(now.getTime() - duration24h),
      endTime: now,
      isLive: true,
      rangeCode: '24h',
      durationMs: duration24h
    };
    this.displayMode = 'chart'; // 'chart' | 'table'
    this.chartInstance = null;
    this.currentData = null;
    this.currentDatasets = [];
  }

  mount() {
    this.bindEvents();
    this.populateCombobox();
    this.populateServices();
    this.updatePersistedSeriesBadge();
    this.updateTimeControlsUI();

    this.store.on('itemsLoaded', () => {
      this.populateCombobox();
      this.updatePersistedSeriesBadge();
    });

    this.store.on('persistenceLoaded', () => {
      this.populateServices();
      this.populateCombobox();
      this.updatePersistedSeriesBadge();
    });

    this.store.on('itemUpdated', (item) => {
      if (this.selectedItem === item.name) {
        const isGroup = item.type === 'Group';
        if (!isGroup) {
          const currentStatEl = document.getElementById('stat-current');
          if (currentStatEl) currentStatEl.textContent = item.state;
        }
      }
    });
  }

  updatePersistedSeriesBadge() {
    const badge = document.getElementById('persisted-series-badge');
    if (!badge) return;
    const count = this.store.persistenceItems.size;
    if (count === 0 && this.store.persistenceAuthRequired) {
      badge.textContent = 'Sign in for Series List';
      badge.title = 'openHAB requires Admin sign-in to list /rest/persistence/items (click to sign in)';
      badge.style.cursor = 'pointer';
      badge.onclick = () => Auth.signIn();
    } else {
      badge.textContent = `${count} Persisted Series`;
      badge.title = 'Items with recorded persistence history';
      badge.style.cursor = '';
      badge.onclick = null;
    }
  }

  bindEvents() {
    // Searchable Combobox
    const input = document.getElementById('chart-item-search');
    const dropdown = document.getElementById('chart-item-dropdown');
    const clearBtn = document.getElementById('btn-clear-item-search');
    const fallbackSelect = document.getElementById('chart-item-select');

    if (input && dropdown) {
      input.addEventListener('focus', () => {
        this.populateCombobox(input.value.trim());
        dropdown.classList.add('open');
      });

      input.addEventListener('input', (e) => {
        this.populateCombobox(e.target.value.trim());
        dropdown.classList.add('open');
      });

      if (clearBtn) {
        clearBtn.addEventListener('click', () => {
          input.value = '';
          this.populateCombobox('');
          this.selectedItem = null;
          this.currentData = null;
          this.currentDatasets = [];
          if (fallbackSelect) fallbackSelect.value = '';

          const statName = document.getElementById('stat-item-name');
          if (statName) {
            statName.textContent = '--';
            statName.title = '';
          }
          const statCurrent = document.getElementById('stat-current');
          const statMin = document.getElementById('stat-min');
          const statMax = document.getElementById('stat-max');
          const statAvg = document.getElementById('stat-avg');
          const statPoints = document.getElementById('stat-points');
          if (statCurrent) statCurrent.textContent = '--';
          if (statMin) statMin.textContent = '--';
          if (statMax) statMax.textContent = '--';
          if (statAvg) statAvg.textContent = '--';
          if (statPoints) statPoints.textContent = '0';

          const lblItem = document.getElementById('label-stat-item');
          const lblCurrent = document.getElementById('label-stat-current');
          const lblMin = document.getElementById('label-stat-min');
          const lblMax = document.getElementById('label-stat-max');
          const lblAvg = document.getElementById('label-stat-avg');
          const lblPoints = document.getElementById('label-stat-points');
          if (lblItem) lblItem.textContent = 'Selected Item';
          if (lblCurrent) lblCurrent.textContent = 'Current State';
          if (lblMin) lblMin.textContent = 'Minimum';
          if (lblMax) lblMax.textContent = 'Maximum';
          if (lblAvg) lblAvg.textContent = 'Average';
          if (lblPoints) lblPoints.textContent = 'Data Points';

          this.updateServiceDropdown();
          this.loadAndRenderChart();
          if (this.displayMode === 'table') {
            this.renderDataTable();
          }
          dropdown.classList.add('open');
          input.focus();
        });
      }

      document.addEventListener('click', (e) => {
        if (!e.target.closest('.searchable-item-combobox')) {
          dropdown.classList.remove('open');
        }
      });
    }

    if (fallbackSelect) {
      fallbackSelect.addEventListener('change', (e) => {
        this.selectItem(e.target.value);
      });
    }

    // Service select
    const serviceSelect = document.getElementById('persistence-service-select');
    if (serviceSelect) {
      serviceSelect.addEventListener('change', (e) => {
        this.selectedService = e.target.value;
        this.loadAndRenderChart();
      });
    }

    // Time range buttons (Presets & Custom)
    document.querySelectorAll('.time-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const range = e.currentTarget.dataset.range;
        if (range === 'custom') {
          this.toggleCustomTimePopover();
        } else {
          this.closeCustomTimePopover();
          this.setPresetTimeRange(range);
        }
      });
    });

    // Time stepper navigation
    const btnPrev = document.getElementById('btn-time-prev');
    const btnNext = document.getElementById('btn-time-next');
    const btnNow = document.getElementById('btn-time-now');
    const btnDisplay = document.getElementById('btn-time-window-display');

    if (btnPrev) btnPrev.addEventListener('click', () => this.stepTimeWindow(-1));
    if (btnNext) btnNext.addEventListener('click', () => this.stepTimeWindow(1));
    if (btnNow) btnNow.addEventListener('click', () => this.resetTimeToLive());
    if (btnDisplay) btnDisplay.addEventListener('click', () => this.toggleCustomTimePopover());

    // Custom time popover actions
    const btnClosePopover = document.getElementById('btn-close-time-popover');
    const btnCancelCustom = document.getElementById('btn-cancel-custom-time');
    const btnApplyCustom = document.getElementById('btn-apply-custom-time');

    if (btnClosePopover) btnClosePopover.addEventListener('click', () => this.closeCustomTimePopover());
    if (btnCancelCustom) btnCancelCustom.addEventListener('click', () => this.closeCustomTimePopover());
    if (btnApplyCustom) {
      btnApplyCustom.addEventListener('click', () => {
        const startInput = document.getElementById('custom-time-start');
        const endInput = document.getElementById('custom-time-end');
        this.applyCustomRange(startInput?.value, endInput?.value);
      });
    }

    // Shortcut preset pills
    document.querySelectorAll('.btn-shortcut').forEach(btn => {
      btn.addEventListener('click', (e) => {
        this.applyPresetShortcut(e.currentTarget.dataset.shortcut);
      });
    });

    // Dismiss popover when clicking outside
    document.addEventListener('click', (e) => {
      const popover = document.getElementById('custom-time-popover');
      const btnCustom = document.getElementById('btn-custom-range');
      const displayBtn = document.getElementById('btn-time-window-display');
      if (popover && popover.style.display !== 'none') {
        if (!popover.contains(e.target) &&
            (!btnCustom || !btnCustom.contains(e.target)) &&
            (!displayBtn || !displayBtn.contains(e.target))) {
          this.closeCustomTimePopover();
        }
      }
    });

    // Dismiss popover on Escape key
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.closeCustomTimePopover();
      }
    });

    // Display Format Toggles (Graph vs Table)
    const btnChart = document.getElementById('btn-chart-mode');
    const btnTable = document.getElementById('btn-table-mode');
    if (btnChart) {
      btnChart.addEventListener('click', () => this.setDisplayMode('chart'));
    }
    if (btnTable) {
      btnTable.addEventListener('click', () => this.setDisplayMode('table'));
    }

    // Export Dropdown
    const exportDropdownToggle = document.getElementById('btn-export-dropdown-toggle');
    const exportDropdownMenu = document.getElementById('export-dropdown-menu');

    if (exportDropdownToggle && exportDropdownMenu) {
      exportDropdownToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = exportDropdownMenu.style.display !== 'none';
        exportDropdownMenu.style.display = isOpen ? 'none' : 'flex';
        exportDropdownToggle.setAttribute('aria-expanded', String(!isOpen));
      });

      document.addEventListener('click', (e) => {
        if (!exportDropdownMenu.contains(e.target) && !exportDropdownToggle.contains(e.target)) {
          exportDropdownMenu.style.display = 'none';
          exportDropdownToggle.setAttribute('aria-expanded', 'false');
        }
      });
    }

    // Exports (CSV & JSON)
    const exportCsvBtn = document.getElementById('btn-export-csv');
    if (exportCsvBtn) {
      exportCsvBtn.addEventListener('click', () => {
        if (exportDropdownMenu) exportDropdownMenu.style.display = 'none';
        if (exportDropdownToggle) exportDropdownToggle.setAttribute('aria-expanded', 'false');
        if (!this.selectedItem || !this.currentData) return;
        window.PersistenceHelper?.exportCsv(this.selectedItem, this.currentData.data || []);
      });
    }

    const exportJsonBtn = document.getElementById('btn-export-json');
    if (exportJsonBtn) {
      exportJsonBtn.addEventListener('click', () => {
        if (exportDropdownMenu) exportDropdownMenu.style.display = 'none';
        if (exportDropdownToggle) exportDropdownToggle.setAttribute('aria-expanded', 'false');
        if (!this.selectedItem || !this.currentData) return;
        window.PersistenceHelper?.exportJson(this.selectedItem, this.currentData);
      });
    }
  }

  setDisplayMode(mode) {
    this.displayMode = mode;
    const btnChart = document.getElementById('btn-chart-mode');
    const btnTable = document.getElementById('btn-table-mode');
    const chartWrapper = document.getElementById('persistence-chart-wrapper');
    const tableWrapper = document.getElementById('persistence-table-wrapper');

    if (btnChart) {
      btnChart.classList.toggle('active', mode === 'chart');
      btnChart.setAttribute('aria-pressed', mode === 'chart' ? 'true' : 'false');
    }
    if (btnTable) {
      btnTable.classList.toggle('active', mode === 'table');
      btnTable.setAttribute('aria-pressed', mode === 'table' ? 'true' : 'false');
    }

    if (chartWrapper) chartWrapper.style.display = mode === 'chart' ? 'block' : 'none';
    if (tableWrapper) tableWrapper.style.display = mode === 'table' ? 'block' : 'none';

    if (mode === 'table') {
      this.renderDataTable();
    } else if (this.chartInstance) {
      this.chartInstance.resize();
    }
  }

  populateServices() {
    if (!this.selectedService && this.store.persistenceServices.length > 0) {
      const defaultService = this.store.persistenceServices.find(s => s.isDefault) || this.store.persistenceServices[0];
      if (defaultService) {
        this.selectedService = defaultService.id;
      }
    }
    this.updateServiceDropdown();
  }

  updateServiceDropdown(activePoints = null) {
    const serviceSelect = document.getElementById('persistence-service-select');
    if (!serviceSelect) return;

    if (!this.selectedService && this.store.persistenceServices.length > 0) {
      const defaultService = this.store.persistenceServices.find(s => s.isDefault) || this.store.persistenceServices[0];
      if (defaultService) {
        this.selectedService = defaultService.id;
      }
    }

    const currentVal = this.selectedService || '';
    const item = this.selectedItem ? this.store.items.get(this.selectedItem) : null;
    const isGroup = item && item.type === 'Group';
    const members = isGroup ? this.store.getGroupMembers(this.selectedItem) : [];

    let html = '';
    for (const s of this.store.persistenceServices) {
      const sId = s.id;
      const baseLabel = s.label || sId.toUpperCase();
      const isDef = s.isDefault ? ' (Default)' : '';
      let meta = '';

      if (isGroup && members.length > 0) {
        const serviceSet = this.store.serviceItemsMap?.get(sId);
        const storedMembersCount = serviceSet ? members.filter(m => serviceSet.has(m.name)).length : 0;
        if (sId === currentVal && activePoints !== null) {
          meta = ` [${storedMembersCount}/${members.length} members • ${activePoints} pts]`;
        } else {
          meta = ` [${storedMembersCount}/${members.length} members]`;
        }
      } else if (item) {
        const serviceSet = this.store.serviceItemsMap?.get(sId);
        const isPersisted = serviceSet ? serviceSet.has(item.name) : this.store.persistenceItems.has(item.name);
        if (sId === currentVal && activePoints !== null) {
          meta = ` [${activePoints} pts]`;
        } else if (isPersisted) {
          meta = ` [Stored]`;
        } else {
          meta = ` [No data]`;
        }
      }

      html += `<option value="${sId}">${baseLabel}${isDef}${meta}</option>`;
    }

    serviceSelect.innerHTML = html;
    serviceSelect.value = currentVal;
  }

  fetchAllServicesPoints(item) {
    const serviceSelect = document.getElementById('persistence-service-select');
    if (!serviceSelect || !item) return;
    const starttime = this.timeWindow?.startTime ? this.timeWindow.startTime.toISOString() : window.PersistenceHelper?.getStartTime(this.selectedTimeRange);
    const endtime = this.timeWindow?.endTime ? this.timeWindow.endTime.toISOString() : undefined;

    const isGroup = item.type === 'Group';
    const members = isGroup ? this.store.getGroupMembers(item.name) : [];

    for (const s of this.store.persistenceServices) {
      if (!s.id || s.id === this.selectedService) continue;

      const baseLabel = s.label || s.id.toUpperCase();
      const isDef = s.isDefault ? ' (Default)' : '';

      if (isGroup) {
        const serviceSet = this.store.serviceItemsMap?.get(s.id);
        const relevantMembers = serviceSet ? members.filter(m => serviceSet.has(m.name)) : members;
        const targetMembers = (relevantMembers.length > 0 ? relevantMembers : members).slice(0, 10);
        const storedMembersCount = serviceSet ? members.filter(m => serviceSet.has(m.name)).length : 0;

        if (targetMembers.length === 0) {
          const opt = serviceSelect.querySelector(`option[value="${s.id}"]`);
          if (opt && this.selectedItem === item.name) {
            opt.textContent = `${baseLabel}${isDef} [0/${members.length} members • 0 pts]`;
          }
          continue;
        }

        Promise.all(
          targetMembers.map(m =>
            OpenHabApi.getHistoricData(m.name, { serviceId: s.id, starttime, endtime, pagelength: 1000 })
              .then(res => (res && Array.isArray(res.data)) ? res.data.length : 0)
              .catch(() => 0)
          )
        ).then(counts => {
          if (this.selectedItem !== item.name) return;
          const totalOtherPts = counts.reduce((a, b) => a + b, 0);
          const opt = serviceSelect.querySelector(`option[value="${s.id}"]`);
          if (opt) {
            opt.textContent = `${baseLabel}${isDef} [${storedMembersCount}/${members.length} members • ${totalOtherPts} pts]`;
          }
        });
      } else {
        OpenHabApi.getHistoricData(item.name, { serviceId: s.id, starttime, endtime, pagelength: 1000 })
          .then(res => {
            if (this.selectedItem !== item.name) return;
            const opt = serviceSelect.querySelector(`option[value="${s.id}"]`);
            if (opt && res && Array.isArray(res.data)) {
              opt.textContent = `${baseLabel}${isDef} [${res.data.length} pts]`;
            }
          })
          .catch(() => {});
      }
    }
  }

  populateCombobox(filterQuery = '') {
    const dropdown = document.getElementById('chart-item-dropdown');
    const fallbackSelect = document.getElementById('chart-item-select');
    if (!dropdown) return;

    const query = (filterQuery || '').toLowerCase();
    const sorted = Array.from(this.store.items.values()).sort((a, b) => {
      const aPers = this.store.persistenceItems.has(a.name) ? 0 : 1;
      const bPers = this.store.persistenceItems.has(b.name) ? 0 : 1;
      if (aPers !== bPers) return aPers - bPers;
      return a.name.localeCompare(b.name);
    });

    const matching = sorted.filter(it => {
      if (!query) return true;
      return it.name.toLowerCase().includes(query) ||
             (it.label && it.label.toLowerCase().includes(query)) ||
             it.type.toLowerCase().includes(query);
    });

    if (matching.length === 0) {
      dropdown.innerHTML = `
        <div style="padding: 1rem; text-align: center; color: var(--text-dim); font-size: 0.85rem;">
          No matching items found
        </div>
      `;
      return;
    }

    dropdown.innerHTML = matching.slice(0, 100).map(it => {
      const isPersisted = this.store.persistenceItems.has(it.name);
      const isGroup = it.type === 'Group';
      const isSelected = this.selectedItem === it.name;
      return `
        <div class="dropdown-item-option ${isSelected ? 'selected' : ''}" data-item-name="${it.name}">
          <div style="overflow: hidden;">
            <div class="dropdown-item-name">${isPersisted ? '★ ' : (isGroup ? '📁 ' : '')}${it.name}</div>
            <div class="dropdown-item-label">${it.label || it.name}</div>
          </div>
          <div style="display: flex; gap: 0.25rem; align-items: center; flex-shrink: 0;">
            ${isGroup ? '<span class="item-type-badge" style="background: rgba(168, 85, 247, 0.15); color: var(--accent-purple);">Group</span>' : ''}
            ${isPersisted ? '<span class="item-type-badge" style="background: rgba(16, 185, 129, 0.15); color: var(--accent-emerald);">Persisted</span>' : ''}
            <span class="item-type-badge">${it.type}</span>
          </div>
        </div>
      `;
    }).join('');

    dropdown.querySelectorAll('.dropdown-item-option').forEach(el => {
      el.addEventListener('click', (e) => {
        const itemName = e.currentTarget.dataset.itemName;
        this.selectItem(itemName);
        dropdown.classList.remove('open');
      });
    });

    if (fallbackSelect && fallbackSelect.options.length <= 1) {
      fallbackSelect.innerHTML = '<option value="" disabled selected>Select an item to chart...</option>';
      for (const it of sorted) {
        const opt = document.createElement('option');
        opt.value = it.name;
        opt.textContent = `${this.store.persistenceItems.has(it.name) ? '★ ' : ''}${it.name}`;
        fallbackSelect.appendChild(opt);
      }
    }
  }

  selectItem(itemName) {
    if (!itemName) return;
    this.selectedItem = itemName;

    const it = this.store.items.get(itemName);
    const searchInput = document.getElementById('chart-item-search');
    if (searchInput) {
      searchInput.value = it ? `${it.name} (${it.label || it.type})` : itemName;
    }

    const fallbackSelect = document.getElementById('chart-item-select');
    if (fallbackSelect) fallbackSelect.value = itemName;

    const statName = document.getElementById('stat-item-name');
    if (statName) {
      statName.textContent = itemName;
      statName.title = itemName;
    }

    this.updateServiceDropdown();
    this.loadAndRenderChart();
  }

  async loadAndRenderChart() {
    const placeholder = document.getElementById('persistence-empty-placeholder');
    const canvas = document.getElementById('persistence-chart');
    const groupContainer = document.getElementById('group-members-container');

    if (!this.selectedItem) {
      if (placeholder) placeholder.style.display = 'flex';
      if (canvas) canvas.style.display = 'none';
      if (groupContainer) groupContainer.style.display = 'none';
      if (this.chartInstance) {
        this.chartInstance.destroy();
        this.chartInstance = null;
      }
      return;
    }

    if (placeholder) placeholder.style.display = 'none';
    if (canvas) canvas.style.display = 'block';

    const starttime = this.timeWindow?.startTime ? this.timeWindow.startTime.toISOString() : window.PersistenceHelper?.getStartTime(this.selectedTimeRange);
    const endtime = this.timeWindow?.endTime ? this.timeWindow.endTime.toISOString() : undefined;
    if (!canvas) return;

    const item = this.store.items.get(this.selectedItem) || { name: this.selectedItem, label: this.selectedItem, type: 'Item' };
    const isGroup = item.type === 'Group';

    try {
      if (isGroup) {
        // --- GROUP ITEM HANDLING (Multi-Series) ---
        const members = this.store.getGroupMembers(this.selectedItem);

        if (groupContainer) {
          if (members.length > 0) {
            groupContainer.style.display = 'flex';
            groupContainer.innerHTML = `
              <span style="font-size: 0.8rem; font-weight: 600; color: var(--accent-cyan); margin-right: 0.25rem;">
                Group Members (${members.length}):
              </span>
              ${members.slice(0, 15).map(m => `
                <span class="group-member-tag" data-member-name="${m.name}" title="Click to inspect this member individually">
                  ${m.name}
                </span>
              `).join('')}
              ${members.length > 15 ? `<span style="font-size: 0.75rem; color: var(--text-dim);">+${members.length - 15} more</span>` : ''}
            `;

            groupContainer.querySelectorAll('[data-member-name]').forEach(tag => {
              tag.addEventListener('click', (e) => {
                this.selectItem(e.currentTarget.dataset.memberName);
              });
            });
          } else {
            groupContainer.style.display = 'none';
          }
        }

        // Fetch member time-series in parallel (up to 10 members)
        const activeMembers = members.slice(0, 10);
        const memberResults = await Promise.all(
          activeMembers.map(async (m) => {
            try {
              const res = await OpenHabApi.getHistoricData(m.name, {
                serviceId: this.selectedService,
                starttime,
                endtime,
                pagelength: 1000
              });
              return { item: m, data: (res && res.data) ? res.data : [] };
            } catch (err) {
              return { item: m, data: [] };
            }
          })
        );

        // Filter members that actually have data points
        const membersWithData = memberResults.filter(r => r.data.length > 0);
        this.currentDatasets = membersWithData;
        this.currentData = {
          name: item.name,
          data: membersWithData.length > 0 ? membersWithData[0].data : []
        };

        const totalPoints = membersWithData.reduce((acc, r) => acc + r.data.length, 0);

        // Compute global min and max across all series for Group
        let globalMin = null;
        let globalMax = null;

        for (const r of membersWithData) {
          for (const pt of r.data) {
            const val = parseFloat(pt.state);
            if (!isNaN(val)) {
              if (globalMin === null || val < globalMin) globalMin = val;
              if (globalMax === null || val > globalMax) globalMax = val;
            }
          }
        }

        const formatNum = (num) => {
          if (num === null) return '--';
          return Number.isInteger(num) ? String(num) : num.toFixed(1);
        };

        // Update labels for Group context
        const lblItem = document.getElementById('label-stat-item');
        const lblCurrent = document.getElementById('label-stat-current');
        const lblMin = document.getElementById('label-stat-min');
        const lblMax = document.getElementById('label-stat-max');
        const lblAvg = document.getElementById('label-stat-avg');
        const lblPoints = document.getElementById('label-stat-points');

        if (lblItem) lblItem.textContent = 'Selected Group';
        if (lblCurrent) lblCurrent.textContent = 'Members';
        if (lblMin) lblMin.textContent = 'With Data';
        if (lblMax) lblMax.textContent = 'Overall Min';
        if (lblAvg) lblAvg.textContent = 'Overall Max';
        if (lblPoints) lblPoints.textContent = 'Total Points';

        // Update stats
        const statCurrent = document.getElementById('stat-current');
        const statMin = document.getElementById('stat-min');
        const statMax = document.getElementById('stat-max');
        const statAvg = document.getElementById('stat-avg');
        const statPoints = document.getElementById('stat-points');

        if (statCurrent) statCurrent.textContent = `${members.length} items`;
        if (statMin) statMin.textContent = `${membersWithData.length} series`;
        if (statMax) statMax.textContent = formatNum(globalMin);
        if (statAvg) statAvg.textContent = formatNum(globalMax);
        if (statPoints) statPoints.textContent = totalPoints;

        this.updateServiceDropdown(totalPoints);
        this.fetchAllServicesPoints(item);

        this.renderMultiSeriesChart(canvas, item, membersWithData);
        if (this.displayMode === 'table') {
          this.renderDataTable();
        }

      } else {
        // --- SINGLE ITEM HANDLING ---
        if (groupContainer) groupContainer.style.display = 'none';

        let data = await OpenHabApi.getHistoricData(this.selectedItem, {
          serviceId: this.selectedService,
          starttime,
          endtime,
          pagelength: 1000
        });

        let dataPoints = (data && data.data) ? data.data : [];

        // Multi-service automatic discovery fallback if primary service has 0 data points
        if (dataPoints.length === 0 && this.store.persistenceServices.length > 1) {
          for (const s of this.store.persistenceServices) {
            if (!s.id || s.id === this.selectedService) continue;
            try {
              const altData = await OpenHabApi.getHistoricData(this.selectedItem, {
                serviceId: s.id,
                starttime,
                endtime,
                pagelength: 1000
              });
              if (altData && altData.data && altData.data.length > 0) {
                data = altData;
                dataPoints = altData.data;
                this.selectedService = s.id;
                const serviceSelect = document.getElementById('persistence-service-select');
                if (serviceSelect) serviceSelect.value = s.id;
                break;
              }
            } catch (e) {
              // Ignore error
            }
          }
        }

        this.currentData = data;
        this.currentDatasets = [{ item, data: dataPoints }];
        const stats = window.PersistenceHelper?.computeStats(dataPoints) || { count: 0, min: null, max: null, avg: null, current: null };

        // Update labels for Single Item context
        const lblItem = document.getElementById('label-stat-item');
        const lblCurrent = document.getElementById('label-stat-current');
        const lblMin = document.getElementById('label-stat-min');
        const lblMax = document.getElementById('label-stat-max');
        const lblAvg = document.getElementById('label-stat-avg');
        const lblPoints = document.getElementById('label-stat-points');

        if (lblItem) lblItem.textContent = 'Selected Item';
        if (lblCurrent) lblCurrent.textContent = 'Current State';
        if (lblMin) lblMin.textContent = 'Minimum';
        if (lblMax) lblMax.textContent = 'Maximum';
        if (lblAvg) lblAvg.textContent = 'Average';
        if (lblPoints) lblPoints.textContent = 'Data Points';

        // Update stat pills
        const statCurrent = document.getElementById('stat-current');
        const statMin = document.getElementById('stat-min');
        const statMax = document.getElementById('stat-max');
        const statAvg = document.getElementById('stat-avg');
        const statPoints = document.getElementById('stat-points');

        if (statCurrent) statCurrent.textContent = item.state || (stats.current !== null ? stats.current : '--');
        if (statMin) statMin.textContent = stats.min !== null ? stats.min : '--';
        if (statMax) statMax.textContent = stats.max !== null ? stats.max : '--';
        if (statAvg) statAvg.textContent = stats.avg !== null ? stats.avg : '--';
        if (statPoints) statPoints.textContent = stats.count;

        this.updateServiceDropdown(stats.count);
        this.fetchAllServicesPoints(item);

        this.renderSingleSeriesChart(canvas, item, dataPoints);
        if (this.displayMode === 'table') {
          this.renderDataTable();
        }
      }

    } catch (err) {
      console.error('Error loading persistence chart:', err);
      const statCurrent = document.getElementById('stat-current');
      if (statCurrent) statCurrent.textContent = 'Error';
    }
  }

  updateTimeControlsUI() {
    // 1. Preset buttons active state
    document.querySelectorAll('.time-btn').forEach(btn => {
      const range = btn.dataset.range;
      if (range === this.timeWindow.rangeCode) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });

    // 2. Time Window Label
    const labelEl = document.getElementById('time-window-label');
    if (labelEl) {
      labelEl.textContent = window.PersistenceHelper?.formatTimeRangeLabel(
        this.timeWindow.startTime,
        this.timeWindow.endTime,
        this.timeWindow.isLive,
        this.timeWindow.rangeCode
      ) || 'Last 24 Hours';
    }

    // 3. Live dot indicator
    const liveDot = document.getElementById('time-live-indicator');
    if (liveDot) {
      if (this.timeWindow.isLive) {
        liveDot.classList.add('active');
        liveDot.title = 'Live window (updates to present)';
      } else {
        liveDot.classList.remove('active');
        liveDot.title = 'Historical window (paused)';
      }
    }

    // 4. Next (step forward) button disabled if already at live present
    const nextBtn = document.getElementById('btn-time-next');
    if (nextBtn) {
      nextBtn.disabled = this.timeWindow.isLive;
    }
  }

  toggleCustomTimePopover() {
    const popover = document.getElementById('custom-time-popover');
    if (!popover) return;
    if (popover.style.display === 'none' || !popover.style.display) {
      this.openCustomTimePopover();
    } else {
      this.closeCustomTimePopover();
    }
  }

  openCustomTimePopover() {
    const popover = document.getElementById('custom-time-popover');
    if (!popover) return;
    popover.style.display = 'flex';

    const startInput = document.getElementById('custom-time-start');
    const endInput = document.getElementById('custom-time-end');
    const errorEl = document.getElementById('custom-time-error');
    if (errorEl) errorEl.style.display = 'none';

    if (startInput) {
      startInput.value = window.PersistenceHelper?.toDatetimeLocalString(this.timeWindow.startTime) || '';
    }
    if (endInput) {
      endInput.value = window.PersistenceHelper?.toDatetimeLocalString(this.timeWindow.endTime) || '';
    }
  }

  closeCustomTimePopover() {
    const popover = document.getElementById('custom-time-popover');
    if (popover) {
      popover.style.display = 'none';
    }
  }

  setPresetTimeRange(rangeCode) {
    if (!rangeCode || rangeCode === 'custom') return;
    const duration = window.PersistenceHelper?.getDurationMs(rangeCode) || 24 * 3600 * 1000;
    const now = new Date();
    this.selectedTimeRange = rangeCode;
    this.timeWindow = {
      startTime: new Date(now.getTime() - duration),
      endTime: now,
      isLive: true,
      rangeCode,
      durationMs: duration
    };
    this.updateTimeControlsUI();
    this.updateServiceDropdown();
    this.loadAndRenderChart();
  }

  stepTimeWindow(direction) {
    const d = this.timeWindow.durationMs || (this.timeWindow.endTime.getTime() - this.timeWindow.startTime.getTime()) || 24 * 3600 * 1000;
    if (direction < 0) {
      // Step backward
      this.timeWindow.startTime = new Date(this.timeWindow.startTime.getTime() - d);
      this.timeWindow.endTime = new Date(this.timeWindow.endTime.getTime() - d);
      this.timeWindow.isLive = false;
      this.updateTimeControlsUI();
      this.updateServiceDropdown();
      this.loadAndRenderChart();
    } else if (direction > 0) {
      // Step forward
      if (this.timeWindow.isLive) return;
      const nextEnd = this.timeWindow.endTime.getTime() + d;
      const now = Date.now();
      if (nextEnd >= now) {
        this.resetTimeToLive();
      } else {
        this.timeWindow.startTime = new Date(this.timeWindow.startTime.getTime() + d);
        this.timeWindow.endTime = new Date(nextEnd);
        this.timeWindow.isLive = false;
        this.updateTimeControlsUI();
        this.updateServiceDropdown();
        this.loadAndRenderChart();
      }
    }
  }

  resetTimeToLive() {
    const d = this.timeWindow.durationMs || 24 * 3600 * 1000;
    const now = new Date();
    this.timeWindow.startTime = new Date(now.getTime() - d);
    this.timeWindow.endTime = now;
    this.timeWindow.isLive = true;
    this.updateTimeControlsUI();
    this.updateServiceDropdown();
    this.loadAndRenderChart();
  }

  applyCustomRange(startVal, endVal) {
    const errorEl = document.getElementById('custom-time-error');
    if (!startVal || !endVal) {
      if (errorEl) {
        errorEl.textContent = 'Please provide both start and end times.';
        errorEl.style.display = 'block';
      }
      return;
    }

    const s = new Date(startVal);
    const e = new Date(endVal);
    if (isNaN(s.getTime()) || isNaN(e.getTime())) {
      if (errorEl) {
        errorEl.textContent = 'Invalid date format.';
        errorEl.style.display = 'block';
      }
      return;
    }

    if (s.getTime() >= e.getTime()) {
      if (errorEl) {
        errorEl.textContent = 'Start time must be before end time.';
        errorEl.style.display = 'block';
      }
      return;
    }

    const duration = e.getTime() - s.getTime();
    const isNow = Math.abs(e.getTime() - Date.now()) < 60000;

    this.selectedTimeRange = 'custom';
    this.timeWindow = {
      startTime: s,
      endTime: e,
      isLive: isNow,
      rangeCode: 'custom',
      durationMs: duration
    };

    this.closeCustomTimePopover();
    this.updateTimeControlsUI();
    this.updateServiceDropdown();
    this.loadAndRenderChart();
  }

  applyPresetShortcut(shortcut) {
    const now = new Date();
    let start;
    let end = new Date(now);

    switch (shortcut) {
      case 'today':
        start = new Date(now);
        start.setHours(0, 0, 0, 0);
        break;
      case 'yesterday': {
        start = new Date(now);
        start.setDate(start.getDate() - 1);
        start.setHours(0, 0, 0, 0);
        end = new Date(now);
        end.setDate(end.getDate() - 1);
        end.setHours(23, 59, 59, 999);
        break;
      }
      case 'this-week': {
        start = new Date(now);
        const day = start.getDay();
        const diff = day === 0 ? 6 : day - 1; // Monday start
        start.setDate(start.getDate() - diff);
        start.setHours(0, 0, 0, 0);
        break;
      }
      case 'last-7d':
        start = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
        break;
      case 'this-month':
        start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
        break;
      default:
        return;
    }

    const startInput = document.getElementById('custom-time-start');
    const endInput = document.getElementById('custom-time-end');
    if (startInput) startInput.value = window.PersistenceHelper?.toDatetimeLocalString(start) || '';
    if (endInput) endInput.value = window.PersistenceHelper?.toDatetimeLocalString(end) || '';
    const errorEl = document.getElementById('custom-time-error');
    if (errorEl) errorEl.style.display = 'none';
  }

  renderSingleSeriesChart(canvas, item, dataPoints) {
    if (typeof window.Chart === 'undefined') {
      OpenHabApi.loadChartJs().then(() => this.renderSingleSeriesChart(canvas, item, dataPoints));
      return;
    }
    if (this.chartInstance) {
      this.chartInstance.destroy();
      this.chartInstance = null;
    }

    const ctx = canvas.getContext('2d');

    if (dataPoints.length === 0) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#6b7280';
      ctx.font = '14px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('No historical data points returned for the selected time range', canvas.width / 2, canvas.height / 2);
      return;
    }

    const labels = [];
    const values = [];

    for (const pt of dataPoints) {
      const d = new Date(pt.time);
      labels.push(d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', month: 'numeric', day: 'numeric' }));
      values.push(window.PersistenceHelper?.parseNumericValue(pt.state));
    }

    const gradient = ctx.createLinearGradient(0, 0, 0, 350);
    gradient.addColorStop(0, 'rgba(6, 182, 212, 0.4)');
    gradient.addColorStop(1, 'rgba(6, 182, 212, 0.0)');

    this.chartInstance = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [{
          label: item.label || item.name,
          data: values,
          borderColor: '#06b6d4',
          borderWidth: 2,
          backgroundColor: gradient,
          fill: true,
          tension: 0.25,
          pointRadius: values.length > 50 ? 0 : 3,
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
            padding: 10,
            displayColors: false,
            callbacks: {
              label: (ctx) => `Value: ${ctx.parsed.y}`
            }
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

  renderMultiSeriesChart(canvas, groupItem, membersWithData) {
    if (typeof window.Chart === 'undefined') {
      OpenHabApi.loadChartJs().then(() => this.renderMultiSeriesChart(canvas, groupItem, membersWithData));
      return;
    }
    if (this.chartInstance) {
      this.chartInstance.destroy();
      this.chartInstance = null;
    }

    const ctx = canvas.getContext('2d');

    if (membersWithData.length === 0) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#6b7280';
      ctx.font = '14px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('No historical data found for any members of this group', canvas.width / 2, canvas.height / 2);
      return;
    }

    // Build unified chronological timestamps across all datasets
    const timeSet = new Set();
    membersWithData.forEach(r => {
      r.data.forEach(pt => timeSet.add(pt.time));
    });
    const sortedTimes = Array.from(timeSet).sort((a, b) => a - b);
    const labels = sortedTimes.map(t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', month: 'numeric', day: 'numeric' }));

    const datasets = membersWithData.map((r, index) => {
      const color = COLOR_PALETTE[index % COLOR_PALETTE.length];
      const dataMap = new Map();
      r.data.forEach(pt => {
        dataMap.set(pt.time, window.PersistenceHelper?.parseNumericValue(pt.state));
      });

      const values = sortedTimes.map(t => dataMap.has(t) ? dataMap.get(t) : null);

      return {
        label: r.item.label || r.item.name,
        data: values,
        borderColor: color,
        borderWidth: 2,
        backgroundColor: color,
        fill: false,
        tension: 0.25,
        spanGaps: true,
        pointRadius: values.length > 50 ? 0 : 2,
        pointHoverRadius: 5
      };
    });

    this.chartInstance = new Chart(ctx, {
      type: 'line',
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            display: true,
            position: 'top',
            labels: {
              color: '#9ca3af',
              font: { family: 'Inter, sans-serif', size: 12 },
              usePointStyle: true,
              boxWidth: 8
            }
          },
          tooltip: {
            backgroundColor: '#161e2e',
            titleColor: '#f3f4f6',
            borderColor: 'rgba(255, 255, 255, 0.1)',
            borderWidth: 1,
            padding: 10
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

  renderDataTable() {
    const tbody = document.getElementById('persistence-table-body');
    if (!tbody) return;

    if (!this.selectedItem) {
      tbody.innerHTML = `<tr><td colspan="4" style="text-align: center; color: var(--text-dim); padding: 3rem;">Select an item or group to inspect historical data</td></tr>`;
      return;
    }

    let datasets = this.currentDatasets;
    if ((!datasets || datasets.length === 0) && this.currentData && this.selectedItem) {
      const it = this.store.items.get(this.selectedItem) || { name: this.selectedItem };
      datasets = [{ item: it, data: this.currentData.data || [] }];
    }

    if (!datasets || datasets.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" style="text-align: center; color: var(--text-dim); padding: 2rem;">No data points available</td></tr>`;
      return;
    }

    // Flatten data points into unified rows
    const rows = [];
    datasets.forEach(ds => {
      let prevVal = null;
      (ds.data || []).forEach(pt => {
        const num = window.PersistenceHelper?.parseNumericValue(pt.state);
        let delta = '--';
        if (num !== null && prevVal !== null) {
          const diff = num - prevVal;
          delta = (diff > 0 ? `+${diff.toFixed(2)}` : diff.toFixed(2));
        }
        prevVal = num;

        rows.push({
          time: pt.time,
          itemName: ds.item.name,
          state: pt.state,
          delta
        });
      });
    });

    // Sort descending by time (newest first)
    rows.sort((a, b) => b.time - a.time);

    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" style="text-align: center; color: var(--text-dim); padding: 2rem;">No data points available</td></tr>`;
      return;
    }

    tbody.innerHTML = rows.slice(0, 300).map(r => {
      const d = new Date(r.time);
      const timeStr = `${d.toLocaleDateString()} ${d.toLocaleTimeString()}`;
      return `
        <tr>
          <td style="color: var(--text-muted); font-size: 0.8rem;">${timeStr}</td>
          <td style="font-weight: 600; color: var(--accent-cyan);">${escapeHtml(r.itemName)}</td>
          <td><span style="font-weight: 700; color: var(--text-main);">${escapeHtml(String(r.state))}</span></td>
          <td style="color: ${r.delta.startsWith('+') ? 'var(--accent-emerald)' : (r.delta.startsWith('-') ? 'var(--accent-rose)' : 'var(--text-dim)')}; font-weight: 600;">
            ${r.delta}
          </td>
        </tr>
      `;
    }).join('');
  }
}

if (typeof window !== 'undefined') {
  window.setPersistenceDisplayMode = (mode) => {
    if (window.App && window.App.persistenceView) {
      window.App.persistenceView.setDisplayMode(mode);
    }
  };
}

export default PersistenceView;
