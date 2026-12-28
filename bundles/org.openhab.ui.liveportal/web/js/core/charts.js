/**
 * Shared Chart.js theme-aware helpers for Persistence Explorer,
 * MQTT Monitor, and Items Explorer.
 */

export const CHART_COLOR_PALETTE = [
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

export function getChartThemeColors() {
  const styles = getComputedStyle(document.documentElement);
  const read = (prop, fallback) => styles.getPropertyValue(prop).trim() || fallback;
  return {
    accent: read('--accent-cyan', read('--accent', '#06b6d4')),
    textMain: read('--text-main', '#f3f4f6'),
    textMuted: read('--text-muted', '#6b7280'),
    bgCard: read('--bg-card', '#161e2e'),
    borderColor: read('--border-color', 'rgba(255, 255, 255, 0.1)')
  };
}

export function destroyChart(chartInstance) {
  if (chartInstance && typeof chartInstance.destroy === 'function') {
    chartInstance.destroy();
  }
  return null;
}

export function createGradientFill(ctx, hexOrCssColor, height = 320, topAlpha = 0.35) {
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  const m = String(hexOrCssColor).trim().match(/^#([0-9a-f]{6})$/i);
  if (m) {
    const r = parseInt(m[1].slice(0, 2), 16);
    const g = parseInt(m[1].slice(2, 4), 16);
    const b = parseInt(m[1].slice(4, 6), 16);
    gradient.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${topAlpha})`);
    gradient.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
  } else {
    gradient.addColorStop(0, 'rgba(6, 182, 212, 0.35)');
    gradient.addColorStop(1, 'rgba(6, 182, 212, 0)');
  }
  return gradient;
}

export function createLineChart(canvas, {
  labels,
  datasets,
  showLegend = false,
  animation = undefined,
  tooltipCallbacks = undefined
}) {
  const ChartCtor = window.Chart;
  if (!canvas || typeof ChartCtor === 'undefined') return null;

  const theme = getChartThemeColors();
  const ctx = canvas.getContext('2d');

  const tooltip = {
    backgroundColor: theme.bgCard,
    titleColor: theme.textMain,
    bodyColor: theme.accent,
    borderColor: theme.borderColor,
    borderWidth: 1,
    padding: 10,
    displayColors: showLegend
  };
  if (tooltipCallbacks) {
    tooltip.callbacks = tooltipCallbacks;
  }

  const options = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: showLegend
        ? {
            display: true,
            position: 'top',
            labels: {
              color: theme.textMuted,
              font: { family: 'Inter, sans-serif', size: 12 },
              usePointStyle: true,
              boxWidth: 8
            }
          }
        : { display: false },
      tooltip
    },
    scales: {
      x: {
        grid: { color: theme.borderColor },
        ticks: { color: theme.textMuted, maxTicksLimit: 8 }
      },
      y: {
        grid: { color: theme.borderColor },
        ticks: { color: theme.textMuted }
      }
    }
  };
  if (animation !== undefined) {
    options.animation = animation;
  }

  return new ChartCtor(ctx, {
    type: 'line',
    data: { labels, datasets },
    options
  });
}

export function createSingleSeriesChart(canvas, {
  label,
  labels,
  values,
  fill = true,
  tension = 0.25,
  animation = undefined,
  pointRadius = undefined,
  tooltipCallbacks = undefined
}) {
  if (!canvas || typeof window.Chart === 'undefined') return null;
  const theme = getChartThemeColors();
  const ctx = canvas.getContext('2d');
  const computedPointRadius = pointRadius !== undefined ? pointRadius : (values.length > 50 ? 0 : 3);

  return createLineChart(canvas, {
    labels,
    datasets: [{
      label,
      data: values,
      borderColor: theme.accent,
      borderWidth: 2,
      backgroundColor: fill ? createGradientFill(ctx, theme.accent) : 'transparent',
      fill,
      tension,
      pointRadius: computedPointRadius,
      pointHoverRadius: 6,
      pointBackgroundColor: theme.accent
    }],
    showLegend: false,
    animation,
    tooltipCallbacks
  });
}
