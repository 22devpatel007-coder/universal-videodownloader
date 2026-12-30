import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SIZE_FLOOR_BYTES,
  classifyMedia,
  dedupeAndCap,
  formatBytes,
  isDrmRequest,
  isInitOrSegmentUrl,
  meetsSizeFloor,
  parseMimeType,
  shortDisplayName,
} from '../lib/media.js';

test('parseMimeType strips parameters and normalizes casing', () => {
  assert.equal(parseMimeType('Video/MP4; codecs="avc1.42E01E, mp4a.40.2"'), 'video/mp4');
  assert.equal(parseMimeType('  application/vnd.apple.mpegurl ; charset=utf-8 '), 'application/vnd.apple.mpegurl');
  assert.equal(parseMimeType(''), '');
  assert.equal(parseMimeType(null), '');
  assert.equal(parseMimeType(undefined), '');
});

test('isDrmRequest rejects Widevine, PlayReady, FairPlay, clearkey, license, laurl, and DRM headers', () => {
  assert.equal(isDrmRequest('https://cdn.example.com/widevine/cert'), true);
  assert.equal(isDrmRequest('https://cdn.example.com/playready/rights'), true);
  assert.equal(isDrmRequest('https://cdn.example.com/fairplay/spc'), true);
  assert.equal(isDrmRequest('https://cdn.example.com/clearkey/manifest'), true);
  assert.equal(isDrmRequest('https://cdn.example.com/video/license?token=abc'), true);
  assert.equal(isDrmRequest('https://cdn.example.com/stream?laurl=https://lic.example.com'), true);
  assert.equal(isDrmRequest('skd://asset-123'), true);
  assert.equal(isDrmRequest('https://cdn.example.com/api/getLicense'), true);

  // Header-based detection
  assert.equal(
    isDrmRequest('https://cdn.example.com/stream.mpd', [{ name: 'X-DRM-Token', value: 'secret' }]),
    true,
  );
  assert.equal(
    isDrmRequest('https://cdn.example.com/key', [{ name: 'Content-Type', value: 'application/vnd.apple.mpegurl.key' }]),
    true,
  );
  assert.equal(
    isDrmRequest('https://cdn.example.com/a.mp4', { 'x-widevine-sig': 'abc' }),
    true,
  );

  // Clean non-DRM media should NOT be falsely flagged
  assert.equal(isDrmRequest('https://cdn.example.com/concert-highlights.mp4'), false);
  assert.equal(isDrmRequest('https://cdn.example.com/hls/master.m3u8'), false);
});

test('isInitOrSegmentUrl rejects .ts, init*.m4s, seg*.m4s, and /range/ URLs', () => {
  assert.equal(isInitOrSegmentUrl('https://cdn.example.com/seg_001.ts'), true);
  assert.equal(isInitOrSegmentUrl('https://cdn.example.com/video/init-v1.m4s'), true);
  assert.equal(isInitOrSegmentUrl('https://cdn.example.com/video/init.mp4'), true);
  assert.equal(isInitOrSegmentUrl('https://cdn.example.com/video/seg-0042.m4s?token=x'), true);
  assert.equal(isInitOrSegmentUrl('https://cdn.example.com/video/segment12.m4s'), true);
  assert.equal(isInitOrSegmentUrl('https://cdn.example.com/media/range/0-1024'), true);
  assert.equal(isInitOrSegmentUrl('https://cdn.example.com/media/stream.mp4?range=0-65535'), true);

  // Full playable manifests & files pass
  assert.equal(isInitOrSegmentUrl('https://cdn.example.com/hls/master.m3u8'), false);
  assert.equal(isInitOrSegmentUrl('https://cdn.example.com/dash/manifest.mpd'), false);
  assert.equal(isInitOrSegmentUrl('https://cdn.example.com/videos/movie-1080p.mp4'), false);
  assert.equal(isInitOrSegmentUrl('https://cdn.example.com/audio/podcast.mp3'), false);
});

test('classifyMedia identifies HLS, DASH, video, and audio while rejecting DRM and segments', () => {
  assert.deepEqual(
    classifyMedia('https://cdn.example.com/hls/master.m3u8', [
      { name: 'Content-Type', value: 'application/vnd.apple.mpegurl; charset=utf-8' },
    ]),
    { kind: 'hls', mimeType: 'application/vnd.apple.mpegurl' },
  );

  assert.deepEqual(
    classifyMedia('https://cdn.example.com/hls/playlist.m3u8?auth=1', [
      { name: 'Content-Type', value: 'text/plain' },
    ]),
    { kind: 'hls', mimeType: 'text/plain' },
  );

  assert.deepEqual(
    classifyMedia('https://cdn.example.com/dash/video.mpd', [
      { name: 'Content-Type', value: 'application/dash+xml' },
    ]),
    { kind: 'dash', mimeType: 'application/dash+xml' },
  );

  assert.deepEqual(
    classifyMedia('https://cdn.example.com/files/clip', [
      { name: 'Content-Type', value: 'video/mp4' },
    ]),
    { kind: 'video', mimeType: 'video/mp4' },
  );

  assert.deepEqual(
    classifyMedia('https://cdn.example.com/audio/episode.m4a', [
      { name: 'Content-Type', value: 'audio/mp4' },
    ]),
    { kind: 'audio', mimeType: 'audio/mp4' },
  );

  // Extension fallback with generic octet-stream
  assert.deepEqual(
    classifyMedia('https://cdn.example.com/download/sample.webm', [
      { name: 'Content-Type', value: 'application/octet-stream' },
    ]),
    { kind: 'video', mimeType: 'application/octet-stream' },
  );

  // Rejections
  assert.equal(
    classifyMedia('https://cdn.example.com/seg001.ts', [
      { name: 'Content-Type', value: 'video/mp2t' },
    ]),
    null,
  );
  assert.equal(
    classifyMedia('https://cdn.example.com/widevine/license', [
      { name: 'Content-Type', value: 'application/octet-stream' },
    ]),
    null,
  );
  assert.equal(
    classifyMedia('https://cdn.example.com/video/init.m4s', [
      { name: 'Content-Type', value: 'video/mp4' },
    ]),
    null,
  );
  assert.equal(
    classifyMedia('https://cdn.example.com/index.html', [
      { name: 'Content-Type', value: 'text/html' },
    ]),
    null,
  );
  assert.equal(classifyMedia('chrome://settings', []), null);
});

test('meetsSizeFloor enforces 256 KiB floor on video/audio only, not HLS/DASH', () => {
  assert.equal(SIZE_FLOOR_BYTES, 262144);

  // HLS and DASH always pass regardless of size
  assert.equal(meetsSizeFloor('hls', 1024), true);
  assert.equal(meetsSizeFloor('hls', 0), true);
  assert.equal(meetsSizeFloor('dash', 2048), true);

  // Progressive video/audio
  assert.equal(meetsSizeFloor('video', SIZE_FLOOR_BYTES - 1), false);
  assert.equal(meetsSizeFloor('video', SIZE_FLOOR_BYTES), true);
  assert.equal(meetsSizeFloor('audio', '10000'), false);
  assert.equal(meetsSizeFloor('audio', '300000'), true);
  assert.equal(meetsSizeFloor('video', 0), false);

  // Content-Range takes precedence over partial Content-Length
  assert.equal(meetsSizeFloor('video', 1024, 'bytes 0-1023/5242880'), true);
  assert.equal(meetsSizeFloor('video', 1024, 'bytes 0-1023/102400'), false);
  assert.equal(meetsSizeFloor('video', 400000, 'bytes 0-399999/*'), true);

  // Unknown size passes (chunked streaming)
  assert.equal(meetsSizeFloor('video', null, null), true);
  assert.equal(meetsSizeFloor('audio', undefined, ''), true);
});

test('dedupeAndCap deduplicates by URL without hash, preserves metadata, and caps length', () => {
  const initial = [
    { url: 'https://cdn.example.com/a.mp4#t=10', kind: 'video', sizeBytes: 1024000, mimeType: 'video/mp4', detectedAt: 1 },
    { url: 'https://cdn.example.com/b.m3u8', kind: 'hls', sizeBytes: null, mimeType: 'application/vnd.apple.mpegurl', detectedAt: 2 },
  ];

  // Re-insert matching URL without hash and missing sizeBytes -> preserves existing sizeBytes, moves to top
  const updated = dedupeAndCap(initial, {
    url: 'https://cdn.example.com/a.mp4',
    kind: 'video',
    sizeBytes: null,
    mimeType: 'video/mp4',
    detectedAt: 5,
  });

  assert.equal(updated.length, 2);
  assert.equal(updated[0].sizeBytes, 1024000);
  assert.equal(updated[0].detectedAt, 5);
  assert.equal(updated[1].url, 'https://cdn.example.com/b.m3u8');
  // Original array not mutated
  assert.equal(initial[0].detectedAt, 1);

  // Cap check
  let items = [];
  for (let i = 0; i < 30; i += 1) {
    items = dedupeAndCap(items, { url: `https://cdn.example.com/v${i}.mp4`, kind: 'video' }, 25);
  }
  assert.equal(items.length, 25);
  assert.equal(items[0].url, 'https://cdn.example.com/v29.mp4');
});

test('formatBytes and shortDisplayName produce readable labels', () => {
  assert.equal(formatBytes(null), '—');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1.00 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.00 MB');
  assert.equal(formatBytes(25.5 * 1024 * 1024), '25.5 MB');
  assert.equal(formatBytes(150 * 1024 * 1024), '150 MB');
  assert.equal(formatBytes(1.5 * 1024 * 1024 * 1024), '1.50 GB');

  assert.equal(shortDisplayName('https://cdn.example.com/videos/demo%20clip.mp4?token=123'), 'demo clip.mp4');
  const longName = shortDisplayName(
    'https://cdn.example.com/very-long-descriptive-filename-for-testing-truncation.mp4',
    30,
  );
  assert.equal(longName.endsWith('.mp4'), true);
  assert.ok(longName.length <= 30);
});
