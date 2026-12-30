import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterFormatsByPreset,
  formatBytes,
  formatDuration,
  formatEta,
  isHdrFormat,
  isValidHttpUrl,
  looksLikeDirectMediaUrl,
  normalizeAudioCodec,
  normalizeVideoCodec,
  parseHashPayload,
} from '../src/utils/format.js';
import { resolveErrorInfo } from '../src/api/types.js';

test('formatBytes formats sizes cleanly', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024 * 1024 * 12.5), '12.5 MB');
  assert.equal(formatBytes(1024 ** 3 * 2.4), '2.40 GB');
  assert.equal(formatBytes(null), '—');
});

test('formatDuration and formatEta handle hours, minutes, and seconds', () => {
  assert.equal(formatDuration(65), '1:05');
  assert.equal(formatDuration(3661), '1:01:01');
  assert.equal(formatEta(0.5), '<1s');
  assert.equal(formatEta(125), '2m 5s');
  assert.equal(formatEta(3720), '1h 2m');
});

test('parseHashPayload extracts valid http/https URLs and source, rejects javascript:', () => {
  const valid = parseHashPayload('#url=https%3A%2F%2Fexample.com%2Fwatch%3Fv%3D123&source=extension');
  assert.equal(valid.url, 'https://example.com/watch?v=123');
  assert.equal(valid.source, 'extension');

  const unsafe = parseHashPayload('#url=javascript%3Aalert(1)&source=extension');
  assert.equal(unsafe.url, null);
});

test('isValidHttpUrl and looksLikeDirectMediaUrl behave accurately', () => {
  assert.equal(isValidHttpUrl('https://example.com/video.mp4'), true);
  assert.equal(isValidHttpUrl('ftp://example.com/video.mp4'), false);
  assert.equal(looksLikeDirectMediaUrl('https://cdn.example.com/file.mp4?sig=abc'), true);
  assert.equal(looksLikeDirectMediaUrl('https://example.com/watch?v=1'), false);
});

test('codec normalizers and HDR detection produce crisp badges', () => {
  assert.equal(normalizeVideoCodec('av01.0.09M.08'), 'AV1');
  assert.equal(normalizeVideoCodec('vp09.00.51.08'), 'VP9');
  assert.equal(normalizeVideoCodec('avc1.640028'), 'H.264');
  assert.equal(normalizeAudioCodec('mp4a.40.2'), 'AAC');
  assert.equal(normalizeAudioCodec('opus'), 'Opus');
  assert.equal(isHdrFormat({ format_id: '337', ext: 'webm', dynamic_range: 'HDR10' }), true);
  assert.equal(isHdrFormat({ format_id: '137', ext: 'mp4', dynamic_range: 'SDR' }), false);
});

test('filterFormatsByPreset respects resolution caps and audio-only', () => {
  const formats = [
    { format_id: '1', ext: 'mp4', height: 2160, vcodec: 'av01', acodec: 'none', fps: 60 },
    { format_id: '2', ext: 'mp4', height: 1080, vcodec: 'avc1', acodec: 'mp4a', fps: 30 },
    { format_id: '3', ext: 'webm', vcodec: 'none', acodec: 'opus', abr: 160 },
  ];
  assert.deepEqual(
    filterFormatsByPreset(formats, '1080p').map((f) => f.format_id),
    ['2']
  );
  assert.deepEqual(
    filterFormatsByPreset(formats, 'audio').map((f) => f.format_id),
    ['3']
  );
});

test('resolveErrorInfo maps canonical backend codes', () => {
  const drm = resolveErrorInfo('DRM_PROTECTED');
  assert.equal(drm.title, 'DRM-Protected Stream');
  const cloudCookies = resolveErrorInfo('COOKIES_DISABLED_IN_CLOUD');
  assert.equal(cloudCookies.action, 'enable-local');
  const unauth = resolveErrorInfo('UNAUTHORIZED');
  assert.equal(unauth.action, 'pair');
});
