/**
 * Shared Send Command / Post State Update editor component.
 * Used by both the Items table modal dialog and the Items Explorer Publish tab.
 */
import { OpenHabApi } from '../core/api.js';
import {
  formatItemState,
  cleanItemLabel,
  isItemSwitch,
  isItemDimmer,
  isItemColor,
  isItemRollershutter,
  getItemBrightness,
  getItemUnit,
  getItemCommandOptions,
  getItemStateOptions,
  rgbHexToHsb,
  hsbToRgbHex,
  COLOR_PRESETS,
  escapeHtml
} from '../core/utils.js';

function getEffectiveType(item) {
  const type = String(item?.type || '');
  const groupType = String(item?.groupType || '');
  if (groupType && groupType !== 'None') return groupType;
  if (type.startsWith('Group:')) return type.slice(6).split(':')[0];
  return type;
}

function getChipsLabel(item, detailedItem, isCommand) {
  const effectiveType = getEffectiveType(item);
  const source = detailedItem || item;
  const hasExplicitOptions = (isCommand && source.commandDescription?.commandOptions?.length > 0) ||
    (!isCommand && source.stateDescription?.options?.length > 0);

  if (isItemDimmer(item) || effectiveType.startsWith('Dimmer') || isItemColor(item) || isItemRollershutter(item)) {
    return isCommand ? 'Commands & Quick Presets:' : 'Quick Presets:';
  }
  if (effectiveType.startsWith('Number')) {
    return hasExplicitOptions
      ? (isCommand ? 'Supported Commands:' : 'Defined States:')
      : 'Quick Presets:';
  }
  return isCommand ? 'Supported Commands:' : 'Valid State Values:';
}

function getPayloadPlaceholder(item, detailedItem, isCommand) {
  if (!item) return isCommand ? 'e.g. ON, OFF' : 'e.g. ON, OFF, 21.5, NULL';
  const type = String(item.type || '');
  const effectiveType = getEffectiveType(item);
  const source = detailedItem || item;
  const stateDesc = source.stateDescription || {};

  if (isItemSwitch(item) || effectiveType === 'Switch') return 'e.g. ON, OFF';
  if (effectiveType.startsWith('Contact')) return isCommand ? 'e.g. REFRESH' : 'e.g. OPEN, CLOSED';
  if (effectiveType.startsWith('Dimmer')) return isCommand ? 'e.g. 0 – 100, ON, OFF, INCREASE' : 'e.g. 0 – 100';
  if (effectiveType.startsWith('Color')) return isCommand ? 'e.g. 210,80,100 or ON, OFF' : 'e.g. 210,80,100 (H,S,B)';
  if (effectiveType.startsWith('Rollershutter')) return isCommand ? 'e.g. UP, DOWN, STOP, 0 – 100' : 'e.g. 0 – 100';
  if (effectiveType.startsWith('Player')) return isCommand ? 'e.g. PLAY, PAUSE, NEXT' : 'e.g. PLAY, PAUSE';
  if (effectiveType.startsWith('Number')) {
    const unit = getItemUnit(item, detailedItem);
    const unitSuffix = unit ? ` ${unit}` : '';
    const { minimum: min, maximum: max } = stateDesc;
    if (min !== undefined && max !== undefined) {
      return `e.g. ${min}${unitSuffix} – ${max}${unitSuffix}`;
    }
    if (item.state && item.state !== 'NULL' && item.state !== 'UNDEF' && !isNaN(parseFloat(item.state))) {
      return `e.g. ${parseFloat(item.state)}${unitSuffix}`;
    }
    return unit ? `e.g. 0${unitSuffix}, 21.5${unitSuffix}` : 'e.g. 0, 21.5, -5';
  }
  if (effectiveType.startsWith('DateTime')) return 'e.g. 2026-10-25T12:00:00Z';
  if (effectiveType.startsWith('String')) return 'e.g. text string';
  if (effectiveType.startsWith('Location')) return 'e.g. 60.1699,24.9384,25';
  if (type === 'Group' || type.startsWith('Group')) {
    return isCommand ? 'e.g. ON, OFF' : 'e.g. NULL, UNDEF';
  }
  return isCommand ? 'e.g. ON, OFF' : 'e.g. ON, OFF, 21.5, NULL';
}

function buildSpecializedHtml(item) {
  if (isItemColor(item)) {
    const stateStr = String(item.state || '0,0,100');
    const hexVal = hsbToRgbHex(stateStr) || '#ffffff';
    const brightness = getItemBrightness(item);
    return `
      <div class="cmd-specialized-box" data-role="spec-box" style="margin-bottom: 1rem;">
        <div class="cmd-spec-label">
          <span>Visual Color &amp; Brightness</span>
          <span class="cmd-color-hsb-val" data-role="color-hsb-display">${escapeHtml(stateStr)}</span>
        </div>
        <div class="cmd-color-layout">
          <div class="cmd-color-main-row">
            <div class="cmd-color-picker-wrapper">
              <input type="color" data-role="color-picker" class="cmd-color-picker" value="${hexVal}" title="Choose color">
              <div class="cmd-color-info">
                <span style="font-weight: 600; color: var(--text-main);">Visual Picker</span>
                <span style="color: var(--text-muted); font-size: 0.7rem;">Converts to HSB (H,S,B)</span>
              </div>
            </div>
            <div class="cmd-color-swatches-grid">
              ${COLOR_PRESETS.map(p => `
                <button type="button" class="cmd-color-swatch" style="background: ${p.hex};" data-color-hsb="${p.hsb}" data-color-hex="${p.hex}" title="${escapeHtml(p.name)} (${p.hsb})"></button>
              `).join('')}
            </div>
          </div>
          <div>
            <div class="cmd-spec-label" style="margin-top: 0.35rem; margin-bottom: 0.25rem;">
              <span>Brightness</span>
              <span class="cmd-spec-slider-badge" data-role="color-bright-badge">${brightness}%</span>
            </div>
            <div class="cmd-spec-slider-row">
              <input type="range" data-role="color-bright-slider" min="0" max="100" value="${brightness}">
            </div>
          </div>
        </div>
      </div>
    `;
  }

  if (isItemDimmer(item)) {
    const brightness = getItemBrightness(item);
    return `
      <div class="cmd-specialized-box" data-role="spec-box" style="margin-bottom: 1rem;">
        <div class="cmd-spec-label">
          <span>Set Brightness Level</span>
          <span class="cmd-spec-slider-badge" data-role="slider-badge">${brightness}%</span>
        </div>
        <div class="cmd-spec-slider-row">
          <input type="range" data-role="range-slider" min="0" max="100" value="${brightness}">
        </div>
      </div>
    `;
  }

  if (isItemRollershutter(item)) {
    const pos = Math.max(0, Math.min(100, Math.round(parseFloat(item.state)) || 0));
    return `
      <div class="cmd-specialized-box" data-role="spec-box" style="margin-bottom: 1rem;">
        <div class="cmd-spec-label">
          <span>Shutter Position (0% = Open, 100% = Closed)</span>
          <span class="cmd-spec-slider-badge" data-role="slider-badge">${pos}%</span>
        </div>
        <div class="cmd-spec-slider-row">
          <input type="range" data-role="range-slider" min="0" max="100" value="${pos}">
        </div>
      </div>
    `;
  }

  if (item.type && item.type.startsWith('DateTime')) {
    let dtLocal = '';
    try {
      const d = (item.state && item.state !== 'NULL' && item.state !== 'UNDEF')
        ? new Date(item.state)
        : new Date();
      if (!isNaN(d.getTime())) {
        const pad = (n) => String(n).padStart(2, '0');
        dtLocal = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
      }
    } catch {
      dtLocal = '';
    }
    return `
      <div class="cmd-specialized-box" data-role="spec-box" style="margin-bottom: 1rem;">
        <div class="cmd-spec-label">
          <span>Date &amp; Time Picker</span>
          <span>Local Time</span>
        </div>
        <div class="cmd-spec-datetime-row">
          <input type="datetime-local" data-role="datetime-input" class="cmd-spec-datetime-input" value="${dtLocal}">
          <button type="button" class="btn-toggle" data-role="datetime-now" style="padding: 0.45rem 0.75rem; white-space: nowrap;">Set NOW</button>
        </div>
      </div>
    `;
  }

  return '';
}

/**
 * Mounts an interactive Command / State Update editor into `container`.
 *
 * @param {HTMLElement} container - Target DOM element
 * @param {Object} item - openHAB Item object
 * @param {Object} [options] - Configuration callbacks & display options
 * @returns {{ dispose: Function, updateState: Function, getMode: Function }}
 */
export function renderCommandEditor(container, item, options = {}) {
  if (!container || !item) return { dispose: () => {}, updateState: () => {}, getMode: () => 'command' };

  const {
    mode: initialMode = 'command',
    stateFormat = 'formatted',
    prefillCurrentState = false,
    showCancel = false,
    stateElId = '',
    autoFocus = false,
    fetchMetadata = true,
    wrapperClass = '',
    wrapperStyle = '',
    onCancel = null,
    onModeChange = null,
    onSuccess = null
  } = options;

  let activeMode = initialMode === 'update' ? 'update' : 'command';
  let detailedItem = options.detailedItem || null;
  let disposed = false;

  const isFormatted = stateFormat === 'formatted' || stateFormat === true;
  const rawState = item.state !== undefined && item.state !== null ? String(item.state) : 'NULL';
  const formattedState = formatItemState(item, isFormatted);
  const initialPayload = prefillCurrentState && rawState !== 'NULL' && rawState !== 'UNDEF' ? rawState : '';

  const stateIdAttr = stateElId ? ` id="${escapeHtml(stateElId)}"` : '';
  const specializedHtml = buildSpecializedHtml(item);

  container.innerHTML = `
    <div class="${escapeHtml(wrapperClass)}"${wrapperStyle ? ` style="${escapeHtml(wrapperStyle)}"` : ''}>
      <!-- Item Overview Bar -->
      <div class="modal-cmd-meta-box">
        <div class="modal-cmd-meta-row">
          <span class="modal-cmd-meta-label">Label:</span>
          <span class="modal-cmd-meta-val">${escapeHtml(cleanItemLabel(item.label) || item.name)}</span>
        </div>
        <div class="modal-cmd-meta-row">
          <span class="modal-cmd-meta-label">Type:</span>
          <span class="modal-cmd-meta-val">${escapeHtml(item.type || '-')}</span>
        </div>
        <div class="modal-cmd-meta-row">
          <span class="modal-cmd-meta-label">Current State:</span>
          <span class="modal-cmd-meta-val"${stateIdAttr} data-role="current-state" style="font-weight: 600; color: var(--accent-cyan);">${escapeHtml(formattedState)}</span>
        </div>
      </div>

      <!-- Segmented Mode Switcher -->
      <div class="modal-cmd-mode-selector" role="tablist" aria-label="Action Mode">
        <button type="button" class="modal-cmd-mode-btn${activeMode === 'command' ? ' active' : ''}" data-mode="command" role="tab" aria-selected="${activeMode === 'command' ? 'true' : 'false'}">⚡ Send Command</button>
        <button type="button" class="modal-cmd-mode-btn${activeMode === 'update' ? ' active' : ''}" data-mode="update" role="tab" aria-selected="${activeMode === 'update' ? 'true' : 'false'}">📝 Post State Update</button>
      </div>

      ${specializedHtml}

      <!-- Quick Pick Chips -->
      <div data-role="chips-section" style="margin-bottom: 1rem;">
        <label data-role="chips-label" class="modal-cmd-input-label">Supported Commands:</label>
        <div data-role="chips-container" class="modal-cmd-chips-container"></div>
      </div>

      <!-- Payload Form -->
      <form data-role="cmd-form">
        <div style="margin-bottom: 1rem;">
          <label data-role="payload-label" class="modal-cmd-input-label">Command Payload:</label>
          <div class="cmd-payload-input-wrap">
            <input type="text" data-role="payload-input" class="form-input" value="${escapeHtml(initialPayload)}"
              placeholder="Enter payload value"
              style="width: 100%; padding: 0.6rem 0.85rem; font-size: 0.92rem; font-family: var(--font-mono);" autocomplete="off">
            <button type="button" data-role="unit-badge" class="cmd-unit-badge" style="display: none;"></button>
          </div>
        </div>

        <div data-role="status-msg" class="modal-cmd-status" style="display: none;"></div>

        <div style="display: flex; gap: 0.6rem; justify-content: ${showCancel ? 'flex-end' : 'flex-start'}; align-items: center; margin-top: 1rem; flex-wrap: wrap;">
          ${showCancel ? '<button type="button" class="btn-export" data-role="btn-cancel" style="padding: 0.55rem 1rem;">Cancel</button>' : ''}
          <button type="submit" class="btn-chart-link" data-role="btn-submit" style="padding: 0.45rem 0.95rem; font-size: 0.82rem;">
            ⚡ Send Command
          </button>
        </div>
      </form>
    </div>
  `;

  const stateEl = container.querySelector('[data-role="current-state"]');
  const chipsSection = container.querySelector('[data-role="chips-section"]');
  const chipsLabel = container.querySelector('[data-role="chips-label"]');
  const chipsContainer = container.querySelector('[data-role="chips-container"]');
  const payloadLabel = container.querySelector('[data-role="payload-label"]');
  const inputEl = container.querySelector('[data-role="payload-input"]');
  const unitBadge = container.querySelector('[data-role="unit-badge"]');
  const statusEl = container.querySelector('[data-role="status-msg"]');
  const submitBtn = container.querySelector('[data-role="btn-submit"]');
  const cancelBtn = container.querySelector('[data-role="btn-cancel"]');
  const formEl = container.querySelector('[data-role="cmd-form"]');

  function updateUnitBadge() {
    if (!unitBadge || !inputEl) return;
    const unit = getItemUnit(item, detailedItem);
    if (unit) {
      unitBadge.textContent = unit;
      unitBadge.style.display = 'inline-flex';
      unitBadge.title = `Unit: ${unit} (click to append/toggle in payload)`;
      unitBadge.dataset.unit = unit;
      inputEl.style.paddingRight = `${Math.max(64, unit.length * 10 + 28)}px`;
    } else {
      unitBadge.style.display = 'none';
      unitBadge.textContent = '';
      unitBadge.removeAttribute('data-unit');
      inputEl.style.paddingRight = '0.85rem';
    }
  }

  function updateChips() {
    if (!chipsContainer) return;
    const isCommand = activeMode === 'command';
    if (chipsLabel) {
      chipsLabel.textContent = getChipsLabel(item, detailedItem, isCommand);
    }
    const optionsList = isCommand
      ? getItemCommandOptions(item, detailedItem)
      : getItemStateOptions(item, detailedItem);

    if (chipsSection) {
      chipsSection.style.display = optionsList.length > 0 ? 'block' : 'none';
    }
    chipsContainer.innerHTML = optionsList.map(opt => {
      const val = typeof opt === 'string' ? opt : (opt.command ?? opt.value ?? '');
      const lbl = typeof opt === 'string' ? opt : (opt.label || val);
      return `<button type="button" class="cmd-chip" data-cmd-val="${escapeHtml(String(val))}" title="Use '${escapeHtml(String(val))}'">${escapeHtml(String(lbl))}</button>`;
    }).join('');
  }

  function syncModeUi() {
    const isCommand = activeMode === 'command';
    container.querySelectorAll('.modal-cmd-mode-btn').forEach(btn => {
      const isActive = btn.dataset.mode === activeMode;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    if (payloadLabel) {
      payloadLabel.textContent = isCommand ? 'Command Payload:' : 'State Payload:';
    }
    if (inputEl) {
      inputEl.placeholder = getPayloadPlaceholder(item, detailedItem, isCommand);
    }
    if (submitBtn) {
      submitBtn.textContent = isCommand ? '⚡ Send Command' : '📝 Post Update';
      submitBtn.title = isCommand
        ? 'Send command via /rest/items/{name} (triggers hardware bindings and rules)'
        : 'Post state update via /rest/items/{name}/state (updates openHAB state without hardware actuation)';
    }
    updateUnitBadge();
    updateChips();
  }

  // Mode switcher events
  container.querySelectorAll('.modal-cmd-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      activeMode = btn.dataset.mode === 'update' ? 'update' : 'command';
      syncModeUi();
      if (typeof onModeChange === 'function') onModeChange(activeMode);
    });
  });

  // Quick-pick chips click delegation
  if (chipsContainer) {
    chipsContainer.addEventListener('click', (e) => {
      const chip = e.target.closest('.cmd-chip');
      if (!chip || !inputEl) return;
      inputEl.value = chip.dataset.cmdVal;
      inputEl.focus();
      chipsContainer.querySelectorAll('.cmd-chip').forEach(c => c.classList.toggle('active', c === chip));
    });
  }

  // Specialized controls wiring
  const specBox = container.querySelector('[data-role="spec-box"]');
  if (specBox && inputEl) {
    const colorPicker = specBox.querySelector('[data-role="color-picker"]');
    const brightSlider = specBox.querySelector('[data-role="color-bright-slider"]');
    const brightBadge = specBox.querySelector('[data-role="color-bright-badge"]');
    const hsbDisplay = specBox.querySelector('[data-role="color-hsb-display"]');

    const syncColor = () => {
      const hex = colorPicker ? colorPicker.value : '#ffffff';
      const b = brightSlider ? parseInt(brightSlider.value, 10) : 100;
      const hsb = rgbHexToHsb(hex, b);
      inputEl.value = hsb;
      if (hsbDisplay) hsbDisplay.textContent = hsb;
      if (brightBadge) brightBadge.textContent = `${b}%`;
    };

    if (colorPicker) colorPicker.addEventListener('input', syncColor);
    if (brightSlider) brightSlider.addEventListener('input', syncColor);

    specBox.querySelectorAll('.cmd-color-swatch').forEach(swatch => {
      swatch.addEventListener('click', () => {
        const hsb = swatch.dataset.colorHsb;
        const hex = swatch.dataset.colorHex;
        if (!hsb) return;
        inputEl.value = hsb;
        if (hsbDisplay) hsbDisplay.textContent = hsb;
        if (colorPicker && hex) colorPicker.value = hex;
        const parts = hsb.split(',');
        if (parts.length === 3) {
          const b = parseInt(parts[2], 10);
          if (brightSlider) brightSlider.value = b;
          if (brightBadge) brightBadge.textContent = `${b}%`;
        }
      });
    });

    const rangeSlider = specBox.querySelector('[data-role="range-slider"]');
    const sliderBadge = specBox.querySelector('[data-role="slider-badge"]');
    if (rangeSlider) {
      rangeSlider.addEventListener('input', () => {
        if (sliderBadge) sliderBadge.textContent = `${rangeSlider.value}%`;
        inputEl.value = rangeSlider.value;
      });
    }

    const dtInput = specBox.querySelector('[data-role="datetime-input"]');
    const dtNowBtn = specBox.querySelector('[data-role="datetime-now"]');
    if (dtInput) {
      dtInput.addEventListener('change', () => {
        if (!dtInput.value) return;
        try {
          inputEl.value = new Date(dtInput.value).toISOString();
        } catch {
          inputEl.value = dtInput.value;
        }
      });
    }
    if (dtNowBtn) {
      dtNowBtn.addEventListener('click', () => {
        const now = new Date();
        inputEl.value = now.toISOString();
        if (dtInput) {
          const pad = (n) => String(n).padStart(2, '0');
          dtInput.value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
        }
      });
    }
  }

  // Unit badge toggle
  if (unitBadge && inputEl) {
    unitBadge.addEventListener('click', () => {
      const unit = unitBadge.dataset.unit;
      if (!unit) return;
      const cur = inputEl.value.trim();
      if (!cur) {
        inputEl.value = unit;
      } else if (cur.endsWith(unit)) {
        inputEl.value = cur.slice(0, -unit.length).trim();
      } else {
        inputEl.value = `${cur} ${unit}`;
      }
      inputEl.focus();
    });
  }

  // Cancel button
  if (cancelBtn && typeof onCancel === 'function') {
    cancelBtn.addEventListener('click', () => onCancel());
  }

  // Submit form
  if (formEl && inputEl) {
    formEl.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = inputEl.value.trim();
      if (!payload && payload !== '0') {
        if (statusEl) {
          statusEl.className = 'modal-cmd-status status-error';
          statusEl.textContent = activeMode === 'command'
            ? 'Please enter a command value.'
            : 'Please enter a state value.';
          statusEl.style.display = 'block';
        }
        inputEl.focus();
        return;
      }

      let finalPayload = payload;
      const unit = getItemUnit(item, detailedItem);
      if (unit && /^[-+]?[0-9]*\.?[0-9]+$/.test(payload)) {
        finalPayload = `${payload} ${unit}`;
      }

      if (submitBtn) submitBtn.disabled = true;
      if (statusEl) {
        statusEl.className = 'modal-cmd-status status-loading';
        statusEl.textContent = activeMode === 'command'
          ? `Sending command "${finalPayload}" to ${item.name}...`
          : `Posting state update "${finalPayload}" to ${item.name}...`;
        statusEl.style.display = 'block';
      }

      try {
        if (activeMode === 'command') {
          await OpenHabApi.sendCommand(item.name, finalPayload);
        } else {
          await OpenHabApi.postUpdate(item.name, finalPayload);
        }

        if (statusEl) {
          statusEl.className = 'modal-cmd-status status-success';
          statusEl.textContent = activeMode === 'command'
            ? `✓ Command "${finalPayload}" sent successfully.`
            : `✓ State updated to "${finalPayload}" successfully.`;
          statusEl.style.display = 'block';
        }

        if (stateEl && activeMode === 'update') {
          stateEl.textContent = finalPayload;
        }

        if (typeof onSuccess === 'function') {
          onSuccess({ itemName: item.name, mode: activeMode, payload: finalPayload });
        }
      } catch (err) {
        console.error(`Failed to execute ${activeMode} on ${item.name}:`, err);
        if (statusEl) {
          statusEl.className = 'modal-cmd-status status-error';
          statusEl.textContent = `✕ Error: ${err.message || 'Operation failed'}`;
          statusEl.style.display = 'block';
        }

        if (err.message && (err.message.includes('401') || err.message.includes('403'))) {
          const proceed = confirm(`openHAB authentication required (${err.message}).\n\nWould you like to configure your API Token now?`);
          if (proceed && typeof window !== 'undefined' && window.openAuthTokenModal) {
            window.openAuthTokenModal();
          }
        }
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  // Initial sync
  syncModeUi();

  if (autoFocus && inputEl) {
    setTimeout(() => {
      if (!disposed) inputEl.focus();
    }, 50);
  }

  // Enrich options asynchronously via REST item metadata
  if (fetchMetadata) {
    OpenHabApi.getItem(item.name)
      .then(detailed => {
        if (disposed || !detailed) return;
        detailedItem = detailed;
        syncModeUi();
      })
      .catch(() => {
        // Non-fatal if metadata fetch fails
      });
  }

  return {
    dispose() {
      disposed = true;
    },
    updateState(newFormattedState) {
      if (stateEl) stateEl.textContent = newFormattedState;
    },
    getMode() {
      return activeMode;
    }
  };
}

export default renderCommandEditor;
