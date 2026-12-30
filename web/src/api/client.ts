import { lnaFetch, isLoopbackUrl } from '../pwa/lna';
import {
  normalizeDirectProbeResponse,
  type ApiErrorPayload,
  type BackendConfig,
  type CapabilitiesResponse,
  type CreateJobRequest,
  type DirectProbeRawResponse,
  type DirectProbeResponse,
  type DirectTicketResponse,
  type DownloadTicketResponse,
  type HealthResponse,
  type JobRecord,
  type PairResponse,
  type PairStatusResponse,
  type ProbeResponse,
} from './types';

export const DEFAULT_LOCAL_URL = 'http://127.0.0.1:8787';

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;
  readonly hint?: string;
  readonly retryable: boolean;

  constructor(
    message: string,
    opts: { code?: string; status?: number; hint?: string; retryable?: boolean } = {}
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.code = opts.code || 'INTERNAL_ERROR';
    this.status = opts.status ?? 0;
    this.hint = opts.hint;
    this.retryable = opts.retryable ?? false;
  }
}

export function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return trimmed;
}

export function resolveAbsoluteDownloadUrl(baseUrl: string, downloadUrl: string): string {
  if (/^https?:\/\//i.test(downloadUrl)) return downloadUrl;
  const base = normalizeBaseUrl(baseUrl);
  if (!base) {
    return downloadUrl.startsWith('/') ? downloadUrl : `/${downloadUrl}`;
  }
  return `${base}${downloadUrl.startsWith('/') ? '' : '/'}${downloadUrl}`;
}

/**
 * Triggers a native browser file download using a hidden anchor element.
 * Never buffers large media files into JS Blobs or Object URLs.
 */
export function triggerNativeDownload(downloadUrl: string, filename?: string | null): void {
  const anchor = document.createElement('a');
  anchor.href = downloadUrl;
  if (filename) {
    anchor.download = filename;
  }
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  // Defer cleanup slightly so Firefox/Safari dispatch the navigation reliably
  window.setTimeout(() => {
    anchor.remove();
  }, 1500);
}

function buildHeaders(config: BackendConfig, hasBody: boolean): HeadersInit {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (hasBody) {
    headers['Content-Type'] = 'application/json';
  }
  if (config.token.trim()) {
    headers['X-Companion-Token'] = config.token.trim();
  }
  return headers;
}

async function parseErrorResponse(res: Response): Promise<ApiClientError> {
  let payload: ApiErrorPayload | null = null;
  let textFallback = '';
  try {
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const json = (await res.json()) as Record<string, unknown>;
      // Handle Rust Axum `{ error: { code, message, retryable, hint } }`,
      // FastAPI `{ detail: { code, message, hint } }`, or flat `{ code, message, hint }`
      if (json && typeof json.error === 'object' && json.error !== null) {
        const errObj = json.error as Record<string, unknown>;
        payload = {
          code: typeof errObj.code === 'string' ? errObj.code : undefined,
          message: typeof errObj.message === 'string' ? errObj.message : undefined,
          hint: typeof errObj.hint === 'string' ? errObj.hint : undefined,
          retryable: Boolean(errObj.retryable),
        };
      } else if (json && typeof json.detail === 'object' && json.detail !== null) {
        const detail = json.detail as Record<string, unknown>;
        payload = {
          code: typeof detail.code === 'string' ? detail.code : undefined,
          message:
            typeof detail.message === 'string'
              ? detail.message
              : typeof detail.error === 'string'
                ? detail.error
                : undefined,
          hint: typeof detail.hint === 'string' ? detail.hint : undefined,
          retryable: Boolean(detail.retryable),
        };
      } else {
        payload = {
          code:
            typeof json.code === 'string'
              ? json.code
              : typeof json.error_code === 'string'
                ? json.error_code
                : undefined,
          message:
            typeof json.message === 'string'
              ? json.message
              : typeof json.detail === 'string'
                ? json.detail
                : typeof json.error === 'string'
                  ? json.error
                  : undefined,
          hint: typeof json.hint === 'string' ? json.hint : undefined,
          retryable: Boolean(json.retryable),
        };
      }
    } else {
      textFallback = (await res.text()).slice(0, 280);
    }
  } catch {
    // Ignore JSON parse errors
  }

  let inferredCode = payload?.code;
  if (!inferredCode) {
    if (res.status === 401) inferredCode = 'UNAUTHORIZED';
    else if (res.status === 403) inferredCode = 'FORBIDDEN';
    else if (res.status === 404) inferredCode = 'NOT_FOUND';
    else if (res.status === 429) inferredCode = 'RATE_LIMITED';
    else if (res.status === 507) inferredCode = 'INSUFFICIENT_STORAGE';
    else inferredCode = 'INTERNAL_ERROR';
  }

  const message =
    payload?.message || textFallback || `Request failed with status ${res.status} (${res.statusText})`;

  return new ApiClientError(message, {
    code: inferredCode,
    status: res.status,
    hint: payload?.hint,
    retryable: payload?.retryable ?? res.status >= 500,
  });
}

async function requestJson<T>(
  config: BackendConfig,
  path: string,
  init: RequestInit = {},
  timeoutMs = 30000
): Promise<T> {
  const base = normalizeBaseUrl(config.baseUrl);
  const url = `${base}${path.startsWith('/') ? '' : '/'}${path}`;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  const combinedSignal = init.signal
    ? anySignal([init.signal, controller.signal])
    : controller.signal;

  try {
    const res = await lnaFetch(url, {
      ...init,
      headers: {
        ...buildHeaders(config, init.body != null),
        ...(init.headers as Record<string, string> | undefined),
      },
      signal: combinedSignal,
      credentials: 'omit',
    });

    if (!res.ok) {
      throw await parseErrorResponse(res);
    }

    if (res.status === 204) {
      return undefined as T;
    }

    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof ApiClientError) {
      throw err;
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiClientError('The request timed out.', {
        code: 'TIMEOUT',
        retryable: true,
      });
    }
    const isLoopback = isLoopbackUrl(url);
    throw new ApiClientError(
      isLoopback
        ? 'Could not reach the Local Companion at ' + url
        : 'Could not reach the backend server.',
      {
        code: 'NETWORK_ERROR',
        retryable: true,
        hint: isLoopback
          ? 'Make sure the Local Companion is running on 127.0.0.1:8787 and that browser Local Network Access is allowed.'
          : 'Check your Backend URL and network connection.',
      }
    );
  } finally {
    window.clearTimeout(timer);
  }
}

function anySignal(signals: AbortSignal[]): AbortSignal {
  if ('any' in AbortSignal && typeof AbortSignal.any === 'function') {
    return AbortSignal.any(signals);
  }
  const ctrl = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      ctrl.abort(s.reason);
      return ctrl.signal;
    }
    s.addEventListener('abort', () => ctrl.abort(s.reason), { once: true });
  }
  return ctrl.signal;
}

export async function getHealth(config: BackendConfig): Promise<HealthResponse> {
  return requestJson<HealthResponse>(config, '/api/health', { method: 'GET' }, 8000);
}

export async function getCapabilities(config: BackendConfig): Promise<CapabilitiesResponse> {
  return requestJson<CapabilitiesResponse>(config, '/api/settings/capabilities', { method: 'GET' }, 8000);
}

export async function getPairStatus(config: BackendConfig): Promise<PairStatusResponse> {
  return requestJson<PairStatusResponse>(config, '/api/pair/status', { method: 'GET' }, 8000);
}

export async function exchangePairingCode(
  config: BackendConfig,
  code: string
): Promise<PairResponse> {
  return requestJson<PairResponse>(
    config,
    '/api/pair',
    {
      method: 'POST',
      body: JSON.stringify({ code: code.trim() }),
    },
    10000
  );
}

export async function probeMedia(
  config: BackendConfig,
  payload: {
    url: string;
    playlist_mode?: 'single' | 'playlist';
    allow_playlist?: boolean;
    cookies_file_content?: string | null;
    cookies_txt?: string | null;
    cookies_browser?: string | null;
  }
): Promise<ProbeResponse> {
  const body = {
    url: payload.url,
    cookies_txt: payload.cookies_txt ?? payload.cookies_file_content ?? undefined,
    allow_playlist:
      payload.allow_playlist ?? (payload.playlist_mode === 'playlist'),
  };
  return requestJson<ProbeResponse>(
    config,
    '/api/probe',
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
    45000
  );
}

export async function listJobs(config: BackendConfig): Promise<JobRecord[]> {
  const data = await requestJson<JobRecord[] | { jobs: JobRecord[] }>(
    config,
    '/api/jobs',
    { method: 'GET' },
    10000
  );
  return Array.isArray(data) ? data : Array.isArray(data?.jobs) ? data.jobs : [];
}

export async function createJob(
  config: BackendConfig,
  payload: CreateJobRequest
): Promise<JobRecord> {
  const body = {
    url: payload.url,
    title: payload.filename_hint || undefined,
    format_id: payload.format_id || undefined,
    audio_only: payload.preset === 'audio',
    container: payload.output_ext || undefined,
    cookies_txt: payload.cookies_txt ?? payload.cookies_file_content ?? undefined,
    use_direct_range: false,
  };
  return requestJson<JobRecord>(
    config,
    '/api/jobs',
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
    20000
  );
}

export async function getJob(config: BackendConfig, jobId: string): Promise<JobRecord> {
  return requestJson<JobRecord>(config, `/api/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' });
}

export async function deleteJob(config: BackendConfig, jobId: string): Promise<void> {
  return requestJson<void>(config, `/api/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
}

export async function pauseJob(config: BackendConfig, jobId: string): Promise<JobRecord> {
  return requestJson<JobRecord>(config, `/api/jobs/${encodeURIComponent(jobId)}/pause`, {
    method: 'POST',
  });
}

export async function resumeJob(config: BackendConfig, jobId: string): Promise<JobRecord> {
  return requestJson<JobRecord>(config, `/api/jobs/${encodeURIComponent(jobId)}/resume`, {
    method: 'POST',
  });
}

export async function cancelJob(config: BackendConfig, jobId: string): Promise<JobRecord> {
  return requestJson<JobRecord>(config, `/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
  });
}

export async function requestDownloadTicket(
  config: BackendConfig,
  jobId: string
): Promise<DownloadTicketResponse> {
  const res = await requestJson<
    Partial<DownloadTicketResponse> & { url?: string; stream_url?: string; ticket: string }
  >(
    config,
    `/api/jobs/${encodeURIComponent(jobId)}/download-ticket`,
    { method: 'POST' },
    10000
  );
  const rawDownloadUrl = res.download_url || res.url || res.stream_url || '';
  return {
    ticket: res.ticket,
    download_url: resolveAbsoluteDownloadUrl(config.baseUrl, rawDownloadUrl),
    url: res.url,
    stream_url: res.stream_url,
    filename: res.filename,
    expires_at: res.expires_at,
    expires_in_secs: res.expires_in_secs,
    remaining_uses: res.remaining_uses,
  };
}

export async function probeDirectLink(
  config: BackendConfig,
  url: string
): Promise<DirectProbeResponse> {
  const trimmed = url.trim();
  const raw = await requestJson<DirectProbeRawResponse>(
    config,
    '/api/direct/probe',
    {
      method: 'POST',
      body: JSON.stringify({ url: trimmed }),
    },
    20000
  );
  return normalizeDirectProbeResponse(raw, trimmed);
}

export async function requestDirectTicket(
  config: BackendConfig,
  url: string,
  filename?: string | null
): Promise<DirectTicketResponse> {
  const res = await requestJson<
    Partial<DirectTicketResponse> & { stream_url?: string; url?: string; ticket: string }
  >(
    config,
    '/api/direct/ticket',
    {
      method: 'POST',
      body: JSON.stringify({ url: url.trim(), filename: filename || undefined }),
    },
    15000
  );
  const rawDownloadUrl = res.download_url || res.stream_url || res.url || '';
  return {
    ticket: res.ticket,
    download_url: resolveAbsoluteDownloadUrl(config.baseUrl, rawDownloadUrl),
    stream_url: res.stream_url,
    url: res.url,
    filename: res.filename,
    expires_at: res.expires_at,
    expires_in_secs: res.expires_in_secs,
    remaining_uses: res.remaining_uses,
  };
}

export interface JobEventHandlers {
  onUpdate: (job: Partial<JobRecord> & { id?: string }) => void;
  onError?: (err: Error) => void;
  onDone?: () => void;
}

/**
 * Fetch-based Server-Sent Events (SSE) consumer.
 * Sends `X-Companion-Token` via HTTP header instead of placing master token in URL query params.
 */
export function subscribeJobEvents(
  config: BackendConfig,
  jobId: string,
  handlers: JobEventHandlers
): () => void {
  const controller = new AbortController();
  const base = normalizeBaseUrl(config.baseUrl);
  const url = `${base}/api/jobs/${encodeURIComponent(jobId)}/events`;

  const headers: Record<string, string> = {
    Accept: 'text/event-stream',
    'Cache-Control': 'no-cache',
  };
  if (config.token.trim()) {
    headers['X-Companion-Token'] = config.token.trim();
  }

  let closed = false;

  const run = async () => {
    try {
      const response = await lnaFetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
        credentials: 'omit',
      });

      if (!response.ok || !response.body) {
        if (!closed) {
          handlers.onError?.(await parseErrorResponse(response));
        }
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (!closed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        // Normalize CRLF -> LF and split on SSE blank-line boundary
        const normalized = buffer.replace(/\r\n/g, '\n');
        const frames = normalized.split('\n\n');
        buffer = frames.pop() || '';

        for (const frame of frames) {
          if (!frame.trim() || frame.startsWith(':')) continue;
          const lines = frame.split('\n');
          let eventName = '';
          const dataLines: string[] = [];
          for (const line of lines) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
          if (eventName && eventName !== 'job') continue;
          if (dataLines.length === 0) continue;
          const rawData = dataLines.join('\n');
          try {
            const parsed = JSON.parse(rawData) as Partial<JobRecord> & { id?: string };
            handlers.onUpdate(parsed);
            if (
              parsed.status === 'completed' ||
              parsed.status === 'failed' ||
              parsed.status === 'cancelled'
            ) {
              handlers.onDone?.();
              return;
            }
          } catch {
            // Ignore malformed SSE keep-alive payloads
          }
        }
      }

      if (!closed) {
        handlers.onDone?.();
      }
    } catch (err) {
      if (closed) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      handlers.onError?.(err instanceof Error ? err : new Error('SSE stream disconnected'));
    }
  };

  void run();

  return () => {
    closed = true;
    controller.abort();
  };
}
