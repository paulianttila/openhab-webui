/**
 * Semantic Model Explorer View
 *
 * Provides a dynamic, instance-agnostic visual explorer for openHAB's
 * Location -> Sub-Location -> Equipment -> Point semantic model ontology.
 */

import { OpenHabApi } from '../core/api.js';
import {
  buildSemanticModel,
  calculateLocationKpis,
  getAllPointsUnderLocation
} from '../core/semantic.js';
import {
  formatItemState,
  cleanItemLabel,
  isItemOn,
  escapeHtml
} from '../core/utils.js';

const CHART_ICON_SVG = '<svg style="width: 14px; height: 14px; fill: currentColor;" viewBox="0 0 24 24"><path d="M5 9.2h3V19H5zM10.6 5h2.8v14h-2.8zm5.6 8H19v6h-2.8z"/></svg>';

export class SemanticView {
  constructor(store, onOpenChart, onOpenCommand) {
    this.store = store;
    this.onOpenChart = onOpenChart;
    this.onOpenCommand = onOpenCommand;

    this.currentPerspective = 'location'; // 'location' | 'equipment' | 'property' | 'health'
    this.selectedLocationName = null; // Name of currently inspected location node
    this.selectedProperty = null; // Active property in telemetry view
    this.searchQuery = '';
    this.customExclusionInput = '';

    this._searchDebounceTimer = null;
    this.model = null;
  }

  mount() {
    this.bindEvents();
    this.store.on('itemsLoaded', () => this.render());
    this.store.on('itemUpdated', (item) => this.updateItemDOM(item));
    this.render();
  }

  bindEvents() {
    const container = document.getElementById('view-semantic');
    if (!container) return;

    // Perspective switch buttons
    const perspectiveBtns = container.querySelectorAll('.perspective-btn');
    perspectiveBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = btn.getAttribute('data-perspective');
        if (p) this.setPerspective(p);
      });
    });

    // Search input
    const searchInput = document.getElementById('semantic-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        clearTimeout(this._searchDebounceTimer);
        this._searchDebounceTimer = setTimeout(() => {
          this.searchQuery = e.target.value.trim().toLowerCase();
          this.render();
        }, 200);
      });
    }

    // Delegated click handling across dynamic viewport
    const viewport = document.getElementById('semantic-viewport');
    if (!viewport) return;

    viewport.addEventListener('click', async (e) => {
      // 1. Breadcrumb navigation
      const breadcrumb = e.target.closest('[data-nav-location]');
      if (breadcrumb) {
        const locName = breadcrumb.getAttribute('data-nav-location');
        this.selectedLocationName = locName || null;
        this.render();
        return;
      }

      // 2. Child location card navigation
      const subCard = e.target.closest('[data-select-location]');
      if (subCard) {
        const locName = subCard.getAttribute('data-select-location');
        if (locName) {
          this.selectedLocationName = locName;
          this.render();
        }
        return;
      }

      // 3. Property telemetry pill selector
      const pill = e.target.closest('[data-select-property]');
      if (pill) {
        const prop = pill.getAttribute('data-select-property');
        this.selectedProperty = prop;
        this.render();
        return;
      }

      // 4. Persistence Chart Jump
      const btnChart = e.target.closest('[data-chart-item], [data-chart-for]');
      if (btnChart) {
        const itemName = btnChart.getAttribute('data-chart-for') || btnChart.getAttribute('data-chart-item');
        if (itemName && typeof this.onOpenChart === 'function') {
          this.onOpenChart(itemName);
        }
        return;
      }

      // 5. Item Action Modal Dialog (Commands & Updates)
      const btnCmd = e.target.closest('[data-cmd-dialog]');
      if (btnCmd) {
        const itemName = btnCmd.getAttribute('data-cmd-dialog');
        if (itemName && typeof this.onOpenCommand === 'function') {
          this.onOpenCommand(itemName);
        }
        return;
      }

      // 6. Turn All Lights Off in Location
      const btnAllOff = e.target.closest('#btn-location-all-lights-off');
      if (btnAllOff) {
        if (!this.selectedLocationNode) return;
        const pts = getAllPointsUnderLocation(this.selectedLocationNode);
        const onLights = pts.filter((p) => {
          const isL = p.semanticProperty === 'Light' || (Array.isArray(p.item.tags) && p.item.tags.includes('Light'));
          return isL && isItemOn(p.item);
        });

        for (const l of onLights) {
          try {
            await OpenHabApi.sendCommand(l.name, 'OFF');
          } catch (e) {
            console.warn(`Failed turning off ${l.name}:`, e);
          }
        }
        return;
      }

      // 7. Health filter apply button
      const btnApplyFilter = e.target.closest('#btn-apply-health-filter');
      if (btnApplyFilter) {
        const input = document.getElementById('health-exclude-input');
        if (input) {
          this.customExclusionInput = input.value.trim();
          this.render();
        }
        return;
      }
    });
  }

  setPerspective(perspective) {
    this.currentPerspective = perspective;

    const container = document.getElementById('view-semantic');
    if (container) {
      container.querySelectorAll('.perspective-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-perspective') === perspective);
      });
    }

    this.render();
  }

  render() {
    const viewport = document.getElementById('semantic-viewport');
    if (!viewport) return;

    if (!this.store.items || this.store.items.size === 0) {
      viewport.innerHTML = `
        <div style="padding: 3rem; text-align: center; color: var(--text-dim);">
          <div class="spinner" style="margin: 0 auto 1rem;"></div>
          <p>Loading openHAB items registry and semantic ontology...</p>
        </div>`;
      return;
    }

    // Build or refresh the model
    const exclusions = this.customExclusionInput
      ? this.customExclusionInput.split(',').map((p) => p.trim()).filter(Boolean)
      : [];

    this.model = buildSemanticModel(this.store.items, { excludePrefixes: exclusions });

    switch (this.currentPerspective) {
      case 'location':
        this.renderLocationView(viewport);
        break;
      case 'equipment':
        this.renderEquipmentView(viewport);
        break;
      case 'property':
        this.renderPropertyView(viewport);
        break;
      case 'health':
        this.renderHealthView(viewport);
        break;
      default:
        this.renderLocationView(viewport);
    }
  }

  // ==========================================================================
  // Perspective 1: Spatial Location Hierarchy
  // ==========================================================================

  renderLocationView(viewport) {
    if (!this.model.rootLocations || this.model.rootLocations.length === 0) {
      viewport.innerHTML = `
        <div style="padding: 3rem; text-align: center; color: var(--text-dim);">
          <div style="font-size: 2.5rem; margin-bottom: 0.5rem;">📍</div>
          <h3>No Semantic Locations Discovered</h3>
          <p style="max-width: 450px; margin: 0.5rem auto;">
            No items in your openHAB registry are tagged with an official openHAB Location class (e.g. <code>Indoor</code>, <code>Kitchen</code>, <code>FirstFloor</code>).
          </p>
        </div>`;
      return;
    }

    // Resolve active location node
    let activeLoc = null;
    if (this.selectedLocationName) {
      activeLoc = this.model.locationNodes.get(this.selectedLocationName);
    }
    if (!activeLoc) {
      activeLoc = this.model.rootLocations[0];
      this.selectedLocationName = activeLoc.name;
    }
    this.selectedLocationNode = activeLoc;

    // Build breadcrumbs path
    const breadcrumbs = [];
    let curr = activeLoc;
    while (curr) {
      breadcrumbs.unshift(curr);
      curr = curr.parentName ? this.model.locationNodes.get(curr.parentName) : null;
    }

    const breadcrumbsHtml = `
      <div class="semantic-breadcrumbs" aria-label="Location hierarchy breadcrumbs">
        <span class="breadcrumb-item ${breadcrumbs.length === 1 && !activeLoc.parentName ? 'active' : ''}" data-nav-location="">
          <span>🏠 Home</span>
        </span>
        ${breadcrumbs
          .map((b, idx) => {
            const isLast = idx === breadcrumbs.length - 1;
            return `
              <span class="breadcrumb-sep" aria-hidden="true">›</span>
              <span class="breadcrumb-item ${isLast ? 'active' : ''}" data-nav-location="${b.name}">
                ${escapeHtml(b.label || b.name)}
              </span>
            `;
          })
          .join('')}
      </div>
    `;

    // Compute dynamic KPIs for current location
    const kpis = calculateLocationKpis(activeLoc);

    const kpiBannerHtml = `
      <div class="location-kpi-banner">
        <div class="location-title-box">
          <div class="location-title-icon" aria-hidden="true">📍</div>
          <div>
            <h2 class="location-heading">${escapeHtml(activeLoc.label || activeLoc.name)}</h2>
            <div class="location-subtext">
              <span class="semantic-badge badge-location">${escapeHtml(activeLoc.semanticClass || 'Location')}</span>
              <span>· ${activeLoc.subLocations.length} Sub-areas · ${activeLoc.equipment.length} Equipment · ${kpis.pointsCount} Points</span>
            </div>
          </div>
        </div>

        <div class="kpi-chips-row">
          ${kpis.avgTemp ? `<div class="kpi-chip kpi-temp" title="Average Temperature"><span>🌡️</span><span class="kpi-chip-label">Temp:</span><span class="kpi-chip-val">${kpis.avgTemp}</span></div>` : ''}
          ${kpis.avgHumidity ? `<div class="kpi-chip kpi-humidity" title="Average Humidity"><span>💧</span><span class="kpi-chip-label">Humidity:</span><span class="kpi-chip-val">${kpis.avgHumidity}</span></div>` : ''}
          ${kpis.totalWatts ? `<div class="kpi-chip kpi-power" title="Instant Power Consumption"><span>⚡</span><span class="kpi-chip-label">Power:</span><span class="kpi-chip-val">${kpis.totalWatts}</span></div>` : ''}
          ${kpis.totalLightsCount > 0 ? `
            <div class="kpi-chip kpi-lights" title="Active Luminaires">
              <span>💡</span><span class="kpi-chip-label">Lights:</span>
              <span class="kpi-chip-val">${kpis.activeLightsCount} / ${kpis.totalLightsCount}</span>
              ${kpis.activeLightsCount > 0 ? `<button class="btn-chart-link" id="btn-location-all-lights-off" title="Turn all ON lights in ${escapeHtml(activeLoc.label)} OFF" style="padding: 0.15rem 0.4rem; font-size: 0.72rem; margin-left: 0.25rem;">All Off</button>` : ''}
            </div>` : ''}
          ${kpis.openContactsCount > 0 ? `<div class="kpi-chip kpi-contacts" title="Open Doors/Windows"><span>🚪</span><span class="kpi-chip-label">Open:</span><span class="kpi-chip-val">${kpis.openContactsCount}</span></div>` : ''}
        </div>
      </div>
    `;

    // Sub-locations row
    let subLocationsHtml = '';
    if (activeLoc.subLocations.length > 0) {
      subLocationsHtml = `
        <div class="sub-locations-section">
          <div class="section-label">
            <span>📍 Sub-Areas (${activeLoc.subLocations.length})</span>
          </div>
          <div class="sub-locations-grid">
            ${activeLoc.subLocations
              .map((sub) => {
                const subKpi = calculateLocationKpis(sub);
                const chips = [];
                if (subKpi.avgTemp) chips.push(`🌡️ ${subKpi.avgTemp}`);
                if (subKpi.activeLightsCount > 0) chips.push(`💡 ${subKpi.activeLightsCount}`);

                return `
                  <div class="sub-location-card" data-select-location="${sub.name}" role="button" tabindex="0">
                    <div class="sub-loc-info">
                      <span class="sub-loc-title">${escapeHtml(sub.label || sub.name)}</span>
                      <span class="sub-loc-desc">${sub.equipment.length} equipment · ${chips.join(' · ') || `${subKpi.pointsCount} points`}</span>
                    </div>
                    <span class="sub-loc-arrow" aria-hidden="true">›</span>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      `;
    }

    // Equipment & Points in active location
    let equipmentHtml = '';
    if (activeLoc.equipment.length > 0) {
      equipmentHtml = `
        <div class="equipment-section">
          <div class="section-label">
            <span>📦 Equipment (${activeLoc.equipment.length})</span>
          </div>
          <div class="equipment-grid">
            ${activeLoc.equipment.map((eq) => this.renderEquipmentCard(eq)).join('')}
          </div>
        </div>
      `;
    }

    // Standalone points directly under this location (not attached to equipment)
    let directPointsHtml = '';
    if (activeLoc.points.length > 0) {
      directPointsHtml = `
        <div class="equipment-section" style="margin-top: 0.5rem;">
          <div class="section-label">
            <span>🔹 Location Points (${activeLoc.points.length})</span>
          </div>
          <div class="equipment-card">
            <div class="points-list">
              ${activeLoc.points.map((pt) => this.renderPointRow(pt)).join('')}
            </div>
          </div>
        </div>
      `;
    }

    viewport.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 1rem;">
        ${breadcrumbsHtml}
        ${kpiBannerHtml}
        ${subLocationsHtml}
        ${equipmentHtml}
        ${directPointsHtml}
      </div>
    `;
  }

  renderEquipmentCard(eqNode) {
    return `
      <div class="equipment-card" data-equipment-name="${eqNode.name}">
        <div class="equipment-card-header">
          <div class="equipment-card-title-box">
            <div class="equipment-icon" aria-hidden="true">📦</div>
            <div>
              <div class="equipment-title">${escapeHtml(eqNode.label || eqNode.name)}</div>
              <span class="semantic-badge badge-equipment">${escapeHtml(eqNode.semanticClass || 'Equipment')}</span>
            </div>
          </div>
          <div style="display: inline-flex; align-items: center; gap: 0.4rem;">
            <span style="font-size: 0.75rem; color: var(--text-dim);">${eqNode.points.length} points</span>
            <button class="btn-chart-link" data-chart-for="${eqNode.name}" title="View persistence chart" aria-label="View persistence chart for ${escapeHtml(eqNode.name)}" style="padding: 0.2rem 0.45rem;">
              ${CHART_ICON_SVG}
            </button>
          </div>
        </div>
        <div class="points-list">
          ${eqNode.points.length > 0
            ? eqNode.points.map((pt) => this.renderPointRow(pt)).join('')
            : `<div style="padding: 0.85rem 1rem; color: var(--text-dim); font-size: 0.8rem; text-align: center;">No points attached</div>`}
        </div>
      </div>
    `;
  }

  renderPointRow(ptNode) {
    const item = ptNode.item;
    const formattedState = formatItemState(item, 'formatted');

    const cmdBtnHtml = `<button class="btn-cmd-link" data-cmd-dialog="${item.name}" title="Send command or post update" aria-label="Actions for ${escapeHtml(item.name)}">⚡</button>`;
    const chartBtnHtml = `<button class="btn-chart-link" data-chart-for="${item.name}" title="View persistence chart" aria-label="View persistence chart for ${escapeHtml(item.name)}">${CHART_ICON_SVG}</button>`;

    return `
      <div class="point-row" data-item-name="${item.name}">
        <div class="point-info">
          <div class="point-label" title="${escapeHtml(item.name)}">${escapeHtml(ptNode.label || item.name)}</div>
          <div class="point-sub">
            <span class="semantic-badge badge-point">${escapeHtml(ptNode.semanticClass || 'Point')}</span>
            ${ptNode.semanticProperty ? `<span>· ${escapeHtml(ptNode.semanticProperty)}</span>` : ''}
          </div>
        </div>
        <div class="point-controls">
          <span class="point-state-badge" id="point-state-${item.name}">${escapeHtml(formattedState)}</span>
          ${cmdBtnHtml}
          ${chartBtnHtml}
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // Perspective 2: Equipment Directory (By Semantic Class)
  // ==========================================================================

  renderEquipmentView(viewport) {
    const allEquipment = Array.from(this.model.equipmentNodes.values());

    if (allEquipment.length === 0) {
      viewport.innerHTML = `
        <div style="padding: 3rem; text-align: center; color: var(--text-dim);">
          <div style="font-size: 2.5rem; margin-bottom: 0.5rem;">📦</div>
          <h3>No Equipment Discovered</h3>
          <p>No items in your openHAB registry are tagged with an openHAB Equipment class.</p>
        </div>`;
      return;
    }

    // Filter by search query if any
    const q = this.searchQuery;
    const filtered = q
      ? allEquipment.filter(
          (e) =>
            e.name.toLowerCase().includes(q) ||
            e.label.toLowerCase().includes(q) ||
            (e.semanticClass && e.semanticClass.toLowerCase().includes(q))
        )
      : allEquipment;

    // Group by semantic class
    const byClass = new Map();
    for (const eq of filtered) {
      const cls = eq.semanticClass || 'Equipment';
      if (!byClass.has(cls)) byClass.set(cls, []);
      byClass.get(cls).push(eq);
    }

    const sortedClasses = Array.from(byClass.keys()).sort();

    viewport.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 1.5rem;">
        <div style="display: flex; justify-content: space-between; align-items: center; padding: 0.5rem 0.2rem;">
          <span class="section-label">Discovered Equipment Classes (${sortedClasses.length} categories · ${filtered.length} equipment)</span>
        </div>
        ${sortedClasses
          .map((cls) => {
            const list = byClass.get(cls);
            return `
              <div class="equipment-section">
                <div class="section-label">
                  <span class="semantic-badge badge-equipment" style="font-size: 0.78rem;">${escapeHtml(cls)}</span>
                  <span>(${list.length})</span>
                </div>
                <div class="equipment-grid">
                  ${list.map((eq) => this.renderEquipmentCard(eq)).join('')}
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  // ==========================================================================
  // Perspective 3: Property Telemetry (Cross-Room Comparison)
  // ==========================================================================

  renderPropertyView(viewport) {
    const propsMap = this.model.propertiesMap;
    const availableProps = Array.from(propsMap.keys()).sort();

    if (availableProps.length === 0) {
      viewport.innerHTML = `
        <div style="padding: 3rem; text-align: center; color: var(--text-dim);">
          <div style="font-size: 2.5rem; margin-bottom: 0.5rem;">📊</div>
          <h3>No Semantic Properties Discovered</h3>
          <p>No items in your openHAB registry are tagged with a standard Semantic Property (e.g. Temperature, Power, Light).</p>
        </div>`;
      return;
    }

    if (!this.selectedProperty || !propsMap.has(this.selectedProperty)) {
      this.selectedProperty = availableProps[0];
    }

    const items = propsMap.get(this.selectedProperty) || [];

    const pillBarHtml = `
      <div class="property-pill-bar" role="tablist" aria-label="Semantic Properties">
        ${availableProps
          .map(
            (p) => `
          <button class="property-pill ${p === this.selectedProperty ? 'active' : ''}" data-select-property="${p}">
            ${escapeHtml(p)} (${propsMap.get(p).length})
          </button>`
          )
          .join('')}
      </div>
    `;

    const tableRows = items
      .map((pt) => {
        const item = pt.item;
        const parentNode = pt.parentName ? (this.model.locationNodes.get(pt.parentName) || this.model.equipmentNodes.get(pt.parentName)) : null;
        const parentLabel = parentNode ? (parentNode.label || parentNode.name) : (pt.parentName || '—');
        const formattedState = formatItemState(item, 'formatted');

        return `
          <tr data-item-name="${item.name}">
            <td>
              <div style="font-weight: 600; color: var(--text-main);">${escapeHtml(pt.label || item.name)}</div>
              <div style="font-size: 0.73rem; color: var(--text-dim); font-family: monospace;">${escapeHtml(item.name)}</div>
            </td>
            <td>
              <span class="semantic-badge ${parentNode && parentNode.role === 'Location' ? 'badge-location' : 'badge-equipment'}">
                ${escapeHtml(parentLabel)}
              </span>
            </td>
            <td>
              <span class="semantic-badge badge-point">${escapeHtml(pt.semanticClass || 'Point')}</span>
            </td>
            <td>
              <span class="point-state-badge" id="point-state-${item.name}">${escapeHtml(formattedState)}</span>
            </td>
            <td style="text-align: right; white-space: nowrap;">
              <div style="display: inline-flex; align-items: center; justify-content: flex-end; gap: 0.35rem;">
                <button class="btn-cmd-link" data-cmd-dialog="${item.name}" title="Send command or post update" aria-label="Actions for ${escapeHtml(item.name)}">⚡</button>
                <button class="btn-chart-link" data-chart-for="${item.name}" title="View persistence chart" aria-label="View persistence chart for ${escapeHtml(item.name)}">
                  ${CHART_ICON_SVG}
                </button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    viewport.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 1.25rem;">
        ${pillBarHtml}
        <div style="overflow-x: auto;">
          <table class="property-matrix-table" aria-label="Telemetry table for ${escapeHtml(this.selectedProperty)}">
            <thead>
              <tr>
                <th scope="col">Point / Item Name</th>
                <th scope="col">Parent Structure</th>
                <th scope="col">Semantic Class</th>
                <th scope="col">Current State</th>
                <th scope="col" style="text-align: right;">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${tableRows}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // Perspective 4: Semantic Model Health & Diagnostics
  // ==========================================================================

  renderHealthView(viewport) {
    const stats = this.model.stats;

    viewport.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 1.5rem;">
        <!-- Top Stats Row -->
        <div class="health-stats-grid">
          <div class="health-stat-card">
            <span class="health-stat-title">Semantic Coverage</span>
            <span class="health-stat-val" style="color: var(--accent-emerald);">${stats.coveragePct}%</span>
            <div class="health-coverage-meter" role="progressbar" aria-valuenow="${stats.coveragePct}" aria-valuemin="0" aria-valuemax="100">
              <div class="health-coverage-fill" style="width: ${Math.min(100, stats.coveragePct)}%;"></div>
            </div>
            <span style="font-size: 0.72rem; color: var(--text-dim); margin-top: 0.2rem;">Total registry: ${stats.totalCoveragePct}%</span>
          </div>

          <div class="health-stat-card">
            <span class="health-stat-title">Tagged Semantic Items</span>
            <span class="health-stat-val" style="color: var(--accent-cyan);">${stats.taggedCount}</span>
            <span style="font-size: 0.72rem; color: var(--text-dim);">${stats.locationsCount} Locations · ${stats.equipmentCount} Equipment</span>
          </div>

          <div class="health-stat-card">
            <span class="health-stat-title">Semantic Orphans</span>
            <span class="health-stat-val" style="color: ${stats.orphansCount === 0 ? 'var(--accent-emerald)' : '#ef4444'};">${stats.orphansCount}</span>
            <span style="font-size: 0.72rem; color: var(--text-dim);">Tagged items lacking parent</span>
          </div>

          <div class="health-stat-card">
            <span class="health-stat-title">Untagged Items</span>
            <span class="health-stat-val" style="color: #f59e0b;">${stats.untaggedCount}</span>
            <span style="font-size: 0.72rem; color: var(--text-dim);">Non-group items</span>
          </div>
        </div>

        <!-- Optional Exclusion Filter Bar -->
        <div class="health-filter-box">
          <label for="health-exclude-input" style="font-weight: 600; color: var(--text-main); white-space: nowrap;">
            Filter Internal Prefixes:
          </label>
          <input type="text" id="health-exclude-input" class="semantic-search-input"
            placeholder="Comma-separated prefixes to exclude (e.g. Painike_,Led_,Test_)"
            value="${escapeHtml(this.customExclusionInput)}"
            style="flex: 1;">
          <button class="btn-export" id="btn-apply-health-filter" style="padding: 0.4rem 0.85rem; border-color: var(--accent-cyan); color: var(--accent-cyan);">
            Apply Filter
          </button>
        </div>

        <!-- Semantic Orphans Table -->
        <div class="equipment-section">
          <div class="section-label">
            <span style="color: #ef4444;">⚠️ Semantic Orphans (${this.model.orphans.length})</span>
          </div>
          ${this.model.orphans.length === 0
            ? `<div style="padding: 1.5rem; text-align: center; color: var(--text-dim); background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md);">
                 ✓ All semantic items have valid parent structures!
               </div>`
            : `
              <div style="overflow-x: auto;">
                <table class="property-matrix-table" aria-label="Semantic Orphans">
                  <thead>
                    <tr>
                      <th scope="col">Item Name</th>
                      <th scope="col">Type</th>
                      <th scope="col">Semantic Tag</th>
                      <th scope="col">Parent Groups (Non-semantic)</th>
                      <th scope="col" style="text-align: right;">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${this.model.orphans
                      .map((o) => `
                        <tr>
                          <td style="font-weight: 600; color: var(--text-main);">${escapeHtml(o.name)}</td>
                          <td>${escapeHtml(o.type)}</td>
                          <td><span class="semantic-badge badge-point">${escapeHtml(o.semanticClass || o.role)}</span></td>
                          <td><span style="color: var(--text-dim); font-size: 0.78rem;">${(o.item.groupNames || []).join(', ') || 'None'}</span></td>
                          <td style="text-align: right; white-space: nowrap;">
                            <div style="display: inline-flex; align-items: center; justify-content: flex-end; gap: 0.35rem;">
                              <button class="btn-cmd-link" data-cmd-dialog="${o.name}" title="Send command or post update" aria-label="Actions for ${escapeHtml(o.name)}">⚡</button>
                              <button class="btn-chart-link" data-chart-for="${o.name}" title="View persistence chart" aria-label="View persistence chart for ${escapeHtml(o.name)}">
                                ${CHART_ICON_SVG}
                              </button>
                            </div>
                          </td>
                        </tr>
                      `)
                      .join('')}
                  </tbody>
                </table>
              </div>
            `}
        </div>

        <!-- Untagged Items Table -->
        <div class="equipment-section">
          <div class="section-label">
            <span>Untagged Items (${this.model.untaggedItems.length})</span>
          </div>
          <div style="overflow-x: auto; max-height: 400px;">
            <table class="property-matrix-table" aria-label="Untagged Items">
              <thead>
                <tr>
                  <th scope="col">Item Name</th>
                  <th scope="col">Label</th>
                  <th scope="col">Type</th>
                  <th scope="col">State</th>
                  <th scope="col" style="text-align: right;">Actions</th>
                </tr>
              </thead>
              <tbody>
                ${this.model.untaggedItems.slice(0, 50).map((u) => `
                  <tr>
                    <td style="font-weight: 600; font-family: monospace;">${escapeHtml(u.name)}</td>
                    <td>${escapeHtml(u.label || '—')}</td>
                    <td>${escapeHtml(u.type)}</td>
                    <td><span class="point-state-badge">${escapeHtml(u.item.state || 'NULL')}</span></td>
                    <td style="text-align: right; white-space: nowrap;">
                      <div style="display: inline-flex; align-items: center; justify-content: flex-end; gap: 0.35rem;">
                        <button class="btn-cmd-link" data-cmd-dialog="${u.name}" title="Send command or post update" aria-label="Actions for ${escapeHtml(u.name)}">⚡</button>
                        <button class="btn-chart-link" data-chart-for="${u.name}" title="View persistence chart" aria-label="View persistence chart for ${escapeHtml(u.name)}">
                          ${CHART_ICON_SVG}
                        </button>
                      </div>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
          ${this.model.untaggedItems.length > 50 ? `<div style="font-size: 0.75rem; color: var(--text-dim); text-align: center;">Showing first 50 of ${this.model.untaggedItems.length} untagged items</div>` : ''}
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // Real-Time SSE Micro-Updates
  // ==========================================================================

  updateItemDOM(item) {
    if (!item || !item.name) return;

    // Update state badges
    const badges = document.querySelectorAll(`[id="point-state-${item.name}"]`);
    badges.forEach((b) => {
      b.textContent = formatItemState(item, 'formatted');
      b.classList.add('pulse-highlight');
      setTimeout(() => b.classList.remove('pulse-highlight'), 600);
    });
  }
}
