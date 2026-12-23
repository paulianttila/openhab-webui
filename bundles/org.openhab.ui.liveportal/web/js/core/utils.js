/**
 * openHAB Web App - Shared Utility Helpers
 */

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatTime(timestamp) {
  if (!timestamp) return '';
  const d = new Date(timestamp);
  if (isNaN(d.getTime())) return '';
  return d.toTimeString().split(' ')[0];
}

/**
 * Format timestamp as 'yyyy.mm.dd hh:mm:ss'
 * @param {number|string|Date} timestamp
 * @returns {string} Formatted timestamp string or '—' if empty/invalid
 */
export function formatTimestamp(timestamp) {
  if (!timestamp) return '—';
  const d = new Date(timestamp);
  if (isNaN(d.getTime())) return '—';
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const seconds = String(d.getSeconds()).padStart(2, '0');
  return `${year}.${month}.${day} ${hours}:${minutes}:${seconds}`;
}

export function downloadFile(filename, content, mimeType = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Remove bracket formatting pattern from label (e.g. "Saunan lämpötila [%.1f °C]" -> "Saunan lämpötila")
 */
export function cleanItemLabel(label) {
  if (!label) return '';
  return String(label).replace(/\s*\[.*?\]$/, '').trim();
}

/**
 * Check if an item is an Image type item
 */
export function isImageItem(item) {
  if (!item) return false;
  const type = String(item.type || '');
  return type === 'Image' || type.startsWith('Image');
}

/**
 * Check if an item behaves as a Switch (Switch or Group:Switch)
 */
export function isItemSwitch(item) {
  if (!item) return false;
  const type = String(item.type || '');
  const groupType = String(item.groupType || '');
  return type === 'Switch' || groupType === 'Switch' || type.startsWith('Group:Switch') || (type.startsWith('Group') && (type.includes('Switch') || groupType === 'Switch'));
}

/**
 * Check if an item behaves as a Dimmer (Dimmer or Group:Dimmer)
 */
export function isItemDimmer(item) {
  if (!item) return false;
  const type = String(item.type || '');
  const groupType = String(item.groupType || '');
  return type.startsWith('Dimmer') || groupType === 'Dimmer' || type.startsWith('Group:Dimmer');
}

/**
 * Check if an item behaves as a Color item (Color or Group:Color)
 */
export function isItemColor(item) {
  if (!item) return false;
  const type = String(item.type || '');
  const groupType = String(item.groupType || '');
  return type.startsWith('Color') || groupType === 'Color' || type.startsWith('Group:Color');
}

/**
 * Check if an item behaves as a Rollershutter (Rollershutter or Group:Rollershutter)
 */
export function isItemRollershutter(item) {
  if (!item) return false;
  const type = String(item.type || '');
  const groupType = String(item.groupType || '');
  return type.startsWith('Rollershutter') || groupType === 'Rollershutter' || type.startsWith('Group:Rollershutter');
}

/**
 * Determine if an item is logically ON across Switch, Dimmer, Color, and Groups
 */
export function isItemOn(item) {
  if (!item || item.state === undefined || item.state === null) return false;
  const s = String(item.state).trim();
  if (s === 'ON') return true;
  if (s === 'OFF') return false;
  if (isItemDimmer(item)) {
    const val = parseFloat(s);
    return !isNaN(val) && val > 0;
  }
  if (isItemColor(item)) {
    if (s.includes(',')) {
      const parts = s.split(',');
      const brightness = parseFloat(parts[2]);
      return !isNaN(brightness) && brightness > 0;
    }
    const val = parseFloat(s);
    return !isNaN(val) && val > 0;
  }
  return false;
}

/**
 * Extract integer brightness percentage (0-100) for Dimmer and Color items
 */
export function getItemBrightness(item) {
  if (!item || item.state === undefined || item.state === null) return 0;
  const s = String(item.state).trim();
  if (s === 'ON') return 100;
  if (s === 'OFF') return 0;
  if (s.includes(',')) {
    const parts = s.split(',');
    return parseInt(parts[2], 10) || 0;
  }
  return parseInt(s, 10) || 0;
}

/**
 * Return a valid data:image/... URI from an openHAB image state (data URI or raw base64)
 */
export function getImageDataUri(state) {
  if (!state || state === 'NULL' || state === 'UNDEF') return null;
  const s = String(state).trim();
  if (!s) return null;
  if (s.startsWith('data:image/')) return s;
  if (s.startsWith('data:')) return s;

  // Detect image type from magic base64 prefixes
  if (s.startsWith('/9j/')) return `data:image/jpeg;base64,${s}`;
  if (s.startsWith('iVBORw')) return `data:image/png;base64,${s}`;
  if (s.startsWith('R0lGOD')) return `data:image/gif;base64,${s}`;
  if (s.startsWith('PHN2Zw') || s.startsWith('PD94bW')) return `data:image/svg+xml;base64,${s}`;
  if (s.startsWith('UklGR')) return `data:image/webp;base64,${s}`;

  return `data:image/jpeg;base64,${s}`;
}

/**
 * Format openHAB item state according to item's label/stateDescription pattern
 * e.g. "21.5342345" with pattern "%.1f °C" -> "21.5 °C"
 */
export function formatItemState(item, useFormatted = true) {
  if (!item) return 'NULL';
  const rawState = item.state !== undefined && item.state !== null ? String(item.state) : 'NULL';

  if (!useFormatted) {
    return rawState;
  }

  // If item is uninitialized or invalid, keep raw representation
  if (rawState === 'NULL' || rawState === 'UNDEF') {
    return rawState;
  }

  // If item is an Image item, display indicator text instead of megabytes of base64
  if (isImageItem(item)) {
    return '🖼️ Image';
  }

  // 1. If transformedState was provided by openHAB (e.g. MAP transformations), use it
  if (item.transformedState && item.transformedState.trim()) {
    return item.transformedState;
  }

  // 2. Discover pattern: either in stateDescription.pattern or inside item.label e.g. "Sauna [%.1f °C]"
  let pattern = item.stateDescription?.pattern || null;
  if (!pattern && item.label && item.label.includes('[')) {
    const m = item.label.match(/\[(.*?)\]/);
    if (m) pattern = m[1];
  }

  if (!pattern) {
    // If no pattern specified, clean up floating points if item is a Number
    if (item.type && item.type.startsWith('Number')) {
      const match = rawState.match(/^([-+]?[0-9]*\.?[0-9]+)\s*(.*)$/);
      if (match) {
        const val = parseFloat(match[1]);
        const unit = match[2];
        if (!isNaN(val)) {
          const formattedNum = Number.isInteger(val) ? val.toString() : val.toFixed(2).replace(/\.?0+$/, '');
          return unit ? `${formattedNum} ${unit}` : formattedNum;
        }
      }
    }
    return rawState;
  }

  // If pattern is a server-side transformation (e.g. MAP(...):%s, JS(...):%s, JSONPATH(...):%s)
  // and openHAB did not provide a transformedState (e.g. because openHAB strips transformedState
  // when state == transformedState, or service is server-side only), do not evaluate the pattern
  // locally as a raw string format (%s). Return rawState.
  if (/^[A-Za-z0-9_-]+\(.*?\):/.test(pattern)) {
    return rawState;
  }

  // Handle %unit% placeholder if present
  let rawUnit = '';
  const unitMatch = rawState.match(/^[-+]?[0-9]*\.?[0-9]+\s+(.+)$/);
  if (unitMatch) rawUnit = unitMatch[1];
  pattern = pattern.replace(/%unit%/g, rawUnit || '');

  // 3. Format Date/Time patterns (e.g. %1$tH:%1$tM or %1$td.%1$tm.%1$tY)
  if (pattern.includes('%1$t') || item.type === 'DateTime') {
    const d = new Date(rawState);
    if (!isNaN(d.getTime())) {
      const pad = (n) => String(n).padStart(2, '0');
      return pattern
        .replace(/%1\$tH/g, pad(d.getHours()))
        .replace(/%1\$tM/g, pad(d.getMinutes()))
        .replace(/%1\$tS/g, pad(d.getSeconds()))
        .replace(/%1\$td/g, pad(d.getDate()))
        .replace(/%1\$tm/g, pad(d.getMonth() + 1))
        .replace(/%1\$tY/g, String(d.getFullYear()))
        .replace(/%1\$ty/g, String(d.getFullYear()).slice(-2))
        .replace(/%1\$tA/g, d.toLocaleDateString(undefined, { weekday: 'long' }))
        .replace(/%1\$tB/g, d.toLocaleDateString(undefined, { month: 'long' }));
    }
  }

  // 4. Format Numeric Patterns (e.g. %.2f kWh, %.1f °C, %d %%)
  const numMatch = rawState.match(/^([-+]?[0-9]*\.?[0-9]+)/);
  if (numMatch) {
    const num = parseFloat(numMatch[1]);
    if (!isNaN(num)) {
      // Check for float format: %.Nf or %f
      const floatPatternMatch = pattern.match(/%(?:\.([0-9]+))?f/);
      if (floatPatternMatch) {
        const decimals = floatPatternMatch[1] !== undefined ? parseInt(floatPatternMatch[1], 10) : 2;
        const formattedNum = num.toFixed(decimals);
        return pattern.replace(/%(?:\.[0-9]+)?f/, formattedNum).replace(/%%/g, '%');
      }

      // Check for integer format: %d
      if (pattern.includes('%d')) {
        const formattedNum = Math.round(num).toString();
        return pattern.replace(/%d/, formattedNum).replace(/%%/g, '%');
      }
    }
  }

  // 5. String format (%s)
  if (pattern.includes('%s')) {
    return pattern.replace(/%s/, rawState).replace(/%%/g, '%');
  }

  return rawState;
}

/**
 * Curated color presets for Color items (HSB and Hex)
 */
export const COLOR_PRESETS = [
  { name: 'Warm White', hsb: '36,40,100', hex: '#ffe6cc' },
  { name: 'Soft White', hsb: '45,20,100', hex: '#fff4e6' },
  { name: 'Cool Daylight', hsb: '210,15,100', hex: '#e6f2ff' },
  { name: 'Red', hsb: '0,100,100', hex: '#ff0000' },
  { name: 'Orange', hsb: '30,100,100', hex: '#ff8000' },
  { name: 'Amber', hsb: '45,100,100', hex: '#ffbf00' },
  { name: 'Green', hsb: '120,100,100', hex: '#00ff00' },
  { name: 'Cyan', hsb: '180,100,100', hex: '#00ffff' },
  { name: 'Blue', hsb: '240,100,100', hex: '#0000ff' },
  { name: 'Purple', hsb: '280,100,100', hex: '#aa00ff' },
  { name: 'Magenta', hsb: '300,100,100', hex: '#ff00ff' },
  { name: 'Night Red', hsb: '0,100,20', hex: '#330000' }
];

/**
 * Convert RGB Hex string (#rrggbb) to openHAB HSB string ("hue,sat,bright")
 */
export function rgbHexToHsb(hex, overrideBrightness = null) {
  if (!hex || typeof hex !== 'string') return '0,0,100';
  const cleanHex = hex.replace(/^#/, '');
  if (cleanHex.length !== 6) return '0,0,100';

  const r = parseInt(cleanHex.slice(0, 2), 16) / 255;
  const g = parseInt(cleanHex.slice(2, 4), 16) / 255;
  const b = parseInt(cleanHex.slice(4, 6), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;

  let h = 0;
  if (delta !== 0) {
    if (max === r) {
      h = ((g - b) / delta) % 6;
    } else if (max === g) {
      h = (b - r) / delta + 2;
    } else {
      h = (r - g) / delta + 4;
    }
    h = Math.round(h * 60);
    if (h < 0) h += 360;
  }

  const s = max === 0 ? 0 : Math.round((delta / max) * 100);
  const v = overrideBrightness !== null && overrideBrightness !== undefined
    ? Math.max(0, Math.min(100, Math.round(overrideBrightness)))
    : Math.round(max * 100);

  return `${h},${s},${v}`;
}

/**
 * Convert openHAB HSB string ("hue,sat,bright") to RGB Hex string (#rrggbb)
 */
export function hsbToRgbHex(hsbStr) {
  if (!hsbStr || typeof hsbStr !== 'string') return '#ffffff';
  const parts = hsbStr.split(',').map(p => parseFloat(p.trim()));
  if (parts.length < 3 || parts.some(isNaN)) return '#ffffff';

  const h = Math.max(0, Math.min(360, parts[0]));
  const s = Math.max(0, Math.min(100, parts[1])) / 100;
  const v = Math.max(0, Math.min(100, parts[2])) / 100;

  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;

  let rPrime = 0, gPrime = 0, bPrime = 0;
  if (h >= 0 && h < 60) {
    rPrime = c; gPrime = x; bPrime = 0;
  } else if (h >= 60 && h < 120) {
    rPrime = x; gPrime = c; bPrime = 0;
  } else if (h >= 120 && h < 180) {
    rPrime = 0; gPrime = c; bPrime = x;
  } else if (h >= 180 && h < 240) {
    rPrime = 0; gPrime = x; bPrime = c;
  } else if (h >= 240 && h < 300) {
    rPrime = x; gPrime = 0; bPrime = c;
  } else {
    rPrime = c; gPrime = 0; bPrime = x;
  }

  const r = Math.round((rPrime + m) * 255);
  const g = Math.round((gPrime + m) * 255);
  const b = Math.round((bPrime + m) * 255);

  const toHex = (n) => n.toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Extract Unit of Measurement (UoM) for an item
 * Checks explicit unit, current state string, stateDescription.pattern, label, and type dimension
 * @param {object} item
 * @param {object} [detailedItem]
 * @returns {string} Detected unit or empty string
 */
export function getItemUnit(item, detailedItem = null) {
  if (!item) return '';
  const source = detailedItem || item;

  // 1. Explicit unit property (openHAB 4/5 REST metadata)
  if (source.unit && typeof source.unit === 'string' && source.unit.trim()) {
    return source.unit.trim();
  }
  if (item.unit && typeof item.unit === 'string' && item.unit.trim()) {
    return item.unit.trim();
  }

  // 2. Unit from current state string (e.g. "563 W/m²", "21.5 °C", "1013 hPa")
  const stateStr = String(item.state || '').trim();
  if (stateStr && stateStr !== 'NULL' && stateStr !== 'UNDEF') {
    const matchState = stateStr.match(/^[-+]?[0-9]*\.?[0-9]+\s+(.+)$/);
    if (matchState && matchState[1]) {
      return matchState[1].trim();
    }
  }

  // 3. Unit from stateDescription.pattern (e.g. "%.1f W/m²", "%.1f °C", "%.2f kWh")
  const pattern = source.stateDescription?.pattern || item.stateDescription?.pattern || '';
  if (pattern && !/^[A-Za-z0-9_-]+\(.*?\):/.test(pattern)) {
    const m = pattern.match(/%[0-9.]*[df]\s*([^\s\]%]+)/);
    if (m && m[1] && m[1] !== '%unit%') {
      return m[1].trim();
    }
  }

  // 4. Unit from label pattern e.g. "Lämpötila [%.1f °C]"
  const label = item.label || '';
  if (label.includes('[')) {
    const mLabel = label.match(/\[%[0-9.]*[df]\s*([^\s\]%]+)\]/);
    if (mLabel && mLabel[1] && mLabel[1] !== '%unit%') {
      return mLabel[1].trim();
    }
  }

  // 5. Fallback based on openHAB standard dimension (Number:<Dimension>)
  const type = String(item.type || '');
  const groupType = String(item.groupType || '');
  const effectiveType = (groupType && groupType !== 'None')
    ? groupType
    : (type.startsWith('Group:') ? type.slice(6).split(':')[0] : type);

  if (effectiveType.startsWith('Number:')) {
    const dimension = effectiveType.split(':')[1];
    const dimensionUnits = {
      Intensity: 'W/m²',
      Temperature: '°C',
      Pressure: 'hPa',
      Power: 'W',
      Energy: 'kWh',
      ElectricPotential: 'V',
      ElectricCurrent: 'A',
      Speed: 'm/s',
      Angle: '°',
      Illuminance: 'lx',
      Dimensionless: '%',
      ArealDensity: 'DU',
      Length: 'm'
    };
    if (dimension && dimensionUnits[dimension]) {
      return dimensionUnits[dimension];
    }
  }

  return '';
}

/**
 * Get valid Command options for an item (POST /rest/items/{name})
 */
export function getItemCommandOptions(item, detailedItem = null) {
  const optionsMap = new Map();
  const add = (val, lbl) => {
    if (val === undefined || val === null) return;
    const str = String(val).trim();
    if (!str || optionsMap.has(str)) return;
    optionsMap.set(str, lbl || str);
  };

  const source = detailedItem || item;
  if (source.commandDescription && Array.isArray(source.commandDescription.commandOptions)) {
    source.commandDescription.commandOptions.forEach(opt => add(opt.command, opt.label));
  }

  const type = String(item.type || '');
  const groupType = String(item.groupType || '');
  const effectiveType = (groupType && groupType !== 'None')
    ? groupType
    : (type.startsWith('Group:') ? type.slice(6).split(':')[0] : type);

  if (isItemSwitch(item) || effectiveType === 'Switch') {
    add('ON', 'ON');
    add('OFF', 'OFF');
  } else if (isItemDimmer(item) || effectiveType.startsWith('Dimmer')) {
    ['ON', 'OFF', 'INCREASE', 'DECREASE'].forEach(v => add(v, v));
    ['0', '25', '50', '75', '100'].forEach(v => add(v, `${v}%`));
  } else if (isItemColor(item) || effectiveType.startsWith('Color')) {
    ['ON', 'OFF', 'INCREASE', 'DECREASE'].forEach(v => add(v, v));
    ['0', '50', '100'].forEach(v => add(v, `${v}%`));
  } else if (isItemRollershutter(item) || effectiveType.startsWith('Rollershutter')) {
    ['UP', 'STOP', 'DOWN', 'MOVE'].forEach(v => add(v, v));
    add('0', '0% (Open)');
    add('100', '100% (Closed)');
  } else if (effectiveType.startsWith('Player')) {
    ['PLAY', 'PAUSE', 'NEXT', 'PREVIOUS', 'FASTFORWARD', 'REWIND'].forEach(v => add(v, v));
  } else if (effectiveType.startsWith('DateTime')) {
    add(new Date().toISOString(), 'NOW (ISO)');
  } else if (effectiveType.startsWith('Number')) {
    if (optionsMap.size === 0) {
      const unit = getItemUnit(item, detailedItem);
      if (unit === 'W/m²') {
        ['0', '100', '500', '1000'].forEach(v => add(`${v} ${unit}`, `${v} ${unit}`));
      } else if (unit === '°C') {
        ['18', '20', '21', '22'].forEach(v => add(`${v} ${unit}`, `${v} ${unit}`));
      } else if (unit) {
        ['0', '1', '10', '100'].forEach(v => add(`${v} ${unit}`, `${v} ${unit}`));
      } else {
        ['0', '1', '10', '100'].forEach(v => add(v, v));
      }
    }
  } else if (type === 'Group' || effectiveType === 'Group') {
    add('ON', 'ON');
    add('OFF', 'OFF');
  }

  // Refresh command is universally supported by openHAB hardware bindings
  add('REFRESH', 'REFRESH');

  return Array.from(optionsMap.entries()).map(([value, label]) => ({ value, label }));
}

/**
 * Get valid State options for an item (PUT /rest/items/{name}/state)
 * Strictly excludes command-only actions (INCREASE, DECREASE, STOP, MOVE, NEXT, PREVIOUS, REFRESH)
 */
export function getItemStateOptions(item, detailedItem = null) {
  const optionsMap = new Map();
  const add = (val, lbl) => {
    if (val === undefined || val === null) return;
    const str = String(val).trim();
    if (!str || optionsMap.has(str)) return;
    optionsMap.set(str, lbl || str);
  };

  const source = detailedItem || item;
  if (source.stateDescription && Array.isArray(source.stateDescription.options)) {
    source.stateDescription.options.forEach(opt => add(opt.value, opt.label));
  }

  const type = String(item.type || '');
  const groupType = String(item.groupType || '');
  const effectiveType = (groupType && groupType !== 'None')
    ? groupType
    : (type.startsWith('Group:') ? type.slice(6).split(':')[0] : type);

  if (isItemSwitch(item) || effectiveType === 'Switch') {
    add('ON', 'ON');
    add('OFF', 'OFF');
  } else if (effectiveType.startsWith('Contact')) {
    add('OPEN', 'OPEN');
    add('CLOSED', 'CLOSED');
  } else if (isItemDimmer(item) || effectiveType.startsWith('Dimmer')) {
    ['0', '25', '50', '75', '100'].forEach(v => add(v, `${v}%`));
    add('ON', 'ON');
    add('OFF', 'OFF');
  } else if (isItemColor(item) || effectiveType.startsWith('Color')) {
    ['0,0,100', '0,0,0'].forEach(v => add(v, v));
    ['0', '50', '100'].forEach(v => add(v, `${v}%`));
    add('ON', 'ON');
    add('OFF', 'OFF');
  } else if (isItemRollershutter(item) || effectiveType.startsWith('Rollershutter')) {
    add('0', '0% (Open)');
    add('25', '25%');
    add('50', '50%');
    add('75', '75%');
    add('100', '100% (Closed)');
    add('UP', 'UP');
    add('DOWN', 'DOWN');
  } else if (effectiveType.startsWith('Player')) {
    ['PLAY', 'PAUSE'].forEach(v => add(v, v));
  } else if (effectiveType.startsWith('DateTime')) {
    add(new Date().toISOString(), 'NOW (ISO)');
  } else if (effectiveType.startsWith('Number')) {
    if (optionsMap.size === 0) {
      const unit = getItemUnit(item, detailedItem);
      if (unit === 'W/m²') {
        ['0', '100', '500', '1000'].forEach(v => add(`${v} ${unit}`, `${v} ${unit}`));
      } else if (unit === '°C') {
        ['18', '20', '21', '22'].forEach(v => add(`${v} ${unit}`, `${v} ${unit}`));
      } else if (unit) {
        ['0', '1', '10', '100'].forEach(v => add(`${v} ${unit}`, `${v} ${unit}`));
      } else {
        ['0', '1', '10', '100'].forEach(v => add(v, v));
      }
    }
  } else if (type === 'Group' || effectiveType === 'Group') {
    add('NULL', 'NULL');
    add('UNDEF', 'UNDEF');
  }

  // Common openHAB uninitialized/offline state representations
  add('NULL', 'NULL');
  add('UNDEF', 'UNDEF');

  return Array.from(optionsMap.entries()).map(([value, label]) => ({ value, label }));
}

/**
 * Format bytes into human-readable string (B, KB, MB)
 */
export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || isNaN(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Estimate memory footprint in bytes for a live SSE event object
 */
export function estimateEventBytes(event) {
  if (!event) return 0;
  const strLen = (s) => (s ? String(s).length * 2 : 0);
  return strLen(event.type) + strLen(event.itemName) + strLen(event.state) + strLen(event.oldState) + 48;
}

/**
 * Estimate memory footprint in bytes for a log entry object
 */
export function estimateLogBytes(entry) {
  if (!entry) return 0;
  const strLen = (s) => (s ? String(s).length * 2 : 0);
  return strLen(entry.timestamp) + strLen(entry.level) + strLen(entry.logger) + strLen(entry.message) + 56;
}

/**
 * Safely query current tab JS Heap memory if supported by browser (e.g. Chrome/Edge)
 */
export function getTabHeapMemory() {
  if (typeof window !== 'undefined' && window.performance && window.performance.memory) {
    return window.performance.memory.usedJSHeapSize;
  }
  return null;
}

// ==========================================================================
// Accessibility & Dialog Focus Trapping (WCAG 2.1 AA)
// ==========================================================================

const activeTraps = new WeakMap();

/**
 * Traps Tab and Shift+Tab key navigation inside a modal dialog
 * @param {HTMLElement} modalEl - Overlay or dialog container
 * @returns {Function} cleanup function to remove trap
 */
export function trapModalFocus(modalEl) {
  if (!modalEl) return () => {};
  releaseModalFocus(modalEl);

  const focusableSelector = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const previouslyFocused = typeof document !== 'undefined' ? document.activeElement : null;

  const handleKeyDown = (e) => {
    if (e.key !== 'Tab') return;
    const focusable = Array.from(modalEl.querySelectorAll(focusableSelector)).filter(el => {
      return el.offsetWidth > 0 || el.offsetHeight > 0 || (typeof el.getClientRects === 'function' && el.getClientRects().length > 0);
    });
    if (focusable.length === 0) {
      e.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (e.shiftKey) {
      if (document.activeElement === first || !modalEl.contains(document.activeElement)) {
        e.preventDefault();
        last.focus();
      }
    } else {
      if (document.activeElement === last || !modalEl.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  modalEl.addEventListener('keydown', handleKeyDown);
  activeTraps.set(modalEl, { handleKeyDown, previouslyFocused });

  return () => releaseModalFocus(modalEl);
}

/**
 * Removes keyboard focus trap and restores focus to previously active element
 */
export function releaseModalFocus(modalEl) {
  if (!modalEl || !activeTraps.has(modalEl)) return;
  const { handleKeyDown, previouslyFocused } = activeTraps.get(modalEl);
  modalEl.removeEventListener('keydown', handleKeyDown);
  activeTraps.delete(modalEl);
  if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
    try {
      previouslyFocused.focus();
    } catch {}
  }
}


