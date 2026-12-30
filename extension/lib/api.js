/**
 * Pure backend API client helpers.
 * Zero Chrome globals — accepts fetchImpl for clean unit testing.
 *
 * Security rule: NEVER sets forbidden browser headers (Referer, Origin, Cookie, User-Agent).
 */

import { validateBackendUrl } from './config.js';

const DEFAULT_TIMEOUT_MS = 10_000;
const PAIRING_CODE_RE = /^\d{6}$/;
const CONTAINER_ALLOWLIST = new Set(['mp4', 'mkv', 'webm', 'm4a', 'mp3']);

/**
 * Builds request headers without ever setting forbidden browser headers.
 * @param {object} settings
 * @param {boolean} [hasJsonBody=false]
 * @returns {Record<string, string>}
 */
function buildSafeHeaders(settings, hasJsonBody = false) {
  const headers = {
    Accept: 'application/json',
  };

  if (hasJsonBody) {
    headers['Content-Type'] = 'application/json';
  }

  const token =
    settings && typeof settings.pairingToken === 'string' ? settings.pairingToken.trim() : '';
  if (token) {
    headers['X-Companion-Token'] = token;
  }

  return headers;
}

/**
 * Maps HTTP error statuses and optional server JSON payload to a structured error object.
 * Supports the backend's nested `{ error: { code, message, retryable, hint?, retry_after_secs? } }`
 * envelope as well as flat `{ error | message | detail }` string payloads.
 * @param {number} status
 * @param {any} data
 * @returns {{
 *   ok: false,
 *   errorCode: string,
 *   status: number,
 *   message: string,
 *   detail: string | null,
 *   hint: string | null,
 *   retryable: boolean | null,
 *   retryAfterSecs?: number,
 * }}
 */
function mapHttpError(status, data) {
  let serverCode = null;
  let serverMessage = null;
  let serverHint = null;
  let serverRetryable = null;
  let retryAfterSecs = null;

  if (data && typeof data === 'object') {
    const errObj =
      data.error && typeof data.error === 'object' && !Array.isArray(data.error)
        ? data.error
        : null;

    if (errObj) {
      serverCode =
        typeof errObj.code === 'string' && errObj.code.trim() ? errObj.code.trim() : null;
      serverMessage =
        typeof errObj.message === 'string' && errObj.message.trim()
          ? errObj.message.trim()
          : null;
      serverHint =
        typeof errObj.hint === 'string' && errObj.hint.trim() ? errObj.hint.trim() : null;
      serverRetryable = typeof errObj.retryable === 'boolean' ? errObj.retryable : null;
      retryAfterSecs =
        typeof errObj.retry_after_secs === 'number' && Number.isFinite(errObj.retry_after_secs)
          ? errObj.retry_after_secs
          : null;
    } else {
      const flatMessage =
        typeof data.error === 'string'
          ? data.error
          : typeof data.message === 'string'
            ? data.message
            : typeof data.detail === 'string'
              ? data.detail
              : '';
      serverMessage = flatMessage.trim() || null;
      if (typeof data.code === 'string' && data.code.trim()) {
        serverCode = data.code.trim();
      }
      if (typeof data.hint === 'string' && data.hint.trim()) {
        serverHint = data.hint.trim();
      }
      if (typeof data.retryable === 'boolean') {
        serverRetryable = data.retryable;
      }
      if (typeof data.retry_after_secs === 'number' && Number.isFinite(data.retry_after_secs)) {
        retryAfterSecs = data.retry_after_secs;
      }
    }
  }

  let fallbackCode = 'HTTP_ERROR';
  let fallbackMessage = `Request failed (HTTP ${status}).`;

  if (status === 401) {
    fallbackCode = 'AUTH_REQUIRED';
    fallbackMessage = 'Pairing token missing or invalid. Pair or update token in Settings.';
  } else if (status === 403) {
    fallbackCode = 'FORBIDDEN';
    fallbackMessage =
      'Access denied. Check your pairing token and ALLOWED_EXTENSION_IDS on the backend.';
  } else if (status === 404) {
    fallbackCode = 'NOT_FOUND';
    fallbackMessage = 'Requested backend endpoint or job was not found.';
  } else if (status === 429) {
    fallbackCode = 'RATE_LIMITED';
    fallbackMessage = 'Too many requests. Wait a moment and try again.';
  } else if (status >= 500) {
    fallbackCode = 'SERVER_ERROR';
    fallbackMessage = `Backend error (HTTP ${status}).`;
  }

  const result = {
    ok: false,
    errorCode: serverCode || fallbackCode,
    status,
    message: serverMessage || fallbackMessage,
    detail: serverMessage,
    hint: serverHint,
    retryable: serverRetryable,
  };

  if (retryAfterSecs !== null) {
    result.retryAfterSecs = retryAfterSecs;
  }

  return result;
}

/**
 * Executes a JSON HTTP request against the configured backend with clean error mapping.
 * @param {typeof fetch} fetchImpl
 * @param {object} settings
 * @param {string} path
 * @param {{ method?: string, body?: unknown, timeoutMs?: number }} [options]
 */
async function requestJson(fetchImpl, settings, path, options = {}) {
  const { method = 'GET', body, timeoutMs = DEFAULT_TIMEOUT_MS } = options;

  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      errorCode: 'INTERNAL_ERROR',
      status: 0,
      message: 'Fetch implementation is unavailable.',
      detail: null,
    };
  }

  const check = validateBackendUrl(settings?.backendUrl);
  if (!check.ok) {
    return {
      ok: false,
      errorCode: 'INVALID_URL',
      status: 0,
      message: check.error,
      detail: null,
    };
  }

  const url = `${check.url}${path.startsWith('/') ? path : `/${path}`}`;
  const hasJsonBody = body !== undefined;
  const headers = buildSafeHeaders(settings, hasJsonBody);

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timerId = null;
  if (controller && timeoutMs > 0) {
    timerId = setTimeout(() => controller.abort(), timeoutMs);
  }

  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers,
      body: hasJsonBody ? JSON.stringify(body) : undefined,
      signal: controller ? controller.signal : undefined,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return {
        ok: false,
        errorCode: 'TIMEOUT',
        status: 0,
        message: 'Backend request timed out.',
        detail: null,
      };
    }
    return {
      ok: false,
      errorCode: 'OFFLINE',
      status: 0,
      message: 'Could not reach backend. Verify it is running and check the URL in Settings.',
      detail: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (timerId !== null) clearTimeout(timerId);
  }

  let rawText = '';
  let parsedData = null;
  let jsonParseFailed = false;
  try {
    rawText = await response.text();
    if (rawText.trim()) {
      parsedData = JSON.parse(rawText);
    }
  } catch {
    jsonParseFailed = true;
  }

  if (!response.ok) {
    return mapHttpError(response.status, jsonParseFailed ? null : parsedData);
  }

  if (jsonParseFailed) {
    return {
      ok: false,
      errorCode: 'INVALID_RESPONSE',
      status: response.status,
      message: 'Backend returned an unexpected non-JSON response.',
      detail: rawText.slice(0, 120) || null,
    };
  }

  return {
    ok: true,
    status: response.status,
    baseUrl: check.url,
    data: parsedData,
  };
}

/**
 * Checks backend reachability and health (`GET /api/health`).
 * @param {typeof fetch} fetchImpl
 * @param {object} settings
 */
export async function checkHealth(fetchImpl, settings) {
  const res = await requestJson(fetchImpl, settings, '/api/health', {
    method: 'GET',
    timeoutMs: 6_000,
  });

  if (!res.ok) return res;
  return {
    ok: true,
    status: res.status,
    data: res.data || {},
  };
}

/**
 * Exchanges a 6-digit pairing code for a companion token (`POST /api/pair`).
 * @param {typeof fetch} fetchImpl
 * @param {object} settings
 * @param {string} code
 */
export async function pairWithCode(fetchImpl, settings, code) {
  const normalizedCode = typeof code === 'string' ? code.replace(/[\s-]+/g, '') : '';
  if (!PAIRING_CODE_RE.test(normalizedCode)) {
    return {
      ok: false,
      errorCode: 'INVALID_CODE',
      status: 0,
      message: 'Enter a valid 6-digit pairing code.',
      detail: null,
    };
  }

  const res = await requestJson(fetchImpl, settings, '/api/pair', {
    method: 'POST',
    body: { code: normalizedCode },
    timeoutMs: 10_000,
  });

  if (!res.ok) return res;

  const data = res.data || {};
  const token = String(data.token || data.companionToken || data.pairingToken || '').trim();
  if (!token) {
    return {
      ok: false,
      errorCode: 'INVALID_RESPONSE',
      status: res.status,
      message: 'Backend did not return a pairing token.',
      detail: null,
    };
  }

  return {
    ok: true,
    status: res.status,
    token,
    data,
  };
}

/**
 * Creates a download job on the backend (`POST /api/jobs`).
 * Maps extension fields to backend `CreateJobPayload` (`url`, `title`, `format_id`,
 * `audio_only`, `container`, `cookies_txt`, `use_direct_range`) and omits unsupported fields.
 *
 * @param {typeof fetch} fetchImpl
 * @param {object} settings
 * @param {{
 *   url: string,
 *   quality?: string,
 *   format?: string,
 *   kind?: string,
 *   title?: string,
 *   format_id?: string,
 *   audio_only?: boolean,
 *   container?: string,
 *   cookies_txt?: string,
 *   use_direct_range?: boolean,
 * }} payload
 */
export async function createJob(fetchImpl, settings, payload) {
  const targetUrl = payload && typeof payload.url === 'string' ? payload.url.trim() : '';
  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrl);
  } catch {
    return {
      ok: false,
      errorCode: 'INVALID_TARGET_URL',
      status: 0,
      message: 'Target media URL is invalid.',
      detail: null,
    };
  }

  if (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') {
    return {
      ok: false,
      errorCode: 'INVALID_TARGET_URL',
      status: 0,
      message: 'Only http:// and https:// URLs can be sent.',
      detail: null,
    };
  }

  const effectiveQuality = payload.quality || settings?.defaultQuality || 'best';
  const audioOnly =
    payload.audio_only === true ||
    effectiveQuality === 'audio' ||
    payload.kind === 'audio';

  const body = {
    url: parsedTarget.href,
    audio_only: audioOnly,
  };

  if (typeof payload.title === 'string' && payload.title.trim()) {
    body.title = payload.title.trim().slice(0, 200);
  }

  if (typeof payload.format_id === 'string' && payload.format_id.trim()) {
    body.format_id = payload.format_id.trim();
  }

  const rawContainer =
    typeof payload.container === 'string'
      ? payload.container
      : typeof payload.format === 'string'
        ? payload.format
        : '';
  const normalizedContainer = rawContainer.trim().toLowerCase();
  if (
    normalizedContainer &&
    normalizedContainer !== 'original' &&
    CONTAINER_ALLOWLIST.has(normalizedContainer)
  ) {
    body.container = normalizedContainer;
  }

  if (typeof payload.cookies_txt === 'string' && payload.cookies_txt.trim()) {
    body.cookies_txt = payload.cookies_txt;
  }

  if (typeof payload.use_direct_range === 'boolean') {
    body.use_direct_range = payload.use_direct_range;
  }

  const res = await requestJson(fetchImpl, settings, '/api/jobs', {
    method: 'POST',
    body,
    timeoutMs: 12_000,
  });

  if (!res.ok) return res;

  const data = res.data || {};
  const jobId = String(data.id || data.jobId || data.job_id || '').trim() || null;
  return {
    ok: true,
    status: res.status,
    jobId,
    data,
  };
}

/**
 * Requests a short-lived download ticket for a completed/ready job (`POST /api/jobs/:id/download-ticket`).
 * Resolves relative download URLs against the configured backend URL.
 *
 * @param {typeof fetch} fetchImpl
 * @param {object} settings
 * @param {string} jobId
 */
export async function getDownloadTicket(fetchImpl, settings, jobId) {
  const cleanId = typeof jobId === 'string' ? jobId.trim() : '';
  if (!cleanId) {
    return {
      ok: false,
      errorCode: 'INVALID_JOB_ID',
      status: 0,
      message: 'Job ID is required to request a download ticket.',
      detail: null,
    };
  }

  const encodedId = encodeURIComponent(cleanId);
  const res = await requestJson(
    fetchImpl,
    settings,
    `/api/jobs/${encodedId}/download-ticket`,
    {
      method: 'POST',
      timeoutMs: 10_000,
    },
  );

  if (!res.ok) return res;

  const data = res.data || {};
  const ticket = typeof data.ticket === 'string' ? data.ticket.trim() : '';
  const rawDownloadUrl = String(data.downloadUrl || data.download_url || data.url || '').trim();

  let downloadUrl = '';
  if (rawDownloadUrl) {
    try {
      const resolved = new URL(rawDownloadUrl, `${res.baseUrl}/`);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
        throw new Error('Disallowed protocol');
      }
      downloadUrl = resolved.href;
    } catch {
      return {
        ok: false,
        errorCode: 'INVALID_RESPONSE',
        status: res.status,
        message: 'Backend returned an invalid download ticket URL.',
        detail: null,
      };
    }
  } else if (ticket) {
    downloadUrl = `${res.baseUrl}/api/jobs/${encodedId}/file?ticket=${encodeURIComponent(ticket)}`;
  }

  if (!downloadUrl) {
    return {
      ok: false,
      errorCode: 'INVALID_RESPONSE',
      status: res.status,
      message: 'Backend did not return a download ticket or URL.',
      detail: null,
    };
  }

  return {
    ok: true,
    status: res.status,
    ticket: ticket || null,
    downloadUrl,
    filename: typeof data.filename === 'string' && data.filename.trim() ? data.filename.trim() : null,
    data,
  };
}
