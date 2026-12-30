import test from 'node:test';
import assert from 'node:assert/strict';

import {
  checkHealth,
  createJob,
  getDownloadTicket,
  pairWithCode,
} from '../lib/api.js';

const FORBIDDEN_HEADERS = ['referer', 'origin', 'cookie', 'user-agent'];

function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  return { fn, calls };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
  };
}

test('checkHealth sends X-Companion-Token when configured and omits it when empty', async () => {
  const withToken = mockFetch(() => jsonResponse({ status: 'ok', version: '1.0.0' }));
  const res1 = await checkHealth(withToken.fn, {
    backendUrl: 'http://127.0.0.1:8787/',
    pairingToken: 'tok_abc',
  });
  assert.equal(res1.ok, true);
  assert.equal(withToken.calls[0].url, 'http://127.0.0.1:8787/api/health');
  assert.equal(withToken.calls[0].init.headers['X-Companion-Token'], 'tok_abc');

  const withoutToken = mockFetch(() => jsonResponse({ status: 'ok' }));
  const res2 = await checkHealth(withoutToken.fn, {
    backendUrl: 'http://127.0.0.1:8787',
    pairingToken: '   ',
  });
  assert.equal(res2.ok, true);
  assert.equal('X-Companion-Token' in withoutToken.calls[0].init.headers, false);
});

test('pairWithCode validates 6-digit codes and exchanges them via POST /api/pair', async () => {
  const invalid = await pairWithCode(
    async () => {
      throw new Error('should not fetch');
    },
    { backendUrl: 'http://127.0.0.1:8787' },
    '12ab',
  );
  assert.equal(invalid.ok, false);
  assert.equal(invalid.errorCode, 'INVALID_CODE');

  const valid = mockFetch(() => jsonResponse({ token: 'paired_token_xyz' }));
  const res = await pairWithCode(
    valid.fn,
    { backendUrl: 'http://127.0.0.1:8787' },
    '123 456',
  );
  assert.equal(res.ok, true);
  assert.equal(res.token, 'paired_token_xyz');
  assert.equal(valid.calls[0].url, 'http://127.0.0.1:8787/api/pair');
  assert.equal(valid.calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(valid.calls[0].init.body), { code: '123456' });
});

test('createJob maps extension fields to backend CreateJobPayload and omits dead fields', async () => {
  const mock = mockFetch(() => jsonResponse({ id: 'job_42', status: 'queued' }, 201));

  const res = await createJob(
    mock.fn,
    {
      backendUrl: 'http://127.0.0.1:8787',
      pairingToken: 'tok_secret',
      defaultQuality: '1080p',
    },
    {
      url: 'https://cdn.example.com/hls/master.m3u8',
      kind: 'hls',
      quality: '720p',
      format: 'MP4',
      title: 'Demo Stream',
      format_id: 'bestvideo+bestaudio',
      use_direct_range: true,
      context: {
        referer: 'https://media.example.com/watch/1',
        origin: 'https://media.example.com',
      },
    },
  );

  assert.equal(res.ok, true);
  assert.equal(res.jobId, 'job_42');

  const req = mock.calls[0];
  assert.equal(req.url, 'http://127.0.0.1:8787/api/jobs');
  assert.equal(req.init.method, 'POST');
  assert.equal(req.init.headers['X-Companion-Token'], 'tok_secret');
  assert.equal(req.init.headers['Content-Type'], 'application/json');

  for (const headerName of Object.keys(req.init.headers)) {
    assert.equal(
      FORBIDDEN_HEADERS.includes(headerName.toLowerCase()),
      false,
      `Forbidden header ${headerName} must never be set`,
    );
  }

  const body = JSON.parse(req.init.body);
  assert.deepEqual(body, {
    url: 'https://cdn.example.com/hls/master.m3u8',
    audio_only: false,
    title: 'Demo Stream',
    format_id: 'bestvideo+bestaudio',
    container: 'mp4',
    use_direct_range: true,
  });
  assert.equal('quality' in body, false);
  assert.equal('kind' in body, false);
  assert.equal('context' in body, false);
  assert.equal('format' in body, false);
});

test('createJob maps audio quality/kind to audio_only and validates container allowlist', async () => {
  const mock = mockFetch(() => jsonResponse({ id: 'job_audio', status: 'queued' }, 201));

  await createJob(
    mock.fn,
    { backendUrl: 'http://127.0.0.1:8787', defaultQuality: 'audio' },
    { url: 'https://cdn.example.com/track.m4a', format: 'm4a' },
  );
  assert.deepEqual(JSON.parse(mock.calls[0].init.body), {
    url: 'https://cdn.example.com/track.m4a',
    audio_only: true,
    container: 'm4a',
  });

  await createJob(
    mock.fn,
    { backendUrl: 'http://127.0.0.1:8787', defaultQuality: 'best' },
    { url: 'https://cdn.example.com/podcast.mp3', kind: 'audio', format: 'mp3' },
  );
  assert.deepEqual(JSON.parse(mock.calls[1].init.body), {
    url: 'https://cdn.example.com/podcast.mp3',
    audio_only: true,
    container: 'mp3',
  });

  await createJob(
    mock.fn,
    { backendUrl: 'http://127.0.0.1:8787', defaultQuality: 'best' },
    { url: 'https://cdn.example.com/video.mkv', quality: 'audio', format: 'original' },
  );
  assert.deepEqual(JSON.parse(mock.calls[2].init.body), {
    url: 'https://cdn.example.com/video.mkv',
    audio_only: true,
  });

  await createJob(
    mock.fn,
    { backendUrl: 'http://127.0.0.1:8787', defaultQuality: 'best' },
    { url: 'https://cdn.example.com/video.webm', format: 'avi' },
  );
  assert.deepEqual(JSON.parse(mock.calls[3].init.body), {
    url: 'https://cdn.example.com/video.webm',
    audio_only: false,
  });
});

test('getDownloadTicket uses /download-ticket without empty body and falls back to /file?ticket=', async () => {
  const rel = mockFetch(() =>
    jsonResponse({
      ticket: 'tkt_1',
      expires_in_secs: 60,
      remaining_uses: 3,
      url: '/api/jobs/job%2Fwith%20spaces/file?token=tkt_1',
      filename: 'video.mp4',
    }),
  );
  const res1 = await getDownloadTicket(
    rel.fn,
    { backendUrl: 'http://127.0.0.1:8787', pairingToken: 'tok_1' },
    'job/with spaces',
  );
  assert.equal(res1.ok, true);
  assert.equal(
    rel.calls[0].url,
    'http://127.0.0.1:8787/api/jobs/job%2Fwith%20spaces/download-ticket',
  );
  assert.equal(rel.calls[0].init.method, 'POST');
  assert.equal(rel.calls[0].init.body, undefined);
  assert.equal('Content-Type' in rel.calls[0].init.headers, false);
  assert.equal(
    res1.downloadUrl,
    'http://127.0.0.1:8787/api/jobs/job%2Fwith%20spaces/file?token=tkt_1',
  );
  assert.equal(res1.filename, 'video.mp4');

  const ticketOnly = mockFetch(() => jsonResponse({ ticket: 'tkt 2/a' }));
  const res2 = await getDownloadTicket(
    ticketOnly.fn,
    { backendUrl: 'http://127.0.0.1:8787' },
    'job/2',
  );
  assert.equal(res2.ok, true);
  assert.equal(ticketOnly.calls[0].url, 'http://127.0.0.1:8787/api/jobs/job%2F2/download-ticket');
  assert.equal(
    res2.downloadUrl,
    'http://127.0.0.1:8787/api/jobs/job%2F2/file?ticket=tkt%202%2Fa',
  );
});

test('API helpers unwrap nested backend error envelopes without overwriting codes', async () => {
  const ssrf = await createJob(
    () =>
      jsonResponse(
        {
          error: {
            code: 'SSRF_BLOCKED',
            message: 'Private network targets are not allowed',
            retryable: false,
            hint: 'Use a public http:// or https:// media URL.',
          },
        },
        403,
      ),
    { backendUrl: 'http://127.0.0.1:8787' },
    { url: 'http://169.254.169.254/latest/meta-data' },
  );
  assert.equal(ssrf.ok, false);
  assert.equal(ssrf.status, 403);
  assert.equal(ssrf.errorCode, 'SSRF_BLOCKED');
  assert.equal(ssrf.message, 'Private network targets are not allowed');
  assert.equal(ssrf.detail, 'Private network targets are not allowed');
  assert.equal(ssrf.hint, 'Use a public http:// or https:// media URL.');
  assert.equal(ssrf.retryable, false);

  const cookiesDisabled = await createJob(
    () =>
      jsonResponse(
        {
          error: {
            code: 'COOKIES_DISABLED_IN_CLOUD',
            message: 'Cookies are disabled in cloud mode',
            retryable: false,
            hint: 'Use a local backend to supply cookies.',
          },
        },
        403,
      ),
    { backendUrl: 'http://127.0.0.1:8787' },
    { url: 'https://example.com/private.mp4', cookies_txt: '# Netscape HTTP Cookie File' },
  );
  assert.equal(cookiesDisabled.ok, false);
  assert.equal(cookiesDisabled.errorCode, 'COOKIES_DISABLED_IN_CLOUD');
  assert.equal(cookiesDisabled.message, 'Cookies are disabled in cloud mode');
  assert.equal(cookiesDisabled.hint, 'Use a local backend to supply cookies.');
  assert.equal(cookiesDisabled.retryable, false);

  const locked = await pairWithCode(
    () =>
      jsonResponse(
        {
          error: {
            code: 'PAIRING_LOCKED',
            message: 'Too many failed pairing attempts',
            retryable: true,
            hint: 'Wait before trying again.',
            retry_after_secs: 60,
          },
        },
        429,
      ),
    { backendUrl: 'http://127.0.0.1:8787' },
    '123456',
  );
  assert.equal(locked.ok, false);
  assert.equal(locked.status, 429);
  assert.equal(locked.errorCode, 'PAIRING_LOCKED');
  assert.equal(locked.message, 'Too many failed pairing attempts');
  assert.equal(locked.hint, 'Wait before trying again.');
  assert.equal(locked.retryable, true);
  assert.equal(locked.retryAfterSecs, 60);

  const unauth = await checkHealth(
    () =>
      jsonResponse(
        {
          error: {
            code: 'UNAUTHORIZED',
            message: 'Missing companion token',
            retryable: false,
          },
        },
        401,
      ),
    { backendUrl: 'http://127.0.0.1:8787' },
  );
  assert.equal(unauth.ok, false);
  assert.equal(unauth.errorCode, 'UNAUTHORIZED');
  assert.equal(unauth.message, 'Missing companion token');
  assert.equal(unauth.retryable, false);
  assert.equal(unauth.hint, null);
});

test('API helpers map flat errors, HTTP fallbacks, offline failures, timeouts, and non-JSON cleanly', async () => {
  const err401 = await checkHealth(
    () => jsonResponse({ error: 'Token expired' }, 401),
    { backendUrl: 'http://127.0.0.1:8787' },
  );
  assert.equal(err401.ok, false);
  assert.equal(err401.errorCode, 'AUTH_REQUIRED');
  assert.equal(err401.message, 'Token expired');

  const err403 = await createJob(
    () => jsonResponse({}, 403),
    { backendUrl: 'http://127.0.0.1:8787' },
    { url: 'https://example.com/v.mp4' },
  );
  assert.equal(err403.ok, false);
  assert.equal(err403.errorCode, 'FORBIDDEN');

  const err429 = await checkHealth(
    () => jsonResponse({}, 429),
    { backendUrl: 'http://127.0.0.1:8787' },
  );
  assert.equal(err429.errorCode, 'RATE_LIMITED');

  const err500 = await checkHealth(
    () => jsonResponse({ message: 'Internal boom' }, 500),
    { backendUrl: 'http://127.0.0.1:8787' },
  );
  assert.equal(err500.errorCode, 'SERVER_ERROR');

  const offline = await checkHealth(
    async () => {
      throw new TypeError('Failed to fetch');
    },
    { backendUrl: 'http://127.0.0.1:8787' },
  );
  assert.equal(offline.errorCode, 'OFFLINE');

  const timeout = await checkHealth(
    async () => {
      const e = new Error('The operation was aborted.');
      e.name = 'AbortError';
      throw e;
    },
    { backendUrl: 'http://127.0.0.1:8787' },
  );
  assert.equal(timeout.errorCode, 'TIMEOUT');

  const badJson = await checkHealth(
    async () => ({
      ok: true,
      status: 200,
      async text() {
        return '<html>not json</html>';
      },
    }),
    { backendUrl: 'http://127.0.0.1:8787' },
  );
  assert.equal(badJson.errorCode, 'INVALID_RESPONSE');
});
