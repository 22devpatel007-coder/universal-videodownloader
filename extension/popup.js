import {
  getPageSupportStatus,
  mergeSettings,
} from './lib/config.js';
import { formatBytes, shortDisplayName } from './lib/media.js';

const SNIFFER_ORIGINS = ['https://*/*', 'http://*/*'];

const els = {
  backendModeLabel: document.getElementById('backend-mode-label'),
  healthPill: document.getElementById('health-pill'),
  healthLabel: document.getElementById('health-label'),
  btnSettings: document.getElementById('btn-settings'),
  tabHost: document.getElementById('tab-host'),
  safeModeBadge: document.getElementById('safe-mode-badge'),
  tabTitle: document.getElementById('tab-title'),
  tabUrl: document.getElementById('tab-url'),
  tabDisabledReason: document.getElementById('tab-disabled-reason'),
  btnSendPage: document.getElementById('btn-send-page'),
  btnSendPageLabel: document.getElementById('btn-send-page-label'),
  btnOpenPagePwa: document.getElementById('btn-open-page-pwa'),
  snifferCta: document.getElementById('sniffer-cta'),
  btnEnableSniffer: document.getElementById('btn-enable-sniffer'),
  streamCount: document.getElementById('stream-count'),
  btnToggleSniffer: document.getElementById('btn-toggle-sniffer'),
  btnClearMedia: document.getElementById('btn-clear-media'),
  snifferStatusRow: document.getElementById('sniffer-status-row'),
  snifferStatusDot: document.getElementById('sniffer-status-dot'),
  snifferStatusText: document.getElementById('sniffer-status-text'),
  streamList: document.getElementById('stream-list'),
  streamEmpty: document.getElementById('stream-empty'),
  streamEmptyTitle: document.getElementById('stream-empty-title'),
  streamEmptyHint: document.getElementById('stream-empty-hint'),
  toast: document.getElementById('toast'),
  toastMessage: document.getElementById('toast-message'),
  toastDismiss: document.getElementById('toast-dismiss'),
  toastActions: document.getElementById('toast-actions'),
  toastOpenPwa: document.getElementById('toast-open-pwa'),
  toastOpenSettings: document.getElementById('toast-open-settings'),
};

const state = {
  tab: null,
  settings: null,
  hasHostPermission: false,
  snifferEnabled: false,
  snifferActive: false,
  fallbackUrl: null,
};

async function loadSettings() {
  const [syncData, localData] = await Promise.all([
    chrome.storage.sync.get(null),
    chrome.storage.local.get(null),
  ]);
  return mergeSettings(syncData, localData);
}

function sendMessage(payload) {
  return chrome.runtime.sendMessage(payload);
}

function showToast(message, options = {}) {
  const {
    variant = 'info',
    fallbackUrl = null,
    showActions = false,
    showSettings = showActions,
  } = options;
  els.toastMessage.textContent = message;
  els.toast.classList.remove('hidden', 'toast-error', 'toast-success');
  if (variant === 'error') els.toast.classList.add('toast-error');
  if (variant === 'success') els.toast.classList.add('toast-success');

  state.fallbackUrl = fallbackUrl;
  const shouldShowActions = showActions || showSettings || Boolean(fallbackUrl);
  els.toastActions.classList.toggle('hidden', !shouldShowActions);
  els.toastOpenPwa.classList.toggle('hidden', !fallbackUrl);
  els.toastOpenSettings.classList.toggle('hidden', !showSettings);
}

function hideToast() {
  els.toast.classList.add('hidden');
  state.fallbackUrl = null;
}

function setHealthState(kind, label, title = '') {
  els.healthPill.classList.remove(
    'health-checking',
    'health-online',
    'health-offline',
    'health-auth',
  );
  els.healthPill.classList.add(`health-${kind}`);
  els.healthLabel.textContent = label;
  if (title) els.healthPill.title = title;
}

function formatBackendMode(mode) {
  if (mode === 'cloud') return 'Cloud backend';
  if (mode === 'custom') return 'Custom backend';
  return 'Local backend';
}

function kindLabel(kind) {
  switch (kind) {
    case 'hls':
      return 'HLS';
    case 'dash':
      return 'DASH';
    case 'audio':
      return 'AUDIO';
    case 'video':
    default:
      return 'MP4';
  }
}

function kindClass(kind) {
  switch (kind) {
    case 'hls':
      return 'kind-hls';
    case 'dash':
      return 'kind-dash';
    case 'audio':
      return 'kind-audio';
    case 'video':
    default:
      return 'kind-video';
  }
}

function renderTabCard() {
  const tab = state.tab;
  const settings = state.settings;
  const url = tab?.url || '';

  els.safeModeBadge.classList.toggle('hidden', !settings.cwsSafeMode);

  if (!url) {
    els.tabHost.textContent = 'Unavailable';
    els.tabTitle.textContent = 'No active tab URL';
    els.tabUrl.textContent = '';
  } else {
    try {
      const parsed = new URL(url);
      els.tabHost.textContent = parsed.hostname || parsed.protocol.replace(':', '');
    } catch {
      els.tabHost.textContent = 'Tab';
    }
    els.tabTitle.textContent = tab.title || url;
    els.tabUrl.textContent = url;
  }

  const support = getPageSupportStatus(url, { cwsSafeMode: settings.cwsSafeMode });
  els.btnSendPage.disabled = !support.supported;

  if (!support.supported) {
    els.tabDisabledReason.textContent = support.reason;
    els.tabDisabledReason.classList.remove('hidden');
    els.btnOpenPagePwa.classList.add('hidden');
  } else {
    els.tabDisabledReason.classList.add('hidden');
    if (settings.preferredAction === 'direct-api') {
      els.btnSendPageLabel.textContent = 'Send Page to Backend';
      els.btnOpenPagePwa.classList.remove('hidden');
    } else {
      els.btnSendPageLabel.textContent = 'Send Page to Downloader';
      els.btnOpenPagePwa.classList.add('hidden');
    }
  }
}

function renderSnifferControls() {
  const hasPerm = state.hasHostPermission;
  els.snifferCta.classList.toggle('hidden', hasPerm);
  els.btnToggleSniffer.classList.toggle('hidden', !hasPerm);
  els.snifferStatusRow.classList.toggle('hidden', !hasPerm);

  if (hasPerm) {
    const active = state.snifferActive && state.snifferEnabled;
    els.btnToggleSniffer.textContent = active ? 'Pause' : 'Resume';
    els.snifferStatusDot.classList.toggle('active', active);
    els.snifferStatusText.textContent = active
      ? state.settings.cwsSafeMode
        ? 'Sniffer active (YouTube excluded)'
        : 'Sniffer active — read-only'
      : 'Sniffer paused';
  }
}

function renderStreams(items) {
  const list = Array.isArray(items) ? items : [];
  els.streamCount.textContent = String(list.length);
  els.btnClearMedia.disabled = list.length === 0;
  els.streamList.textContent = '';

  if (list.length === 0) {
    els.streamEmpty.classList.remove('hidden');
    if (!state.hasHostPermission) {
      els.streamEmptyTitle.textContent = 'Automatic detection is off.';
      els.streamEmptyHint.textContent =
        'Enable the optional stream sniffer above, or send the current page directly.';
    } else if (!state.snifferEnabled) {
      els.streamEmptyTitle.textContent = 'Stream sniffer is paused.';
      els.streamEmptyHint.textContent = 'Click Resume to passively detect media on this tab.';
    } else {
      els.streamEmptyTitle.textContent = 'No streams detected on this tab yet.';
      els.streamEmptyHint.textContent =
        'Play media on the page to capture direct HLS, DASH, MP4, or audio URLs.';
    }
    return;
  }

  els.streamEmpty.classList.add('hidden');

  for (const item of list) {
    const row = document.createElement('div');
    row.className = 'stream-item';
    row.setAttribute('role', 'listitem');

    const top = document.createElement('div');
    top.className = 'stream-top';

    const chip = document.createElement('span');
    chip.className = `kind-chip ${kindClass(item.kind)}`;
    chip.textContent = kindLabel(item.kind);

    const info = document.createElement('div');
    info.className = 'stream-info';

    const name = document.createElement('div');
    name.className = 'stream-name';
    name.textContent = item.displayName || shortDisplayName(item.url);
    name.title = item.url;

    const meta = document.createElement('div');
    meta.className = 'stream-meta';
    const metaParts = [];
    if (typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes)) {
      metaParts.push(formatBytes(item.sizeBytes));
    } else if (item.kind === 'hls' || item.kind === 'dash') {
      metaParts.push('Playlist');
    } else {
      metaParts.push('Stream');
    }
    if (item.mimeType) metaParts.push(item.mimeType);
    meta.textContent = metaParts.join(' • ');

    info.appendChild(name);
    info.appendChild(meta);
    top.appendChild(chip);
    top.appendChild(info);

    const actions = document.createElement('div');
    actions.className = 'stream-actions';

    const btnPwa = document.createElement('button');
    btnPwa.type = 'button';
    btnPwa.className = 'btn btn-xs btn-secondary';
    btnPwa.textContent = 'Open in PWA';
    btnPwa.addEventListener('click', () => {
      void handleOpenPwa(item.url);
    });

    const btnDownload = document.createElement('button');
    btnDownload.type = 'button';
    btnDownload.className = 'btn btn-xs btn-primary';
    btnDownload.textContent = 'Download';
    btnDownload.addEventListener('click', () => {
      void handleCreateJob(item.url, {
        kind: item.kind,
        title: item.displayName || state.tab?.title,
        button: btnDownload,
      });
    });

    actions.appendChild(btnPwa);
    actions.appendChild(btnDownload);

    row.appendChild(top);
    row.appendChild(actions);
    els.streamList.appendChild(row);
  }
}

async function refreshHealth() {
  setHealthState('checking', 'Checking…', 'Checking backend health');
  const res = await sendMessage({ type: 'CHECK_HEALTH' });
  if (res?.ok) {
    const version = res.data?.version ? ` (v${res.data.version})` : '';
    setHealthState('online', 'Online', `Backend reachable${version}`);
    return;
  }

  if (
    res?.errorCode === 'UNAUTHORIZED' ||
    res?.errorCode === 'AUTH_REQUIRED' ||
    res?.errorCode === 'FORBIDDEN'
  ) {
    setHealthState('auth', 'Auth', res.message || 'Authentication required');
  } else {
    setHealthState('offline', 'Offline', res?.message || 'Backend unreachable');
  }
}

async function refreshTabMedia() {
  if (!state.tab?.id) return;
  const res = await sendMessage({ type: 'GET_TAB_MEDIA', tabId: state.tab.id });
  if (!res?.ok) return;

  state.hasHostPermission = Boolean(res.hasHostPermission);
  state.snifferEnabled = Boolean(res.snifferEnabled);
  state.snifferActive = Boolean(res.snifferActive);
  renderSnifferControls();
  renderStreams(res.items || []);
}

async function handleOpenPwa(targetUrl) {
  const res = await sendMessage({ type: 'OPEN_PWA', url: targetUrl });
  if (!res?.ok) {
    showToast(res?.message || 'Could not open PWA handoff URL.', { variant: 'error' });
    return;
  }
  window.close();
}

async function handleCreateJob(targetUrl, options = {}) {
  const { kind, title, button = null } = options;
  const originalLabel = button ? button.textContent : '';
  if (button) {
    button.disabled = true;
    button.textContent = 'Sending…';
  }

  try {
    const res = await sendMessage({
      type: 'CREATE_JOB',
      payload: {
        url: targetUrl,
        kind,
        title,
      },
    });

    if (!res?.ok) {
      const isAuthOrOffline =
        res?.errorCode === 'OFFLINE' ||
        res?.errorCode === 'TIMEOUT' ||
        res?.errorCode === 'UNAUTHORIZED' ||
        res?.errorCode === 'AUTH_REQUIRED' ||
        res?.errorCode === 'FORBIDDEN';
      showToast(res?.message || 'Failed to send job to backend.', {
        variant: 'error',
        fallbackUrl: isAuthOrOffline ? targetUrl : null,
        showActions: isAuthOrOffline,
      });
      return;
    }

    showToast('Queued — open PWA to track progress & save', {
      variant: 'success',
      fallbackUrl: targetUrl,
    });
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalLabel;
    }
  }
}

async function handleSendCurrentPage() {
  const url = state.tab?.url;
  if (!url) return;

  if (state.settings.preferredAction === 'direct-api') {
    await handleCreateJob(url, {
      title: state.tab.title,
      button: els.btnSendPage,
    });
    return;
  }

  await handleOpenPwa(url);
}

async function handleEnableSniffer() {
  // MUST invoke chrome.permissions.request directly inside user click gesture.
  let granted = false;
  try {
    granted = await chrome.permissions.request({ origins: SNIFFER_ORIGINS });
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'Permission request failed.', {
      variant: 'error',
    });
    return;
  }

  if (!granted) {
    showToast('Host permission was not granted. Automatic detection remains off.', {
      variant: 'info',
    });
    return;
  }

  const res = await sendMessage({ type: 'SET_SNIFFER_ENABLED', enabled: true });
  if (res?.ok) {
    state.hasHostPermission = Boolean(res.hasHostPermission);
    state.snifferEnabled = Boolean(res.snifferEnabled);
    state.snifferActive = Boolean(res.snifferActive);
    renderSnifferControls();
    await refreshTabMedia();
    showToast('Automatic stream sniffer enabled.', { variant: 'success' });
  }
}

async function handleToggleSniffer() {
  const nextEnabled = !state.snifferEnabled;
  const res = await sendMessage({ type: 'SET_SNIFFER_ENABLED', enabled: nextEnabled });
  if (res?.ok) {
    state.snifferEnabled = Boolean(res.snifferEnabled);
    state.snifferActive = Boolean(res.snifferActive);
    renderSnifferControls();
    await refreshTabMedia();
  }
}

async function handleClearMedia() {
  if (!state.tab?.id) return;
  await sendMessage({ type: 'CLEAR_TAB_MEDIA', tabId: state.tab.id });
  renderStreams([]);
}

function wireEvents() {
  els.btnSettings.addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  els.healthPill.addEventListener('click', () => {
    void refreshHealth();
  });

  els.btnSendPage.addEventListener('click', () => {
    void handleSendCurrentPage();
  });

  els.btnOpenPagePwa.addEventListener('click', () => {
    if (state.tab?.url) void handleOpenPwa(state.tab.url);
  });

  els.btnEnableSniffer.addEventListener('click', () => {
    void handleEnableSniffer();
  });

  els.btnToggleSniffer.addEventListener('click', () => {
    void handleToggleSniffer();
  });

  els.btnClearMedia.addEventListener('click', () => {
    void handleClearMedia();
  });

  els.toastDismiss.addEventListener('click', hideToast);

  els.toastOpenPwa.addEventListener('click', () => {
    if (state.fallbackUrl) void handleOpenPwa(state.fallbackUrl);
  });

  els.toastOpenSettings.addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });
}

async function init() {
  wireEvents();
  const [settings, tabs] = await Promise.all([
    loadSettings(),
    chrome.tabs.query({ active: true, currentWindow: true }),
  ]);

  state.settings = settings;
  state.tab = tabs[0] || null;
  els.backendModeLabel.textContent = formatBackendMode(settings.backendMode);

  renderTabCard();
  await Promise.all([refreshHealth(), refreshTabMedia()]);
}

void init();
