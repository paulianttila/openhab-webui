/**
 * Native openHAB OAuth2 PKCE Authentication & Wall-Clock Token Refresh
 *
 * - Works on both HTTPS and plain HTTP LAN installs (pure-JS SHA-256 fallback when crypto.subtle is unavailable)
 * - Uses isolated localStorage keys (`openhab.liveportal:*`) so Main UI sessions are never disturbed
 * - Supports reverse-proxy subpaths and `X-OPENHAB-AUTH-HEADER` / `X-OPENHAB-TOKEN`
 */

const STORAGE_REFRESH_TOKEN = 'openhab.liveportal:refreshToken';
const STORAGE_CODE_VERIFIER = 'openhab.liveportal:codeVerifier';
const STORAGE_AUTH_STATE = 'openhab.liveportal:authState';
const TOKEN_CHECK_INTERVAL_MS = 10_000;
const REFRESH_AT_LIFETIME_SHARE = 0.95;

let accessToken = null;
let currentUser = null;
let refreshDueTime = null;
let checkTimer = null;
let isRefreshing = false;
const listeners = new Set();

export function deriveBaseUrl() {
  if (typeof window === 'undefined' || !window.location) return '';
  const path = window.location.pathname || '';
  const idx = path.indexOf('/liveportal');
  if (idx > 0) {
    return path.slice(0, idx).replace(/\/+$/, '');
  }
  return '';
}

function getRedirectUri() {
  const base = deriveBaseUrl();
  return `${window.location.origin}${base}/liveportal/index.html`;
}

function getClientId() {
  return getRedirectUri();
}

export function usesCustomAuthHeader() {
  return typeof document !== 'undefined' && document.cookie.includes('X-OPENHAB-AUTH-HEADER');
}

function notifyListeners() {
  const state = { authenticated: Boolean(accessToken), user: currentUser };
  for (const cb of listeners) {
    try {
      cb(state);
    } catch (e) {
      console.error('Auth listener error:', e);
    }
  }
}

function base64UrlEncode(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generateRandomString(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteLength; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return base64UrlEncode(bytes);
}

/**
 * Pure-JS SHA-256 fallback for plain HTTP LAN contexts where window.crypto.subtle is undefined.
 */
function sha256PureJs(ascii) {
  const utf8 = new TextEncoder().encode(ascii);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);
  let H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ]);
  const bitLen = utf8.length * 8;
  const paddedLen = Math.ceil((utf8.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(utf8);
  padded[utf8.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);

  const W = new Uint32Array(64);
  const rotr = (n, x) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(7, W[i - 15]) ^ rotr(18, W[i - 15]) ^ (W[i - 15] >>> 3);
      const s1 = rotr(17, W[i - 2]) ^ rotr(19, W[i - 2]) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, H[i], false);
  return out;
}

async function computeS256Challenge(verifier) {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    const data = new TextEncoder().encode(verifier);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return base64UrlEncode(new Uint8Array(digest));
  }
  return base64UrlEncode(sha256PureJs(verifier));
}

function scheduleRefresh(expiresInSeconds) {
  const secs = Number(expiresInSeconds) || 3600;
  refreshDueTime = Date.now() + secs * 1000 * REFRESH_AT_LIFETIME_SHARE;
  if (!checkTimer) {
    checkTimer = setInterval(() => {
      if (refreshDueTime && Date.now() >= refreshDueTime) {
        Auth.refreshAccessToken();
      }
    }, TOKEN_CHECK_INTERVAL_MS);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && refreshDueTime && Date.now() >= refreshDueTime) {
          Auth.refreshAccessToken();
        }
      });
    }
  }
}

export const Auth = {
  onChange(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },

  getAccessToken() {
    return accessToken;
  },

  getUser() {
    return currentUser;
  },

  isAuthenticated() {
    return Boolean(accessToken);
  },

  getAuthHeaders() {
    if (!accessToken) return {};
    if (usesCustomAuthHeader()) {
      return { 'X-OPENHAB-TOKEN': accessToken };
    }
    return { Authorization: `Bearer ${accessToken}` };
  },

  async init() {
    const handled = await this.handleOAuthCallback();
    if (!handled) {
      await this.refreshAccessToken();
    }
    notifyListeners();
  },

  async signIn() {
    const verifier = generateRandomString(48);
    const challenge = await computeS256Challenge(verifier);
    const state = generateRandomString(16);
    sessionStorage.setItem(STORAGE_CODE_VERIFIER, verifier);
    sessionStorage.setItem(STORAGE_AUTH_STATE, state);

    const base = deriveBaseUrl();
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: getClientId(),
      redirect_uri: getRedirectUri(),
      scope: 'admin',
      code_challenge_method: 'S256',
      code_challenge: challenge,
      state
    });
    window.location.href = `${base}/auth?${params.toString()}`;
  },

  async handleOAuthCallback() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    if (!code) return false;

    const expectedState = sessionStorage.getItem(STORAGE_AUTH_STATE);
    const verifier = sessionStorage.getItem(STORAGE_CODE_VERIFIER);
    sessionStorage.removeItem(STORAGE_AUTH_STATE);
    sessionStorage.removeItem(STORAGE_CODE_VERIFIER);

    // Strip OAuth query parameters from URL cleanly
    const cleanUrl = `${window.location.pathname}${window.location.hash || ''}`;
    window.history.replaceState({}, document.title, cleanUrl);

    if (!verifier || (expectedState && state !== expectedState)) {
      console.warn('OAuth2 PKCE state mismatch or missing verifier');
      return false;
    }

    const base = deriveBaseUrl();
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: getClientId(),
      redirect_uri: getRedirectUri(),
      code,
      code_verifier: verifier
    });
    try {
      const res = await fetch(`${base}/rest/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (data.access_token) {
        accessToken = data.access_token;
        currentUser = data.user || null;
        if (data.refresh_token) {
          localStorage.setItem(STORAGE_REFRESH_TOKEN, data.refresh_token);
        }
        scheduleRefresh(data.expires_in);
        notifyListeners();
        return true;
      }
    } catch (e) {
      console.warn('OAuth2 token exchange failed:', e);
    }
    return false;
  },

  async refreshAccessToken() {
    if (isRefreshing) return Boolean(accessToken);
    const refreshToken = localStorage.getItem(STORAGE_REFRESH_TOKEN);
    if (!refreshToken) return false;

    isRefreshing = true;
    const base = deriveBaseUrl();
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: getClientId(),
      redirect_uri: getRedirectUri(),
      refresh_token: refreshToken
    });
    try {
      const res = await fetch(`${base}/rest/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      });
      if (!res.ok) {
        if (res.status === 400 || res.status === 401) {
          localStorage.removeItem(STORAGE_REFRESH_TOKEN);
          accessToken = null;
          currentUser = null;
          notifyListeners();
        }
        return false;
      }
      const data = await res.json();
      if (data.access_token) {
        accessToken = data.access_token;
        currentUser = data.user || currentUser;
        scheduleRefresh(data.expires_in);
        notifyListeners();
        return true;
      }
    } catch (e) {
      console.warn('OAuth2 token refresh failed:', e);
    } finally {
      isRefreshing = false;
    }
    return false;
  },

  async signOut() {
    const refreshToken = localStorage.getItem(STORAGE_REFRESH_TOKEN);
    const base = deriveBaseUrl();
    if (refreshToken) {
      try {
        await fetch(`${base}/rest/auth/logout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...this.getAuthHeaders() },
          body: new URLSearchParams({ refresh_token: refreshToken }).toString()
        });
      } catch (e) {
        // ignore network errors on logout
      }
    }
    localStorage.removeItem(STORAGE_REFRESH_TOKEN);
    accessToken = null;
    currentUser = null;
    refreshDueTime = null;
    notifyListeners();
  }
};

export default Auth;
