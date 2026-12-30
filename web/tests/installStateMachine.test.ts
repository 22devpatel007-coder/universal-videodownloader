import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deriveInstallState,
  detectIosSafari,
  matchesRelatedWebApp,
} from '../src/pwa/installStateMachine.js';

test('deriveInstallState prioritizes standalone over all other signals', () => {
  const state = deriveInstallState({
    isStandalone: true,
    isInstalledRelatedApp: true,
    justInstalled: true,
    hasDeferredPrompt: true,
    isIosSafari: true,
  });
  assert.equal(state, 'standalone');
});

test('deriveInstallState detects installed-detected when related app matches or just installed', () => {
  assert.equal(
    deriveInstallState({
      isStandalone: false,
      isInstalledRelatedApp: true,
      justInstalled: false,
      hasDeferredPrompt: true,
      isIosSafari: false,
    }),
    'installed-detected'
  );
  assert.equal(
    deriveInstallState({
      isStandalone: false,
      isInstalledRelatedApp: false,
      justInstalled: true,
      hasDeferredPrompt: false,
      isIosSafari: false,
    }),
    'installed-detected'
  );
});

test('deriveInstallState returns prompt-ready when deferred prompt exists and not installed', () => {
  assert.equal(
    deriveInstallState({
      isStandalone: false,
      isInstalledRelatedApp: false,
      justInstalled: false,
      hasDeferredPrompt: true,
      isIosSafari: true,
    }),
    'prompt-ready'
  );
});

test('deriveInstallState returns manual-ios only on iOS Safari without prompt/install', () => {
  assert.equal(
    deriveInstallState({
      isStandalone: false,
      isInstalledRelatedApp: false,
      justInstalled: false,
      hasDeferredPrompt: false,
      isIosSafari: true,
    }),
    'manual-ios'
  );
});

test('deriveInstallState returns hidden when no install signal is available (post-uninstall safe)', () => {
  assert.equal(
    deriveInstallState({
      isStandalone: false,
      isInstalledRelatedApp: false,
      justInstalled: false,
      hasDeferredPrompt: false,
      isIosSafari: false,
    }),
    'hidden'
  );
});

test('detectIosSafari identifies iPhone/iPad Safari and excludes Chrome/Firefox/Desktop', () => {
  const iphoneSafari =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
  const iphoneChrome =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1';
  const macDesktop =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';

  assert.equal(detectIosSafari(iphoneSafari, 5), true);
  assert.equal(detectIosSafari(iphoneChrome, 5), false);
  assert.equal(detectIosSafari(macDesktop, 0), false);
  assert.equal(detectIosSafari(macDesktop, 5), true); // iPadOS desktop UA
});

test('matchesRelatedWebApp matches webapp platform by id or origin', () => {
  assert.equal(
    matchesRelatedWebApp(
      [{ platform: 'webapp', id: '/', url: 'https://universal-videodownloader.pages.dev/manifest.webmanifest' }],
      'https://universal-videodownloader.pages.dev',
      '/'
    ),
    true
  );
  assert.equal(
    matchesRelatedWebApp([{ platform: 'play', id: 'com.example.other' }], 'https://example.com', '/'),
    false
  );
  assert.equal(matchesRelatedWebApp([], 'https://universal-videodownloader.pages.dev', '/'), false);
});
