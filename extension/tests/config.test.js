import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_SETTINGS,
  buildPwaHandoffUrl,
  isSupportedPageUrl,
  isYouTubeUrl,
  mergeSettings,
  splitSettingsForStorage,
  validateBackendUrl,
} from '../lib/config.js';

test('DEFAULT_SETTINGS matches required defaults', () => {
  assert.equal(DEFAULT_SETTINGS.backendMode, 'local');
  assert.equal(DEFAULT_SETTINGS.backendUrl, 'http://127.0.0.1:8787');
  assert.equal(DEFAULT_SETTINGS.pwaUrl, 'https://universal-videodownloader.pages.dev');
  assert.equal(DEFAULT_SETTINGS.pairingToken, '');
  assert.equal(DEFAULT_SETTINGS.rememberTokenInSync, false);
  assert.equal(DEFAULT_SETTINGS.cwsSafeMode, false);
  assert.equal(DEFAULT_SETTINGS.defaultQuality, 'best');
  assert.equal(DEFAULT_SETTINGS.preferredAction, 'handoff-pwa');
  assert.equal(DEFAULT_SETTINGS.snifferEnabled, false);
});

test('validateBackendUrl normalizes valid URLs and rejects unsafe ones', () => {
  const local = validateBackendUrl('http://127.0.0.1:8787/');
  assert.equal(local.ok, true);
  assert.equal(local.url, 'http://127.0.0.1:8787');
  assert.equal(local.isLocal, true);
  assert.equal(local.warning, null);

  const remoteHttps = validateBackendUrl('https://dl.example.com/api///');
  assert.equal(remoteHttps.ok, true);
  assert.equal(remoteHttps.url, 'https://dl.example.com/api');
  assert.equal(remoteHttps.isLocal, false);
  assert.equal(remoteHttps.warning, null);

  const remoteHttp = validateBackendUrl('http://192.168.1.20:8787');
  assert.equal(remoteHttp.ok, true);
  assert.ok(remoteHttp.warning);

  assert.equal(validateBackendUrl('').ok, false);
  assert.equal(validateBackendUrl('javascript:alert(1)').ok, false);
  assert.equal(validateBackendUrl('https://user:pass@example.com').ok, false);
  assert.equal(validateBackendUrl('https://example.com?foo=bar').ok, false);
  assert.equal(validateBackendUrl('https://example.com#hash').ok, false);
  assert.equal(validateBackendUrl('http://remote.example.com', { requireHttps: true }).ok, false);
});

test('isYouTubeUrl and isSupportedPageUrl respect CWS-safe mode and internal URLs', () => {
  assert.equal(isYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), true);
  assert.equal(isYouTubeUrl('https://youtu.be/dQw4w9WgXcQ'), true);
  assert.equal(isYouTubeUrl('https://m.youtube.com/shorts/abc'), true);
  assert.equal(isYouTubeUrl('https://rr1---sn.googlevideo.com/videoplayback'), true);
  assert.equal(isYouTubeUrl('https://notyoutube.com/watch?v=1'), false);

  assert.equal(isSupportedPageUrl('chrome://extensions'), false);
  assert.equal(isSupportedPageUrl('chrome-extension://abcdef/popup.html'), false);
  assert.equal(isSupportedPageUrl('about:blank'), false);
  assert.equal(isSupportedPageUrl('file:///tmp/test.mp4'), false);
  assert.equal(isSupportedPageUrl('https://chromewebstore.google.com/detail/abc'), false);
  assert.equal(isSupportedPageUrl('https://vimeo.com/123456'), true);

  assert.equal(
    isSupportedPageUrl('https://www.youtube.com/watch?v=abc', { cwsSafeMode: false }),
    true,
  );
  assert.equal(
    isSupportedPageUrl('https://www.youtube.com/watch?v=abc', { cwsSafeMode: true }),
    false,
  );
});

test('buildPwaHandoffUrl uses hash fragment only and never puts URL or token in query string', () => {
  const target = 'https://example.com/watch?id=42&lang=en';
  const handoff = buildPwaHandoffUrl('https://universal-videodownloader.pages.dev', target);
  const parsed = new URL(handoff);

  assert.equal(parsed.origin, 'https://universal-videodownloader.pages.dev');
  assert.equal(parsed.search, '');
  assert.equal(
    parsed.hash,
    `#url=${encodeURIComponent(target)}&source=extension`,
  );
  assert.equal(handoff.includes('token'), false);
});

test('splitSettingsForStorage and mergeSettings keep pairingToken local unless opt-in sync', () => {
  const localOnly = splitSettingsForStorage({
    pairingToken: 'secret-123',
    rememberTokenInSync: false,
  });
  assert.equal(localOnly.local.pairingToken, 'secret-123');
  assert.equal('pairingToken' in localOnly.sync, false);
  assert.deepEqual(localOnly.removeFromSync, ['pairingToken']);

  const withSync = splitSettingsForStorage({
    pairingToken: 'secret-123',
    rememberTokenInSync: true,
  });
  assert.equal(withSync.sync.pairingToken, 'secret-123');
  assert.deepEqual(withSync.removeFromSync, []);

  // mergeSettings ignores sync token if rememberTokenInSync is false
  const mergedNoSync = mergeSettings({ pairingToken: 'stale-sync', rememberTokenInSync: false }, {});
  assert.equal(mergedNoSync.pairingToken, '');

  const mergedWithSync = mergeSettings({ pairingToken: 'synced-tok', rememberTokenInSync: true }, {});
  assert.equal(mergedWithSync.pairingToken, 'synced-tok');
});
