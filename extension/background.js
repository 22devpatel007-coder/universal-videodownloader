/**
 * Manifest V3 Background Service Worker (ES Module).
 * Zero mutable global state: all per-tab media lives in chrome.storage.session
 * under `tab_${tabId}` keys (max 25 items per tab), and all settings live in
 * chrome.storage.sync / chrome.storage.local.
 */

import {
  DEFAULT_SETTINGS,
  buildPwaHandoffUrl,
  getPageSupportStatus,
  isYouTubeUrl,
  mergeSettings,
  splitSettingsForStorage,
  validateBackendUrl,
} from './lib/config.js';
import {
  MAX_MEDIA_PER_TAB,
  classifyMedia,
  dedupeAndCap,
  getHeader,
  isDrmRequest,
  isInitOrSegmentUrl,
  meetsSizeFloor,
  parseTotalSize,
  shortDisplayName,
} from './lib/media.js';
import { checkHealth, createJob, getDownloadTicket, pairWithCode } from './lib/api.js';

const SNIFFER_ORIGINS = ['https://*/*', 'http://*/*'];
const SNIFFER_FILTER = { urls: ['http://*/*', 'https://*/*'] };
const BADGE_COLOR = '#181818';

const MENU_IDS = Object.freeze({
  PAGE: 'uvd-send-page',
  LINK: 'uvd-send-link',
  MEDIA: 'uvd-send-media',
});

function tabStorageKey(tabId) {
  return `tab_${tabId}`;
}

async function loadSettings() {
  const [syncData, localData] = await Promise.all([
    chrome.storage.sync.get(null),
    chrome.storage.local.get(null),
  ]);
  return mergeSettings(syncData, localData);
}

async function saveSettings(partial) {
  const current = await loadSettings();
  const next = { ...current, ...partial };
  const { sync, local, removeFromSync } = splitSettingsForStorage(next);
  await Promise.all([
    chrome.storage.sync.set(sync),
    chrome.storage.local.set(local),
    removeFromSync.length > 0 ? chrome.storage.sync.remove(removeFromSync) : Promise.resolve(),
  ]);
  return next;
}

async function getTabMedia(tabId) {
  if (!Number.isInteger(tabId) || tabId < 0) return [];
  const key = tabStorageKey(tabId);
  const result = await chrome.storage.session.get([key]);
  return Array.isArray(result[key]) ? result[key] : [];
}

async function clearTabMedia(tabId) {
  if (!Number.isInteger(tabId) || tabId < 0) return;
  const key = tabStorageKey(tabId);
  await chrome.storage.session.remove([key]);
  await updateTabBadge(tabId, 0);
}

async function updateTabBadge(tabId, count) {
  if (!Number.isInteger(tabId) || tabId < 0) return;
  try {
    const text = count > 0 ? String(count > 99 ? '99+' : count) : '';
    await chrome.action.setBadgeText({ tabId, text });
    if (count > 0) {
      await chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_COLOR });
      if (typeof chrome.action.setBadgeTextColor === 'function') {
        await chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
      }
    }
  } catch {
    // Tab may have closed while updating badge.
  }
}

async function hasSnifferPermission() {
  try {
    return await chrome.permissions.contains({ origins: SNIFFER_ORIGINS });
  } catch {
    return false;
  }
}

function isSnifferAttached() {
  return chrome.webRequest.onHeadersReceived.hasListener(handleHeadersReceived);
}

async function syncSnifferListener() {
  const [hasPermission, settings] = await Promise.all([hasSnifferPermission(), loadSettings()]);
  const shouldAttach = hasPermission && settings.snifferEnabled === true;
  const attached = isSnifferAttached();

  if (shouldAttach && !attached) {
    chrome.webRequest.onHeadersReceived.addListener(handleHeadersReceived, SNIFFER_FILTER, [
      'responseHeaders',
    ]);
  } else if (!shouldAttach && attached) {
    chrome.webRequest.onHeadersReceived.removeListener(handleHeadersReceived);
  }

  return {
    hasHostPermission: hasPermission,
    snifferEnabled: settings.snifferEnabled,
    snifferActive: isSnifferAttached(),
  };
}

function isSameOrigin(urlA, backendOrigin) {
  if (!backendOrigin) return false;
  try {
    return new URL(urlA).origin === backendOrigin;
  } catch {
    return false;
  }
}

function normalizeUrlWithoutHash(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = '';
    return parsed.href;
  } catch {
    return rawUrl || '';
  }
}

/**
 * Passive, read-only webRequest listener. Never blocks or modifies requests.
 * Rejects backend origin, DRM requests, segments/init files, small progressive files,
 * and YouTube traffic when CWS-Safe Mode is enabled.
 */
function handleHeadersReceived(details) {
  if (!details || !Number.isInteger(details.tabId) || details.tabId < 0) return;
  if (details.statusCode !== 200 && details.statusCode !== 206) return;

  // Quick synchronous pre-filters before hitting async storage.
  const url = details.url;
  const headers = Array.isArray(details.responseHeaders) ? details.responseHeaders : [];
  if (isDrmRequest(url, headers)) return;
  if (isInitOrSegmentUrl(url)) return;

  const classified = classifyMedia(url, headers);
  if (!classified) return;

  const contentLength = getHeader(headers, 'content-length');
  const contentRange = getHeader(headers, 'content-range');
  if (!meetsSizeFloor(classified.kind, contentLength, contentRange)) return;

  const sizeBytes = parseTotalSize(contentLength, contentRange);

  void (async () => {
    const settings = await loadSettings();
    if (!settings.snifferEnabled) return;

    const backendCheck = validateBackendUrl(settings.backendUrl);
    if (backendCheck.ok && isSameOrigin(url, backendCheck.origin)) return;

    if (settings.cwsSafeMode) {
      if (
        isYouTubeUrl(url) ||
        isYouTubeUrl(details.initiator) ||
        isYouTubeUrl(details.documentUrl)
      ) {
        return;
      }
      try {
        const tab = await chrome.tabs.get(details.tabId);
        if (tab?.url && isYouTubeUrl(tab.url)) return;
      } catch {
        // Tab may be gone; continue safely.
      }
    }

    const newItem = {
      url,
      kind: classified.kind,
      mimeType: classified.mimeType,
      sizeBytes,
      displayName: shortDisplayName(url),
      pageUrl: details.documentUrl || details.initiator || null,
      detectedAt: Date.now(),
    };

    const existing = await getTabMedia(details.tabId);
    const updated = dedupeAndCap(existing, newItem, MAX_MEDIA_PER_TAB);
    await chrome.storage.session.set({ [tabStorageKey(details.tabId)]: updated });
    await updateTabBadge(details.tabId, updated.length);
  })();
}

function registerContextMenus() {
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    chrome.contextMenus.create({
      id: MENU_IDS.PAGE,
      title: 'Send Page to Universal Downloader',
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: MENU_IDS.LINK,
      title: 'Send Link to Universal Downloader',
      contexts: ['link'],
    });
    chrome.contextMenus.create({
      id: MENU_IDS.MEDIA,
      title: 'Send Media to Universal Downloader',
      contexts: ['video', 'audio'],
    });
  });
}

async function openPwaHandoff(pwaUrl, targetUrl) {
  const handoffUrl = buildPwaHandoffUrl(pwaUrl, targetUrl);
  await chrome.tabs.create({ url: handoffUrl });
  return handoffUrl;
}

async function handleContextMenuAction(info, tab) {
  const settings = await loadSettings();
  let targetUrl = '';
  let kindHint;

  if (info.menuItemId === MENU_IDS.MEDIA) {
    targetUrl = info.srcUrl || '';
    kindHint = info.mediaType === 'audio' ? 'audio' : 'video';
  } else if (info.menuItemId === MENU_IDS.LINK) {
    targetUrl = info.linkUrl || '';
  } else if (info.menuItemId === MENU_IDS.PAGE) {
    targetUrl = info.pageUrl || tab?.url || '';
  }

  const support = getPageSupportStatus(targetUrl, { cwsSafeMode: settings.cwsSafeMode });
  if (!support.supported) return;

  if (settings.preferredAction === 'direct-api') {
    const context = tab?.url && /^https?:\/\//i.test(tab.url) ? { referer: tab.url } : undefined;
    const jobRes = await createJob(fetch, settings, {
      url: targetUrl,
      kind: kindHint,
      title: tab?.title || undefined,
      context,
    });
    if (jobRes.ok) {
      if (jobRes.jobId && Number.isInteger(tab?.id)) {
        try {
          await chrome.action.setBadgeText({ tabId: tab.id, text: 'OK' });
          await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: BADGE_COLOR });
          if (typeof chrome.action.setBadgeTextColor === 'function') {
            await chrome.action.setBadgeTextColor({ tabId: tab.id, color: '#ffffff' });
          }
        } catch {
          // ignore
        }
      }
      return;
    }
  }

  await openPwaHandoff(settings.pwaUrl, targetUrl);
}

async function handleRuntimeMessage(message) {
  if (!message || typeof message.type !== 'string') {
    return { ok: false, errorCode: 'INVALID_MESSAGE', message: 'Missing message type.' };
  }

  switch (message.type) {
    case 'GET_TAB_MEDIA': {
      const tabId = message.tabId;
      const [items, state] = await Promise.all([
        getTabMedia(tabId),
        syncSnifferListener(),
      ]);
      return {
        ok: true,
        items,
        hasHostPermission: state.hasHostPermission,
        snifferEnabled: state.snifferEnabled,
        snifferActive: state.snifferActive,
      };
    }

    case 'CLEAR_TAB_MEDIA': {
      await clearTabMedia(message.tabId);
      return { ok: true };
    }

    case 'CHECK_HEALTH': {
      const stored = await loadSettings();
      const effective = message.settings ? { ...stored, ...message.settings } : stored;
      return await checkHealth(fetch, effective);
    }

    case 'CREATE_JOB': {
      const settings = await loadSettings();
      const payload = message.payload || {};
      const support = getPageSupportStatus(payload.url, { cwsSafeMode: settings.cwsSafeMode });
      if (!support.supported) {
        return {
          ok: false,
          errorCode: support.code || 'UNSUPPORTED_URL',
          status: 0,
          message: support.reason || 'This URL cannot be sent.',
          detail: null,
        };
      }
      return await createJob(fetch, settings, payload);
    }

    case 'OPEN_PWA': {
      const settings = await loadSettings();
      const targetUrl = message.url;
      const pwaUrl = message.pwaUrl || settings.pwaUrl;
      const support = getPageSupportStatus(targetUrl, { cwsSafeMode: settings.cwsSafeMode });
      if (!support.supported) {
        return {
          ok: false,
          errorCode: support.code || 'UNSUPPORTED_URL',
          message: support.reason || 'This URL cannot be opened in the PWA.',
        };
      }
      try {
        const handoffUrl = await openPwaHandoff(pwaUrl, targetUrl);
        return { ok: true, handoffUrl };
      } catch (err) {
        return {
          ok: false,
          errorCode: 'INVALID_URL',
          message: err instanceof Error ? err.message : 'Invalid PWA or target URL.',
        };
      }
    }

    case 'SET_SNIFFER_ENABLED': {
      const wantEnabled = Boolean(message.enabled);
      await saveSettings({ snifferEnabled: wantEnabled });
      const state = await syncSnifferListener();
      return { ok: true, ...state };
    }

    case 'PAIR_WITH_CODE': {
      const stored = await loadSettings();
      const effective = message.backendUrl
        ? { ...stored, backendUrl: message.backendUrl }
        : stored;
      const pairRes = await pairWithCode(fetch, effective, message.code);
      if (!pairRes.ok) return pairRes;

      const patch = { pairingToken: pairRes.token };
      if (message.backendUrl) {
        const urlCheck = validateBackendUrl(message.backendUrl);
        if (urlCheck.ok) {
          patch.backendUrl = urlCheck.url;
        }
      }
      await saveSettings(patch);
      return { ok: true, paired: true, token: pairRes.token };
    }

    case 'START_TICKET_DOWNLOAD': {
      const settings = await loadSettings();
      const ticketRes = await getDownloadTicket(fetch, settings, message.jobId);
      if (!ticketRes.ok) return ticketRes;

      const downloadOptions = {
        url: ticketRes.downloadUrl,
        saveAs: false,
      };
      if (ticketRes.filename) {
        downloadOptions.filename = ticketRes.filename;
      }

      try {
        const downloadId = await chrome.downloads.download(downloadOptions);
        return {
          ok: true,
          downloadId,
          filename: ticketRes.filename,
        };
      } catch (err) {
        return {
          ok: false,
          errorCode: 'DOWNLOAD_ERROR',
          message: err instanceof Error ? err.message : 'Browser failed to start download.',
        };
      }
    }

    default:
      return {
        ok: false,
        errorCode: 'UNKNOWN_MESSAGE',
        message: `Unsupported message type: ${message.type}`,
      };
  }
}

// Configure session storage access level safely.
if (chrome.storage?.session?.setAccessLevel) {
  chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});
}

// Top-level MV3 lifecycle & event listeners.
chrome.runtime.onInstalled.addListener(() => {
  registerContextMenus();
  void (async () => {
    const existingSync = await chrome.storage.sync.get(null);
    if (Object.keys(existingSync).length === 0) {
      const { sync } = splitSettingsForStorage(DEFAULT_SETTINGS);
      await chrome.storage.sync.set(sync);
    }
    await syncSnifferListener();
  })();
});

chrome.runtime.onStartup.addListener(() => {
  void syncSnifferListener();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  void handleContextMenuAction(info, tab);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender || sender.id !== chrome.runtime.id) {
    return false;
  }
  handleRuntimeMessage(message)
    .then((result) => sendResponse(result))
    .catch((err) => {
      sendResponse({
        ok: false,
        errorCode: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : 'Unexpected extension error.',
      });
    });
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void chrome.storage.session.remove([tabStorageKey(tabId), `tab_url_${tabId}`]);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (typeof changeInfo.url === 'string') {
    const key = tabStorageKey(tabId);
    const metaKey = `tab_url_${tabId}`;
    void (async () => {
      const prev = await chrome.storage.session.get([metaKey]);
      const nextNormalized = normalizeUrlWithoutHash(changeInfo.url);
      if (prev[metaKey] !== nextNormalized) {
        await chrome.storage.session.set({ [metaKey]: nextNormalized });
        await chrome.storage.session.remove([key]);
        await updateTabBadge(tabId, 0);
      }
    })();
  }
});

chrome.permissions.onAdded.addListener(() => {
  void syncSnifferListener();
});

chrome.permissions.onRemoved.addListener(() => {
  void syncSnifferListener();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if ((areaName === 'sync' || areaName === 'local') && changes.snifferEnabled) {
    void syncSnifferListener();
  }
});

// Ensure listener state reflects persisted settings whenever the service worker wakes up.
void syncSnifferListener();
