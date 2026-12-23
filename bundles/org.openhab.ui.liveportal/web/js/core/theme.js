/**
 * Main UI Theme Synchronization
 *
 * Reads openHAB Main UI's shared localStorage keys (`openhab.ui:theme.dark`, `openhab.ui:theme.bars`)
 * and keeps Live Portal's CSS design tokens synchronized live across tabs.
 */

const KEY_DARK = 'openhab.ui:theme.dark';
const KEY_BARS = 'openhab.ui:theme.bars';
const KEY_PRESET = 'openhab.liveportal:theme';

let defaultPreset = 'openhab';
let mediaQuery = null;

function resolveColorScheme() {
  const stored = (typeof localStorage !== 'undefined' && localStorage.getItem(KEY_DARK)) || 'auto';
  if (stored === 'dark' || stored === 'light') {
    return stored;
  }
  if (mediaQuery) {
    return mediaQuery.matches ? 'dark' : 'light';
  }
  return 'dark';
}

function resolveBars() {
  const stored = (typeof localStorage !== 'undefined' && localStorage.getItem(KEY_BARS)) || 'light';
  return stored === 'filled' ? 'filled' : 'light';
}

function resolvePreset() {
  const override = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY_PRESET) : null;
  if (override === 'openhab' || override === 'midnight') {
    return override;
  }
  return defaultPreset === 'midnight' ? 'midnight' : 'openhab';
}

export const Theme = {
  init(serverDefaultTheme = 'openhab') {
    defaultPreset = serverDefaultTheme || 'openhab';
    if (typeof window !== 'undefined' && window.matchMedia) {
      mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      mediaQuery.addEventListener('change', () => this.apply());
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (e) => {
        if (e.key === KEY_DARK || e.key === KEY_BARS || e.key === KEY_PRESET) {
          this.apply();
        }
      });
    }
    this.apply();
  },

  setPreset(preset) {
    if (preset === 'openhab' || preset === 'midnight') {
      localStorage.setItem(KEY_PRESET, preset);
    } else {
      localStorage.removeItem(KEY_PRESET);
    }
    this.apply();
  },

  getPreset() {
    return resolvePreset();
  },

  apply() {
    if (typeof document === 'undefined') return;
    const preset = resolvePreset();
    const scheme = preset === 'midnight' ? 'dark' : resolveColorScheme();
    const bars = preset === 'midnight' ? 'light' : resolveBars();

    const root = document.documentElement;
    root.setAttribute('data-theme', preset);
    root.setAttribute('data-color-scheme', scheme);
    root.setAttribute('data-bars', bars);

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      if (preset === 'midnight') {
        metaTheme.setAttribute('content', '#0a0e17');
      } else if (bars === 'filled') {
        metaTheme.setAttribute('content', '#e64a19');
      } else {
        metaTheme.setAttribute('content', scheme === 'dark' ? '#1c1c1d' : '#f7f7f8');
      }
    }
  }
};

export default Theme;
