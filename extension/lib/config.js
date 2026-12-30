/**
 * Pure configuration and URL policy helpers.
 * Zero Chrome globals — safe to import directly in Node.js tests.
 */

export const DEFAULT_LOCAL_BACKEND_URL = 'http://127.0.0.1:8787';
export const DEFAULT_PWA_URL = 'https://universal-videodownloader.pages.dev';

export const DEFAULT_SETTINGS = Object.freeze({
  backendMode: 'local', // 'local' | 'cloud' | 'custom'
  backendUrl: DEFAULT_LOCAL_BACKEND_URL,
  pwaUrl: DEFAULT_PWA_URL,
  pairingToken: '',
  rememberTokenInSync: false,
  cwsSafeMode: false,
  defaultQuality: 'best', // 'best' | '2160p' | '1440p' | '1080p' | '720p' | '480p' | 'audio'
  preferredAction: 'handoff-pwa', // 'handoff-pwa' | 'direct-api'
  snifferEnabled: false,
});

export const BACKEND_MODES = Object.freeze(['local', 'cloud', 'custom']);
export const QUALITY_OPTIONS = Object.freeze([
  'best',
  '2160p',
  '1440p',
  '1080p',
  '720p',
  '480p',
  'audio',
]);
export const PREFERRED_ACTIONS = Object.freeze(['handoff-pwa', 'direct-api']);

export const SYNC_SETTING_KEYS = Object.freeze([
  'backendMode',
  'backendUrl',
  'pwaUrl',
  'rememberTokenInSync',
  'cwsSafeMode',
  'defaultQuality',
  'preferredAction',
  'snifferEnabled',
]);

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const YOUTUBE_DOMAINS = Object.freeze([
  'youtube.com',
  'youtu.be',
  'youtube-nocookie.com',
  'googlevideo.com',
]);

const UNSUPPORTED_PROTOCOLS = new Set([
  'chrome:',
  'chrome-extension:',
  'chrome-search:',
  'chrome-untrusted:',
  'devtools:',
  'edge:',
  'brave:',
  'opera:',
  'vivaldi:',
  'about:',
  'data:',
  'blob:',
  'file:',
  'javascript:',
  'view-source:',
  'moz-extension:',
]);

/**
 * Returns true if hostname refers to a loopback address.
 * @param {string} hostname
 * @returns {boolean}
 */
export function isLoopbackHost(hostname) {
  if (typeof hostname !== 'string') return false;
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/**
 * Normalizes and validates a backend base URL.
 * Rejects non-http(s) protocols, embedded credentials, query strings, and fragments.
 * Warns (without blocking) when a non-loopback host uses plain HTTP unless requireHttps is true.
 *
 * @param {string} rawUrl
 * @param {{ requireHttps?: boolean }} [options]
 * @returns {{ ok: true, url: string, origin: string, isLocal: boolean, warning: string | null } | { ok: false, error: string }}
 */
export function validateBackendUrl(rawUrl, options = {}) {
  const { requireHttps = false } = options;

  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, error: 'Backend URL is required.' };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'Enter a valid URL including http:// or https://.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Backend URL must use http:// or https://.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Backend URL must not include embedded credentials.' };
  }

  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'Backend URL must not include query parameters or a hash fragment.' };
  }

  const isLocal = isLoopbackHost(parsed.hostname);
  let warning = null;

  if (parsed.protocol === 'http:' && !isLocal) {
    if (requireHttps) {
      return { ok: false, error: 'Remote backend URL must use https://.' };
    }
    warning = 'Using plain HTTP for a remote host is insecure. Prefer HTTPS.';
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const normalized = `${parsed.origin}${cleanPath}`;

  return {
    ok: true,
    url: normalized,
    origin: parsed.origin,
    isLocal,
    warning,
  };
}

/**
 * Validates the PWA base URL.
 * @param {string} rawUrl
 */
export function validatePwaUrl(rawUrl) {
  const res = validateBackendUrl(rawUrl);
  if (!res.ok) {
    return { ok: false, error: res.error.replace('Backend URL', 'PWA URL') };
  }
  return res;
}

/**
 * Checks whether a hostname matches a domain or any of its subdomains.
 * @param {string} hostname
 * @param {string} domain
 * @returns {boolean}
 */
function matchesDomain(hostname, domain) {
  const h = hostname.toLowerCase();
  const d = domain.toLowerCase();
  return h === d || h.endsWith(`.${d}`);
}

/**
 * Returns true if the URL belongs to YouTube (or YouTube's embed/media domains).
 * @param {string} rawUrl
 * @returns {boolean}
 */
export function isYouTubeUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  return YOUTUBE_DOMAINS.some((domain) => matchesDomain(parsed.hostname, domain));
}

/**
 * Returns true if the URL is a browser Web Store page where extensions cannot act.
 * @param {URL} parsed
 * @returns {boolean}
 */
function isWebStoreUrl(parsed) {
  const host = parsed.hostname.toLowerCase();
  if (host === 'chromewebstore.google.com') return true;
  if (host === 'chrome.google.com' && parsed.pathname.startsWith('/webstore')) return true;
  return false;
}

/**
 * Returns detailed page support status including reason when unsupported.
 * @param {string} rawUrl
 * @param {{ cwsSafeMode?: boolean }} [options]
 * @returns {{ supported: boolean, code: string | null, reason: string | null }}
 */
export function getPageSupportStatus(rawUrl, options = {}) {
  const { cwsSafeMode = false } = options;

  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { supported: false, code: 'EMPTY_URL', reason: 'This tab has no downloadable URL.' };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { supported: false, code: 'INVALID_URL', reason: 'This tab URL is not valid.' };
  }

  if (UNSUPPORTED_PROTOCOLS.has(parsed.protocol)) {
    return {
      supported: false,
      code: 'RESTRICTED_PROTOCOL',
      reason: 'Browser internal and local pages cannot be sent.',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      supported: false,
      code: 'UNSUPPORTED_PROTOCOL',
      reason: 'Only http:// and https:// pages are supported.',
    };
  }

  if (isWebStoreUrl(parsed)) {
    return {
      supported: false,
      code: 'WEBSTORE',
      reason: 'Browser web store pages are restricted.',
    };
  }

  if (cwsSafeMode && isYouTubeUrl(parsed.href)) {
    return {
      supported: false,
      code: 'CWS_SAFE_MODE',
      reason: 'YouTube is disabled while CWS-Safe Mode is enabled.',
    };
  }

  return { supported: true, code: null, reason: null };
}

/**
 * Returns true if the URL is eligible to be sent by the extension.
 * @param {string} rawUrl
 * @param {{ cwsSafeMode?: boolean }} [options]
 * @returns {boolean}
 */
export function isSupportedPageUrl(rawUrl, options = {}) {
  return getPageSupportStatus(rawUrl, options).supported;
}

/**
 * Builds the PWA handoff URL using a hash fragment only:
 *   <pwaUrl>/#url=<encoded>&source=extension
 * Never places the target URL or any pairing token in the query string or fragment.
 *
 * @param {string} pwaUrl
 * @param {string} targetUrl
 * @returns {string}
 */
export function buildPwaHandoffUrl(pwaUrl, targetUrl) {
  const pwaCheck = validatePwaUrl(pwaUrl);
  if (!pwaCheck.ok) {
    throw new Error(pwaCheck.error);
  }

  if (typeof targetUrl !== 'string' || !targetUrl.trim()) {
    throw new Error('Target URL is required.');
  }

  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrl.trim());
  } catch {
    throw new Error('Target URL must be a valid http:// or https:// URL.');
  }

  if (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') {
    throw new Error('Target URL must use http:// or https://.');
  }

  const base = new URL(pwaCheck.url);
  base.search = '';
  if (!base.pathname.endsWith('/')) {
    base.pathname = `${base.pathname}/`;
  }
  base.hash = `url=${encodeURIComponent(parsedTarget.href)}&source=extension`;
  return base.toString();
}

/**
 * Merges default settings with values loaded from chrome.storage.sync and chrome.storage.local.
 * Pairing tokens are read from local storage first, and only from sync if rememberTokenInSync is enabled.
 *
 * @param {Record<string, unknown>} [syncData]
 * @param {Record<string, unknown>} [localData]
 * @returns {typeof DEFAULT_SETTINGS}
 */
export function mergeSettings(syncData = {}, localData = {}) {
  const s = syncData && typeof syncData === 'object' ? syncData : {};
  const l = localData && typeof localData === 'object' ? localData : {};

  const merged = {
    ...DEFAULT_SETTINGS,
  };

  for (const key of SYNC_SETTING_KEYS) {
    if (key in l && l[key] !== undefined) {
      merged[key] = l[key];
    } else if (key in s && s[key] !== undefined) {
      merged[key] = s[key];
    }
  }

  if (!BACKEND_MODES.includes(merged.backendMode)) {
    merged.backendMode = DEFAULT_SETTINGS.backendMode;
  }
  if (!QUALITY_OPTIONS.includes(merged.defaultQuality)) {
    merged.defaultQuality = DEFAULT_SETTINGS.defaultQuality;
  }
  if (!PREFERRED_ACTIONS.includes(merged.preferredAction)) {
    merged.preferredAction = DEFAULT_SETTINGS.preferredAction;
  }

  merged.rememberTokenInSync = Boolean(merged.rememberTokenInSync);
  merged.cwsSafeMode = Boolean(merged.cwsSafeMode);
  merged.snifferEnabled = Boolean(merged.snifferEnabled);

  const localToken = typeof l.pairingToken === 'string' ? l.pairingToken.trim() : '';
  const syncToken = typeof s.pairingToken === 'string' ? s.pairingToken.trim() : '';
  merged.pairingToken = localToken || (merged.rememberTokenInSync ? syncToken : '');

  return merged;
}

/**
 * Splits a settings object into sync and local payloads so pairingToken stays
 * in local storage unless the user explicitly opts into rememberTokenInSync.
 *
 * @param {Partial<typeof DEFAULT_SETTINGS>} settings
 * @returns {{ sync: Record<string, unknown>, local: Record<string, unknown>, removeFromSync: string[] }}
 */
export function splitSettingsForStorage(settings) {
  const merged = { ...DEFAULT_SETTINGS, ...settings };
  const sync = {};
  const local = {
    pairingToken: typeof merged.pairingToken === 'string' ? merged.pairingToken.trim() : '',
  };
  const removeFromSync = [];

  for (const key of SYNC_SETTING_KEYS) {
    sync[key] = merged[key];
  }

  if (merged.rememberTokenInSync) {
    sync.pairingToken = local.pairingToken;
  } else {
    removeFromSync.push('pairingToken');
  }

  return { sync, local, removeFromSync };
}
