/**
 * Shared value-diff, numeric delta, HSB color, and JSON diff helpers
 * used by Items Explorer and MQTT Monitor.
 */
import { escapeHtml } from './utils.js';

export function parseNumericValue(val) {
  if (val === null || val === undefined) return null;
  const str = String(val).trim();
  if (!str || str === 'NULL' || str === 'UNDEF') return null;
  const m = str.match(/^([+-]?\d+(?:\.\d+)?)\s*(.*)$/);
  if (!m) return null;
  const num = parseFloat(m[1]);
  if (!Number.isFinite(num)) return null;
  return { num, unit: (m[2] || '').trim() };
}

export function computeNumericDelta(prevVal, currVal) {
  const a = parseNumericValue(prevVal);
  const b = parseNumericValue(currVal);
  if (!a || !b) return null;
  const delta = b.num - a.num;
  const pct = a.num !== 0 ? (delta / Math.abs(a.num)) * 100 : null;
  return {
    prev: a.num,
    curr: b.num,
    delta,
    pct,
    unit: b.unit || a.unit || ''
  };
}

export function formatSignedDelta(deltaObj) {
  if (!deltaObj) return '';
  const abs = Math.abs(deltaObj.delta);
  const decimals = Number.isInteger(deltaObj.delta) ? 0 : (abs < 1 ? 3 : 2);
  const sign = deltaObj.delta > 0 ? '+' : deltaObj.delta < 0 ? '−' : '±';
  const numStr = abs.toFixed(decimals).replace(/\.?0+$/, '') || '0';
  return `${sign}${numStr}${deltaObj.unit ? ' ' + deltaObj.unit : ''}`;
}

export function formatDuration(ms) {
  if (ms === null || ms === undefined || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const secs = Math.floor(ms / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  if (mins < 60) return remSecs > 0 ? `${mins}m ${remSecs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

export function tryParseJson(val) {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if ((!trimmed.startsWith('{') || !trimmed.endsWith('}')) && (!trimmed.startsWith('[') || !trimmed.endsWith(']'))) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed);
    return (parsed && typeof parsed === 'object') ? parsed : null;
  } catch (e) {
    return null;
  }
}

export function flattenJson(obj, prefix = '', out = {}) {
  if (obj === null || typeof obj !== 'object') {
    out[prefix || '(root)'] = obj;
    return out;
  }
  if (Array.isArray(obj)) {
    if (obj.length === 0) {
      out[prefix || '(root)'] = [];
    } else {
      obj.forEach((v, idx) => flattenJson(v, prefix ? `${prefix}[${idx}]` : `[${idx}]`, out));
    }
    return out;
  }
  const keys = Object.keys(obj);
  if (keys.length === 0) {
    out[prefix || '(root)'] = {};
  } else {
    for (const k of keys) {
      flattenJson(obj[k], prefix ? `${prefix}.${k}` : k, out);
    }
  }
  return out;
}

export function computeJsonDiff(prevObj, currObj) {
  const flatPrev = flattenJson(prevObj);
  const flatCurr = flattenJson(currObj);
  const allKeys = Array.from(new Set([...Object.keys(flatPrev), ...Object.keys(flatCurr)])).sort();
  const added = [];
  const removed = [];
  const changed = [];
  const unchanged = [];

  for (const key of allKeys) {
    const inPrev = Object.prototype.hasOwnProperty.call(flatPrev, key);
    const inCurr = Object.prototype.hasOwnProperty.call(flatCurr, key);
    if (!inPrev && inCurr) {
      added.push({ key, curr: flatCurr[key] });
    } else if (inPrev && !inCurr) {
      removed.push({ key, prev: flatPrev[key] });
    } else if (JSON.stringify(flatPrev[key]) !== JSON.stringify(flatCurr[key])) {
      changed.push({ key, prev: flatPrev[key], curr: flatCurr[key] });
    } else {
      unchanged.push({ key, curr: flatCurr[key] });
    }
  }
  return { added, removed, changed, unchanged };
}

export function highlightJson(obj) {
  const jsonStr = typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2);
  return escapeHtml(jsonStr).replace(
    /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g,
    (match) => {
      let cls = 'json-num';
      if (/^"/.test(match)) {
        cls = /:$/.test(match) ? 'json-key' : 'json-str';
      } else if (/true|false/.test(match)) {
        cls = 'json-bool';
      } else if (/null/.test(match)) {
        cls = 'json-null';
      }
      return `<span class="${cls}">${match}</span>`;
    }
  );
}

export function parseHsb(str) {
  if (typeof str !== 'string') return null;
  const parts = str.trim().split(',');
  if (parts.length !== 3) return null;
  const h = parseFloat(parts[0]);
  const s = parseFloat(parts[1]);
  const b = parseFloat(parts[2]);
  if (!Number.isFinite(h) || !Number.isFinite(s) || !Number.isFinite(b)) return null;
  return { h, s, b };
}

export function hsbToHex(h, s, b) {
  const sat = Math.max(0, Math.min(100, s)) / 100;
  const val = Math.max(0, Math.min(100, b)) / 100;
  const c = val * sat;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = val - c;
  let r = 0; let g = 0; let bl = 0;
  const hue = ((h % 360) + 360) % 360;
  if (hue < 60) { r = c; g = x; }
  else if (hue < 120) { r = x; g = c; }
  else if (hue < 180) { g = c; bl = x; }
  else if (hue < 240) { g = x; bl = c; }
  else if (hue < 300) { r = x; bl = c; }
  else { r = c; bl = x; }
  const toHex = (n) => Math.round((n + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(bl)}`;
}

export function renderInlineDelta(entry) {
  if (!entry || entry.previousState === null || entry.previousState === undefined) return '';
  if (entry.numericDelta && entry.numericDelta.delta !== 0) {
    const dir = entry.numericDelta.delta > 0 ? 'diff-up' : 'diff-down';
    const arrow = entry.numericDelta.delta > 0 ? '▲' : '▼';
    return `<span class="item-delta-pill ${dir}">${arrow} ${escapeHtml(formatSignedDelta(entry.numericDelta))}</span>`;
  }
  if (entry.state !== entry.previousState) {
    return `<span class="item-delta-pill diff-change">← ${escapeHtml(String(entry.previousState).slice(0, 24))}</span>`;
  }
  return '';
}

export function renderValueDiffHtml(item, prevEntry, currEntry) {
  if (!prevEntry || !currEntry) {
    return '<div class="mqtt-empty-box">Waiting for at least 2 state snapshots to compare differences.</div>';
  }

  const prevVal = String(prevEntry.state ?? '');
  const currVal = String(currEntry.state ?? '');
  const dt = currEntry.timestamp && prevEntry.timestamp
    ? formatDuration(currEntry.timestamp - prevEntry.timestamp)
    : '—';

  if (prevVal === currVal) {
    return `
      <div class="item-diff-identical">
        ✓ Value is identical (<code>${escapeHtml(currVal)}</code>) — Δt: ${escapeHtml(dt)}
      </div>
    `;
  }

  // 1. JSON String diff
  const prevJson = tryParseJson(prevVal);
  const currJson = tryParseJson(currVal);
  if (prevJson && currJson) {
    const diff = computeJsonDiff(prevJson, currJson);
    const rows = [];
    for (const r of diff.changed) {
      rows.push(`<div class="diff-row diff-del">- ${escapeHtml(r.key)}: ${escapeHtml(JSON.stringify(r.prev))}</div>`);
      rows.push(`<div class="diff-row diff-add">+ ${escapeHtml(r.key)}: ${escapeHtml(JSON.stringify(r.curr))}</div>`);
    }
    for (const r of diff.added) {
      rows.push(`<div class="diff-row diff-add">+ ${escapeHtml(r.key)}: ${escapeHtml(JSON.stringify(r.curr))}</div>`);
    }
    for (const r of diff.removed) {
      rows.push(`<div class="diff-row diff-del">- ${escapeHtml(r.key)}: ${escapeHtml(JSON.stringify(r.prev))}</div>`);
    }
    for (const r of diff.unchanged) {
      rows.push(`<div class="diff-row diff-unchanged">  ${escapeHtml(r.key)}: ${escapeHtml(JSON.stringify(r.curr))}</div>`);
    }
    return `
      <div class="item-diff-meta-bar">
        <span>JSON Delta: <strong>${diff.changed.length}</strong> changed, <strong>${diff.added.length}</strong> added, <strong>${diff.removed.length}</strong> removed</span>
        <span>Δt: <strong>${escapeHtml(dt)}</strong></span>
      </div>
      <div class="mqtt-diff-content">${rows.join('')}</div>
    `;
  }

  // 2. Color Item (HSB) diff
  const prevHsb = item && item.type === 'Color' ? parseHsb(prevVal) : null;
  const currHsb = item && item.type === 'Color' ? parseHsb(currVal) : null;
  if (prevHsb && currHsb) {
    const prevHex = hsbToHex(prevHsb.h, prevHsb.s, prevHsb.b);
    const currHex = hsbToHex(currHsb.h, currHsb.s, currHsb.b);
    return `
      <div class="item-diff-compare-grid">
        <div class="item-diff-card prev">
          <div class="item-diff-card-label">Previous</div>
          <div class="item-diff-swatch-row">
            <span class="item-diff-swatch" style="background: ${prevHex};"></span>
            <code>${escapeHtml(prevVal)}</code>
          </div>
        </div>
        <div class="item-diff-arrow">→</div>
        <div class="item-diff-card curr">
          <div class="item-diff-card-label">Current</div>
          <div class="item-diff-swatch-row">
            <span class="item-diff-swatch" style="background: ${currHex};"></span>
            <code>${escapeHtml(currVal)}</code>
          </div>
        </div>
      </div>
      <div class="item-diff-delta-row">
        <span class="portal-stat-badge-muted">ΔH: ${(currHsb.h - prevHsb.h).toFixed(0)}°</span>
        <span class="portal-stat-badge-muted">ΔS: ${(currHsb.s - prevHsb.s).toFixed(0)}%</span>
        <span class="portal-stat-badge-muted">ΔB: ${(currHsb.b - prevHsb.b).toFixed(0)}%</span>
        <span class="portal-stat-badge-muted">Δt: ${escapeHtml(dt)}</span>
      </div>
    `;
  }

  // 3. Numeric / Quantity / Dimmer / Rollershutter diff
  const numDelta = computeNumericDelta(prevVal, currVal);
  if (numDelta) {
    const dirClass = numDelta.delta > 0 ? 'diff-up' : numDelta.delta < 0 ? 'diff-down' : '';
    const arrow = numDelta.delta > 0 ? '▲' : numDelta.delta < 0 ? '▼' : '•';
    const pctStr = numDelta.pct !== null && Number.isFinite(numDelta.pct)
      ? ` (${numDelta.delta > 0 ? '+' : ''}${numDelta.pct.toFixed(2)}%)`
      : '';
    return `
      <div class="item-diff-compare-grid">
        <div class="item-diff-card prev">
          <div class="item-diff-card-label">Previous</div>
          <div class="item-diff-card-val">${escapeHtml(prevVal)}</div>
        </div>
        <div class="item-diff-arrow">→</div>
        <div class="item-diff-card curr">
          <div class="item-diff-card-label">Current</div>
          <div class="item-diff-card-val">${escapeHtml(currVal)}</div>
        </div>
      </div>
      <div class="item-diff-delta-row">
        <span class="item-delta-pill ${dirClass}" style="font-size: 0.85rem; padding: 0.3rem 0.7rem;">
          ${arrow} ${escapeHtml(formatSignedDelta(numDelta))}${escapeHtml(pctStr)}
        </span>
        <span class="portal-stat-badge-muted">Δt: ${escapeHtml(dt)}</span>
      </div>
    `;
  }

  // 4. Switch / Contact / String / DateTime / Generic state transition
  return `
    <div class="item-diff-compare-grid">
      <div class="item-diff-card prev">
        <div class="item-diff-card-label">Previous</div>
        <div class="item-diff-card-val">${escapeHtml(prevVal)}</div>
      </div>
      <div class="item-diff-arrow">→</div>
      <div class="item-diff-card curr">
        <div class="item-diff-card-label">Current</div>
        <div class="item-diff-card-val">${escapeHtml(currVal)}</div>
      </div>
    </div>
    <div class="item-diff-delta-row">
      <span class="portal-stat-badge-muted">Duration in previous state: ${escapeHtml(dt)}</span>
    </div>
  `;
}
