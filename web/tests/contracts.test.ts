import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ERROR_CODE_MAP,
  deriveFilenameFromUrl,
  extractJobError,
  isJobStatusActive,
  normalizeDirectProbeResponse,
  resolveErrorInfo,
  type JobStatus,
} from '../src/api/types.js';
import { filterFormatsByPreset, resolvePresetFormatId } from '../src/utils/format.js';

test('isJobStatusActive matches backend JobStatus enum accurately', () => {
  const active: JobStatus[] = ['queued', 'preparing', 'downloading', 'remuxing'];
  const inactive: JobStatus[] = ['paused', 'completed', 'failed', 'cancelled'];

  for (const status of active) {
    assert.equal(isJobStatusActive(status), true, `expected ${status} to be active`);
  }
  for (const status of inactive) {
    assert.equal(isJobStatusActive(status), false, `expected ${status} to be inactive`);
  }
});

test('extractJobError reads nested job.error payload with flat-field fallback', () => {
  assert.deepEqual(
    extractJobError({
      error: {
        code: 'DRM_PROTECTED',
        message: 'Widevine detected',
        hint: 'Only public media is supported.',
        retryable: false,
      },
      error_code: 'INTERNAL_ERROR',
      error_message: 'Fallback',
    }),
    {
      code: 'DRM_PROTECTED',
      message: 'Widevine detected',
      hint: 'Only public media is supported.',
    }
  );

  assert.deepEqual(
    extractJobError({
      error: null,
      error_code: 'RATE_LIMITED',
      error_message: 'Slow down',
      error_hint: 'Wait 10s',
    }),
    {
      code: 'RATE_LIMITED',
      message: 'Slow down',
      hint: 'Wait 10s',
    }
  );

  assert.equal(extractJobError({ error: null }), null);
});

test('normalizeDirectProbeResponse normalizes backend ProbeInfo and derives filename safely', () => {
  const normalized = normalizeDirectProbeResponse(
    {
      final_url: 'https://cdn.example.com/media/my%20video.mp4?token=abc',
      total_size: 10485760,
      accept_ranges: true,
      etag: '"abc123"',
      last_modified: 'Wed, 30 Dec 2026 00:00:00 GMT',
      content_type: 'video/mp4',
      content_encoding: 'identity',
    },
    'https://example.com/redirect'
  );

  assert.equal(normalized.url, 'https://cdn.example.com/media/my%20video.mp4?token=abc');
  assert.equal(normalized.final_url, 'https://cdn.example.com/media/my%20video.mp4?token=abc');
  assert.equal(normalized.content_length, 10485760);
  assert.equal(normalized.total_size, 10485760);
  assert.equal(normalized.accept_ranges, true);
  assert.equal(normalized.supports_resume, true);
  assert.equal(normalized.filename, 'my video.mp4');
  assert.equal(normalized.content_type, 'video/mp4');
  assert.equal(normalized.content_encoding, 'identity');
  assert.equal(normalized.etag, '"abc123"');

  // Legacy fields fallback and root path filename derivation
  const legacy = normalizeDirectProbeResponse(
    {
      url: 'https://cdn.example.com/',
      content_length: 2048,
      supports_resume: false,
    },
    'https://cdn.example.com/'
  );
  assert.equal(legacy.total_size, 2048);
  assert.equal(legacy.accept_ranges, false);
  assert.equal(legacy.filename, 'download.bin');

  // Malformed percent encoding does not throw
  assert.equal(
    deriveFilenameFromUrl('https://cdn.example.com/bad%E0%A4%A.mp4'),
    'bad%E0%A4%A.mp4'
  );
});

test('filterFormatsByPreset sorts video and audio formats using tbr_kbps fallback', () => {
  const videoFormats = [
    { format_id: 'v-low', ext: 'mp4', height: 1080, fps: 30, vcodec: 'avc1', acodec: 'none', tbr_kbps: 2500 },
    { format_id: 'v-high', ext: 'mp4', height: 1080, fps: 30, vcodec: 'avc1', acodec: 'mp4a', tbr_kbps: 4800 },
    { format_id: 'v-mid', ext: 'webm', height: 1080, fps: 30, vcodec: 'vp9', acodec: 'none', tbr_kbps: 3600 },
  ];
  assert.deepEqual(
    filterFormatsByPreset(videoFormats, '1080p').map((f) => f.format_id),
    ['v-high', 'v-mid', 'v-low']
  );

  const audioFormats = [
    { format_id: 'a-low', ext: 'm4a', vcodec: 'none', acodec: 'mp4a', tbr_kbps: 96 },
    { format_id: 'a-high', ext: 'webm', vcodec: 'none', acodec: 'opus', tbr_kbps: 160 },
  ];
  assert.deepEqual(
    filterFormatsByPreset(audioFormats, 'audio').map((f) => f.format_id),
    ['a-high', 'a-low']
  );
});

test('resolvePresetFormatId prefers muxed format for capped presets and leaves best/audio undefined', () => {
  const formats = [
    { format_id: '137', ext: 'mp4', height: 1080, fps: 60, vcodec: 'avc1', acodec: 'none', tbr_kbps: 5000 },
    { format_id: '22', ext: 'mp4', height: 720, fps: 30, vcodec: 'avc1', acodec: 'mp4a', tbr_kbps: 2200 },
    { format_id: '136', ext: 'mp4', height: 720, fps: 60, vcodec: 'avc1', acodec: 'none', tbr_kbps: 3000 },
  ];
  assert.equal(resolvePresetFormatId(formats, 'best'), undefined);
  assert.equal(resolvePresetFormatId(formats, 'audio'), undefined);
  assert.equal(resolvePresetFormatId(formats, '720p'), '22');
  assert.equal(resolvePresetFormatId(formats, '1080p'), '22');
  assert.equal(resolvePresetFormatId(formats, '360p'), undefined);
});

test('ERROR_CODE_MAP covers all newly added backend/transport error codes', () => {
  const nonRetryableCodes = [
    'INVALID_REQUEST',
    'JOB_NOT_FOUND',
    'JOB_CANCELLED',
    'CONFLICT',
    'RANGE_NOT_SATISFIABLE',
    'NOT_FOUND',
    'INSUFFICIENT_STORAGE',
    'FORBIDDEN',
  ];
  for (const code of nonRetryableCodes) {
    assert.ok(ERROR_CODE_MAP[code], `missing ERROR_CODE_MAP entry for ${code}`);
    assert.equal(resolveErrorInfo(code).action, 'none', `expected ${code} to be non-retryable`);
  }

  const retryableCodes = ['TIMEOUT', 'INTERNAL_ERROR'];
  for (const code of retryableCodes) {
    assert.ok(ERROR_CODE_MAP[code], `missing ERROR_CODE_MAP entry for ${code}`);
    assert.equal(resolveErrorInfo(code).action, 'retry', `expected ${code} to be retryable`);
  }
});
