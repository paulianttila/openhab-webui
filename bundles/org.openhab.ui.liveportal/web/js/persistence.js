/**
 * openHAB Persistence Query & Data Analysis Helper
 */
const PersistenceHelper = {
  /**
   * Calculate ISO start timestamp based on relative range code
   */
  getStartTime(rangeCode) {
    const now = Date.now();
    const ms = this.getDurationMs(rangeCode);
    return new Date(now - ms).toISOString();
  },

  /**
   * Get duration in milliseconds for a preset range code
   */
  getDurationMs(rangeCode) {
    switch (rangeCode) {
      case '1h':
        return 1 * 3600 * 1000;
      case '6h':
        return 6 * 3600 * 1000;
      case '24h':
        return 24 * 3600 * 1000;
      case '7d':
        return 7 * 24 * 3600 * 1000;
      case '30d':
        return 30 * 24 * 3600 * 1000;
      default:
        return 24 * 3600 * 1000;
    }
  },

  /**
   * Format Date object to local YYYY-MM-DDTHH:mm string for datetime-local inputs
   */
  toDatetimeLocalString(date) {
    if (!date || isNaN(new Date(date).getTime())) return '';
    const d = new Date(date);
    const pad = n => String(n).padStart(2, '0');
    const YYYY = d.getFullYear();
    const MM = pad(d.getMonth() + 1);
    const DD = pad(d.getDate());
    const HH = pad(d.getHours());
    const mm = pad(d.getMinutes());
    return `${YYYY}-${MM}-${DD}T${HH}:${mm}`;
  },

  /**
   * Format human-readable time range label
   * e.g. "Last 24 Hours", "17 Oct 17:30 – 18 Oct 17:30", "18 Oct 09:00 – 17:30"
   */
  formatTimeRangeLabel(startTime, endTime, isLive = true, rangeCode = '24h') {
    if (!startTime || !endTime) return '--';

    if (isLive && rangeCode && rangeCode !== 'custom') {
      switch (rangeCode) {
        case '1h': return 'Last 1 Hour';
        case '6h': return 'Last 6 Hours';
        case '24h': return 'Last 24 Hours';
        case '7d': return 'Last 7 Days';
        case '30d': return 'Last 30 Days';
      }
    }

    const s = new Date(startTime);
    const e = new Date(endTime);
    if (isNaN(s.getTime()) || isNaN(e.getTime())) return '--';

    const pad = n => String(n).padStart(2, '0');
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    const sDate = `${s.getDate()} ${months[s.getMonth()]}`;
    const sTime = `${pad(s.getHours())}:${pad(s.getMinutes())}`;
    const eDate = `${e.getDate()} ${months[e.getMonth()]}`;
    const eTime = `${pad(e.getHours())}:${pad(e.getMinutes())}`;

    if (s.getFullYear() !== e.getFullYear()) {
      return `${sDate} ${s.getFullYear()} ${sTime} – ${eDate} ${e.getFullYear()} ${eTime}`;
    }

    if (sDate === eDate) {
      return `${sDate}, ${sTime} – ${eTime}`;
    }

    return `${sDate} ${sTime} – ${eDate} ${eTime}`;
  },

  /**
   * Parse numeric state from openHAB QuantityType or string state
   */
  parseNumericValue(stateStr) {
    if (stateStr === null || stateStr === undefined || stateStr === 'NULL' || stateStr === 'UNDEF') {
      return null;
    }
    // Handle binary states
    if (stateStr === 'ON' || stateStr === 'OPEN') return 1;
    if (stateStr === 'OFF' || stateStr === 'CLOSED') return 0;

    // Handle Quantity types (e.g. "21.5 °C", "120.45 m3", "450 W")
    const match = String(stateStr).match(/^([-+]?[0-9]*\.?[0-9]+)/);
    if (match) {
      const val = parseFloat(match[1]);
      return isNaN(val) ? null : val;
    }
    return null;
  },

  /**
   * Compute summary analytics (Min, Max, Avg, Current, Delta)
   */
  computeStats(dataPoints = []) {
    if (!dataPoints || dataPoints.length === 0) {
      return { count: 0, current: null, min: null, max: null, avg: null, delta: null };
    }

    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let validCount = 0;
    let firstVal = null;
    let lastVal = null;

    for (const pt of dataPoints) {
      const val = this.parseNumericValue(pt.state);
      if (val !== null) {
        if (firstVal === null) firstVal = val;
        lastVal = val;
        if (val < min) min = val;
        if (val > max) max = val;
        sum += val;
        validCount++;
      }
    }

    if (validCount === 0) {
      return { count: 0, current: null, min: null, max: null, avg: null, delta: null };
    }

    return {
      count: dataPoints.length,
      current: lastVal,
      min: Math.round(min * 100) / 100,
      max: Math.round(max * 100) / 100,
      avg: Math.round((sum / validCount) * 100) / 100,
      delta: firstVal !== null && lastVal !== null ? Math.round((lastVal - firstVal) * 100) / 100 : null
    };
  },

  /**
   * Trigger CSV download of historical series
   */
  exportCsv(itemName, dataPoints = []) {
    const rows = [['Timestamp (ISO)', 'Local Time', 'Raw State', 'Numeric Value']];

    for (const pt of dataPoints) {
      const date = new Date(pt.time);
      const numVal = this.parseNumericValue(pt.state);
      rows.push([
        date.toISOString(),
        date.toLocaleString(),
        `"${String(pt.state).replace(/"/g, '""')}"`,
        numVal !== null ? numVal : ''
      ]);
    }

    const csvContent = rows.map(r => r.join(',')).join('\n');
    this._downloadBlob(csvContent, `${itemName}_persistence_${Date.now()}.csv`, 'text/csv');
  },

  /**
   * Trigger JSON download of historical series
   */
  exportJson(itemName, data = {}) {
    const jsonStr = JSON.stringify(data, null, 2);
    this._downloadBlob(jsonStr, `${itemName}_persistence_${Date.now()}.json`, 'application/json');
  },

  _downloadBlob(content, filename, contentType) {
    const blob = new Blob([content], { type: contentType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
};

window.PersistenceHelper = PersistenceHelper;
