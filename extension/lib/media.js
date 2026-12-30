/**
 * Pure media classification, DRM rejection, segment filtering, and display helpers.
 * Zero Chrome globals — safe to import directly in Node.js tests.
 */

export const SIZE_FLOOR_BYTES = 256 * 1024; // 256 KiB
export const MAX_MEDIA_PER_TAB = 25;

const DRM_URL_SUBSTRINGS = [
  'widevine',
  'playready',
  'fairplay',
  'clearkey',
  'laurl',
  'keydelivery',
  'getlicense',
  'acquirelicense',
  'modular-drm',
  'modular_drm',
  'com.widevine',
  'com.microsoft.playready',
  'com.apple.fps',
  'skd://',
  'drm-license',
  'license-server',
  'vudrm',
  'axinom',
];

const DRM_URL_TOKEN_RE =
  /(?:^|[/._?&=-])(?:drm|license|licenses|licensing|pssh|cenc|wv[-_]?license|wv[-_]?key|fairplay|playready|widevine|clearkey|laurl|keysystem|protection[-_]?info)(?:[/._?&=-]|$)/i;

const DRM_HEADER_NAME_RE =
  /^(?:x-drm|x-widevine|x-playready|x-fairplay|x-axdrm|x-vudrm|x-dt-custom-data|x-license|nv-authorizations|license-server)/i;

const DRM_MIME_SUBSTRINGS = [
  'widevine',
  'playready',
  'fairplay',
  'clearkey',
  'vnd.apple.mpegurl.key',
  'vnd.drm',
  'application/x-drm',
];

const INIT_OR_SEGMENT_EXT_RE = /\.(?:ts|m4s|m4f|cmfv|cmfa|cmft|f4f|key)$/i;
const INIT_OR_SEGMENT_NAME_RE =
  /(?:^|[/])(?:init(?:[-_.]|$)|init[^/]*\.(?:m4s|mp4|webm|cmfv|cmfa)$|seg(?:ment)?[-_.]?\d*[^/]*\.(?:m4s|mp4|ts|cmfv|cmfa)$|chunk[-_.]?\d*[^/]*\.(?:m4s|mp4|ts)$|frag(?:ment)?[-_.]?\d*[^/]*\.(?:m4s|mp4|ts)$|media[-_.]?\d+\.ts$)/i;
const RANGE_PATH_RE = /\/range\//i;
const RANGE_QUERY_RE = /[?&]range=\d*-\d*(?:&|$)/i;

const HLS_MIMES = new Set([
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'audio/mpegurl',
  'audio/x-mpegurl',
  'video/mpegurl',
  'video/x-mpegurl',
]);

const DASH_MIMES = new Set(['application/dash+xml']);

const REJECTED_VIDEO_MIMES = new Set([
  'video/mp2t',
  'video/iso.segment',
  'video/vnd.dlna.mpeg-tts',
]);

const AUDIO_EXT_RE = /\.(?:mp3|m4a|aac|ogg|oga|opus|flac|wav)$/i;
const VIDEO_EXT_RE = /\.(?:mp4|m4v|webm|mkv|mov|ogv|flv|avi|3gp)$/i;
const HLS_EXT_RE = /\.(?:m3u8|m3u)$/i;
const DASH_EXT_RE = /\.mpd$/i;

const GENERIC_MIMES = new Set([
  '',
  'application/octet-stream',
  'binary/octet-stream',
  'text/plain',
  'application/xml',
  'text/xml',
  'application/binary',
]);

/**
 * Normalizes a Content-Type header value to its bare lowercase MIME type.
 * Example: 'Video/MP4; codecs="avc1.42E01E"' -> 'video/mp4'
 *
 * @param {string | null | undefined} headerValue
 * @returns {string}
 */
export function parseMimeType(headerValue) {
  if (typeof headerValue !== 'string') return '';
  const semi = headerValue.indexOf(';');
  const bare = semi === -1 ? headerValue : headerValue.slice(0, semi);
  return bare.trim().toLowerCase();
}

/**
 * Looks up a header value case-insensitively from a Chrome webRequest header array,
 * a plain object map, or a Fetch Headers instance.
 *
 * @param {Array<{ name?: string, value?: string }> | Record<string, string> | Headers | null | undefined} headers
 * @param {string} targetName
 * @returns {string}
 */
export function getHeader(headers, targetName) {
  if (!headers || !targetName) return '';
  const needle = targetName.toLowerCase();

  if (typeof headers.get === 'function') {
    return headers.get(targetName) || '';
  }

  if (Array.isArray(headers)) {
    for (const h of headers) {
      if (h && typeof h.name === 'string' && h.name.toLowerCase() === needle) {
        return typeof h.value === 'string' ? h.value : '';
      }
    }
    return '';
  }

  if (typeof headers === 'object') {
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === needle) {
        return typeof value === 'string' ? value : '';
      }
    }
  }

  return '';
}

/**
 * Returns header entries normalized as [lowercaseName, stringValue] pairs.
 * @param {unknown} headers
 * @returns {Array<[string, string]>}
 */
function iterHeaders(headers) {
  if (!headers) return [];
  if (typeof headers.forEach === 'function' && typeof headers.get === 'function') {
    const pairs = [];
    headers.forEach((value, name) => {
      pairs.push([String(name).toLowerCase(), String(value)]);
    });
    return pairs;
  }
  if (Array.isArray(headers)) {
    return headers
      .filter((h) => h && typeof h.name === 'string')
      .map((h) => [h.name.toLowerCase(), typeof h.value === 'string' ? h.value : '']);
  }
  if (typeof headers === 'object') {
    return Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v ?? '')]);
  }
  return [];
}

/**
 * Safely returns pathname + search (lowercased) or falls back to raw string.
 * @param {string} url
 * @returns {{ pathname: string, search: string, full: string }}
 */
function splitUrlParts(url) {
  try {
    const parsed = new URL(url);
    return {
      pathname: parsed.pathname,
      search: parsed.search,
      full: parsed.href,
    };
  } catch {
    const hashIdx = url.indexOf('#');
    const noHash = hashIdx === -1 ? url : url.slice(0, hashIdx);
    const qIdx = noHash.indexOf('?');
    return {
      pathname: qIdx === -1 ? noHash : noHash.slice(0, qIdx),
      search: qIdx === -1 ? '' : noHash.slice(qIdx),
      full: noHash,
    };
  }
}

/**
 * Strictly detects DRM-related license/key/protection requests by URL and headers.
 * The extension never captures or interacts with DRM-protected streams.
 *
 * @param {string} url
 * @param {Array<{ name?: string, value?: string }> | Record<string, string> | Headers} [headers]
 * @returns {boolean}
 */
export function isDrmRequest(url, headers = []) {
  if (typeof url === 'string' && url.trim()) {
    const lowerUrl = url.toLowerCase();

    for (const marker of DRM_URL_SUBSTRINGS) {
      if (lowerUrl.includes(marker)) return true;
    }

    const { pathname, search } = splitUrlParts(url);
    let decodedPath = pathname;
    let decodedSearch = search;
    try {
      decodedPath = decodeURIComponent(pathname);
    } catch {
      // keep raw
    }
    try {
      decodedSearch = decodeURIComponent(search);
    } catch {
      // keep raw
    }

    if (DRM_URL_TOKEN_RE.test(decodedPath) || DRM_URL_TOKEN_RE.test(decodedSearch)) {
      return true;
    }
  }

  for (const [name, value] of iterHeaders(headers)) {
    if (DRM_HEADER_NAME_RE.test(name)) {
      return true;
    }

    const lowerVal = value.toLowerCase();
    if (name === 'content-type') {
      const mime = parseMimeType(value);
      for (const marker of DRM_MIME_SUBSTRINGS) {
        if (mime.includes(marker)) return true;
      }
    }

    if (name === 'www-authenticate' || name === 'content-protection') {
      if (/(?:drm|widevine|playready|fairplay|clearkey)/i.test(lowerVal)) {
        return true;
      }
    }

    if (name === 'x-content-protection' || name === 'x-key-system') {
      return true;
    }
  }

  return false;
}

/**
 * Rejects transport segments, init fragments, and byte-range chunk URLs.
 *
 * @param {string} url
 * @returns {boolean}
 */
export function isInitOrSegmentUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  const { pathname, search } = splitUrlParts(url);

  if (RANGE_PATH_RE.test(pathname)) return true;
  if (RANGE_QUERY_RE.test(search)) return true;
  if (INIT_OR_SEGMENT_EXT_RE.test(pathname)) return true;
  if (INIT_OR_SEGMENT_NAME_RE.test(pathname)) return true;

  return false;
}

/**
 * Extracts total byte length from Content-Range (preferred) or Content-Length.
 * Returns null if neither header specifies a known numeric total size.
 *
 * @param {number | string | null | undefined} contentLength
 * @param {string | null | undefined} contentRange
 * @returns {number | null}
 */
export function parseTotalSize(contentLength, contentRange) {
  if (typeof contentRange === 'string' && contentRange.trim()) {
    const match = contentRange.match(/bytes\s+(?:\d+-\d+|\*)\/(\d+|\*)/i);
    if (match && match[1] !== '*') {
      const total = Number.parseInt(match[1], 10);
      if (Number.isFinite(total) && total >= 0) return total;
    }
  }

  if (contentLength !== null && contentLength !== undefined && contentLength !== '') {
    const parsed =
      typeof contentLength === 'number'
        ? contentLength
        : Number.parseInt(String(contentLength).trim(), 10);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }

  return null;
}

/**
 * Enforces a 256 KiB size floor for progressive video/audio streams.
 * HLS and DASH manifests are always allowed regardless of size.
 * When size is unknown (chunked streaming), returns true.
 *
 * @param {'video' | 'audio' | 'hls' | 'dash'} kind
 * @param {number | string | null | undefined} contentLength
 * @param {string | null | undefined} [contentRange]
 * @returns {boolean}
 */
export function meetsSizeFloor(kind, contentLength, contentRange = null) {
  if (kind === 'hls' || kind === 'dash') return true;
  const totalSize = parseTotalSize(contentLength, contentRange);
  if (totalSize === null) return true;
  return totalSize >= SIZE_FLOOR_BYTES;
}

/**
 * Classifies an HTTP(S) media response as video, hls, dash, or audio.
 * Returns null for DRM requests, init/segment URLs, or non-media responses.
 *
 * @param {string} url
 * @param {Array<{ name?: string, value?: string }> | Record<string, string> | Headers} [headers]
 * @returns {{ kind: 'video' | 'hls' | 'dash' | 'audio', mimeType: string } | null}
 */
export function classifyMedia(url, headers = []) {
  if (typeof url !== 'string' || !url.trim()) return null;

  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (isDrmRequest(parsed.href, headers)) return null;
  if (isInitOrSegmentUrl(parsed.href)) return null;

  const mimeType = parseMimeType(getHeader(headers, 'content-type'));
  const pathname = parsed.pathname.toLowerCase();

  // Check explicit manifest MIME types first.
  if (HLS_MIMES.has(mimeType)) {
    return { kind: 'hls', mimeType };
  }
  if (DASH_MIMES.has(mimeType)) {
    return { kind: 'dash', mimeType };
  }

  // Reject MPEG-TS and segment MIME types explicitly.
  if (REJECTED_VIDEO_MIMES.has(mimeType)) {
    return null;
  }

  // Extension-based check for manifests (often served as text/plain or octet-stream).
  if (HLS_EXT_RE.test(pathname) && (GENERIC_MIMES.has(mimeType) || mimeType.startsWith('text/'))) {
    return { kind: 'hls', mimeType: mimeType || 'application/vnd.apple.mpegurl' };
  }
  if (DASH_EXT_RE.test(pathname) && (GENERIC_MIMES.has(mimeType) || mimeType.includes('xml'))) {
    return { kind: 'dash', mimeType: mimeType || 'application/dash+xml' };
  }

  // Progressive video/audio MIME types.
  if (mimeType.startsWith('video/')) {
    return { kind: 'video', mimeType };
  }
  if (mimeType.startsWith('audio/')) {
    return { kind: 'audio', mimeType };
  }

  // Extension fallback only when MIME is missing or generic.
  if (GENERIC_MIMES.has(mimeType)) {
    if (VIDEO_EXT_RE.test(pathname)) {
      const ext = pathname.slice(pathname.lastIndexOf('.') + 1);
      return { kind: 'video', mimeType: mimeType || `video/${ext === 'mkv' ? 'x-matroska' : ext}` };
    }
    if (AUDIO_EXT_RE.test(pathname)) {
      const ext = pathname.slice(pathname.lastIndexOf('.') + 1);
      return { kind: 'audio', mimeType: mimeType || `audio/${ext === 'mp3' ? 'mpeg' : ext}` };
    }
  }

  return null;
}

/**
 * Normalizes a URL for deduplication (strips hash fragment).
 * @param {string} url
 * @returns {string}
 */
function canonicalMediaKey(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  const hashIdx = trimmed.indexOf('#');
  return hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx);
}

/**
 * Immutably inserts or updates a detected media item, placing newest first
 * and capping the list length to `max`.
 *
 * @template {{ url: string, sizeBytes?: number | null, mimeType?: string, detectedAt?: number }} T
 * @param {T[]} items
 * @param {T} newItem
 * @param {number} [max=25]
 * @returns {T[]}
 */
export function dedupeAndCap(items, newItem, max = MAX_MEDIA_PER_TAB) {
  const safeMax = Number.isInteger(max) && max > 0 ? max : MAX_MEDIA_PER_TAB;
  const list = Array.isArray(items) ? items : [];
  if (!newItem || typeof newItem.url !== 'string' || !newItem.url.trim()) {
    return list.slice(0, safeMax);
  }

  const key = canonicalMediaKey(newItem.url);
  let mergedItem = { ...newItem };
  const remaining = [];

  for (const existing of list) {
    if (!existing || typeof existing.url !== 'string') continue;
    if (canonicalMediaKey(existing.url) === key) {
      mergedItem = {
        ...existing,
        ...newItem,
        sizeBytes:
          typeof newItem.sizeBytes === 'number' && Number.isFinite(newItem.sizeBytes)
            ? newItem.sizeBytes
            : existing.sizeBytes ?? null,
        mimeType: newItem.mimeType || existing.mimeType || '',
        detectedAt: newItem.detectedAt ?? existing.detectedAt ?? Date.now(),
      };
    } else {
      remaining.push(existing);
    }
  }

  return [mergedItem, ...remaining].slice(0, safeMax);
}

/**
 * Formats a byte count into a compact human-readable string.
 * @param {number | null | undefined} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unitIdx]}`;
}

/**
 * Derives a compact display name from a media URL, preserving file extension on truncation.
 * @param {string} url
 * @param {number} [maxLen=42]
 * @returns {string}
 */
export function shortDisplayName(url, maxLen = 42) {
  if (typeof url !== 'string' || !url.trim()) return 'media';

  let label = '';
  let fallback = url.trim();
  try {
    const parsed = new URL(url.trim());
    fallback = parsed.hostname || fallback;
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length > 0) {
      const rawLast = segments[segments.length - 1];
      try {
        label = decodeURIComponent(rawLast);
      } catch {
        label = rawLast;
      }
    }
  } catch {
    const clean = fallback.split('?')[0].split('#')[0];
    const segments = clean.split('/').filter(Boolean);
    label = segments[segments.length - 1] || clean;
  }

  label = (label || fallback || 'media').trim();
  if (label.length <= maxLen) return label;

  const dotIdx = label.lastIndexOf('.');
  if (dotIdx > 0 && label.length - dotIdx <= 8) {
    const ext = label.slice(dotIdx);
    const keep = Math.max(8, maxLen - ext.length - 1);
    return `${label.slice(0, keep)}…${ext}`;
  }

  return `${label.slice(0, Math.max(8, maxLen - 1))}…`;
}
