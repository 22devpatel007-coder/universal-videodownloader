import {
  DEFAULT_LOCAL_BACKEND_URL,
  DEFAULT_SETTINGS,
  mergeSettings,
  splitSettingsForStorage,
  validateBackendUrl,
  validatePwaUrl,
} from './lib/config.js';

const SNIFFER_ORIGINS = ['https://*/*', 'http://*/*'];

const els = {
  extVersion: document.getElementById('ext-version'),
  extensionId: document.getElementById('extension-id'),
  btnCopyId: document.getElementById('btn-copy-id'),
  originPreview: document.getElementById('origin-preview'),
  backendMode: document.getElementById('backend-mode'),
  backendUrl: document.getElementById('backend-url'),
  backendUrlFeedback: document.getElementById('backend-url-feedback'),
  pwaUrl: document.getElementById('pwa-url'),
  pwaUrlFeedback: document.getElementById('pwa-url-feedback'),
  btnTestConnection: document.getElementById('btn-test-connection'),
  connectionStatus: document.getElementById('connection-status'),
  pairingCode: document.getElementById('pairing-code'),
  btnPair: document.getElementById('btn-pair'),
  pairFeedback: document.getElementById('pair-feedback'),
  pairingToken: document.getElementById('pairing-token'),
  btnToggleToken: document.getElementById('btn-toggle-token'),
  btnClearToken: document.getElementById('btn-clear-token'),
  rememberTokenSync: document.getElementById('remember-token-sync'),
  syncWarning: document.getElementById('sync-warning'),
  defaultQuality: document.getElementById('default-quality'),
  preferredAction: document.getElementById('preferred-action'),
  cwsSafeMode: document.getElementById('cws-safe-mode'),
  snifferEnabled: document.getElementById('sniffer-enabled'),
  snifferPermNote: document.getElementById('sniffer-perm-note'),
  btnReset: document.getElementById('btn-reset'),
  btnSave: document.getElementById('btn-save'),
  saveStatus: document.getElementById('save-status'),
};

function setFeedback(el, message, kind = 'ok') {
  if (!message) {
    el.textContent = '';
    el.classList.add('hidden');
    el.classList.remove('field-error', 'field-warning', 'field-ok');
    return;
  }
  el.textContent = message;
  el.classList.remove('hidden', 'field-error', 'field-warning', 'field-ok');
  el.classList.add(`field-${kind}`);
}

function setConnectionStatus(message, kind = 'ok') {
  els.connectionStatus.textContent = message;
  els.connectionStatus.classList.remove('hidden', 'status-ok', 'status-error', 'status-warning');
  els.connectionStatus.classList.add(`status-${kind}`);
}

function setSaveStatus(message, isError = false) {
  els.saveStatus.textContent = message;
  els.saveStatus.classList.toggle('is-error', isError);
}

async function loadSettings() {
  const [syncData, localData] = await Promise.all([
    chrome.storage.sync.get(null),
    chrome.storage.local.get(null),
  ]);
  return mergeSettings(syncData, localData);
}

async function persistSettings(settings) {
  const { sync, local, removeFromSync } = splitSettingsForStorage(settings);
  await Promise.all([
    chrome.storage.sync.set(sync),
    chrome.storage.local.set(local),
    removeFromSync.length > 0 ? chrome.storage.sync.remove(removeFromSync) : Promise.resolve(),
  ]);
}

function populateForm(settings) {
  els.backendMode.value = settings.backendMode;
  els.backendUrl.value = settings.backendUrl;
  els.pwaUrl.value = settings.pwaUrl;
  els.pairingToken.value = settings.pairingToken || '';
  els.rememberTokenSync.checked = Boolean(settings.rememberTokenInSync);
  els.syncWarning.classList.toggle('hidden', !els.rememberTokenSync.checked);
  els.defaultQuality.value = settings.defaultQuality;
  els.preferredAction.value = settings.preferredAction;
  els.cwsSafeMode.checked = Boolean(settings.cwsSafeMode);
  els.snifferEnabled.checked = Boolean(settings.snifferEnabled);
  validateBackendField();
  validatePwaField();
}

function readFormSettings() {
  return {
    backendMode: els.backendMode.value,
    backendUrl: els.backendUrl.value.trim(),
    pwaUrl: els.pwaUrl.value.trim(),
    pairingToken: els.pairingToken.value.trim(),
    rememberTokenInSync: els.rememberTokenSync.checked,
    defaultQuality: els.defaultQuality.value,
    preferredAction: els.preferredAction.value,
    cwsSafeMode: els.cwsSafeMode.checked,
    snifferEnabled: els.snifferEnabled.checked,
  };
}

function validateBackendField() {
  const res = validateBackendUrl(els.backendUrl.value);
  if (!res.ok) {
    setFeedback(els.backendUrlFeedback, res.error, 'error');
    return null;
  }
  if (res.warning) {
    setFeedback(els.backendUrlFeedback, res.warning, 'warning');
  } else {
    setFeedback(els.backendUrlFeedback, '', 'ok');
  }
  return res;
}

function validatePwaField() {
  const res = validatePwaUrl(els.pwaUrl.value);
  if (!res.ok) {
    setFeedback(els.pwaUrlFeedback, res.error, 'error');
    return null;
  }
  if (res.warning) {
    setFeedback(els.pwaUrlFeedback, res.warning, 'warning');
  } else {
    setFeedback(els.pwaUrlFeedback, '', 'ok');
  }
  return res;
}

async function updateSnifferPermissionNote() {
  let granted = false;
  try {
    granted = await chrome.permissions.contains({ origins: SNIFFER_ORIGINS });
  } catch {
    granted = false;
  }
  els.snifferPermNote.textContent = granted
    ? 'Optional host permission granted. Sniffer runs strictly read-only.'
    : 'Optional host permission not yet granted. Enabling this toggle will prompt for permission.';
}

async function handleCopyId() {
  const id = chrome.runtime.id;
  try {
    await navigator.clipboard.writeText(id);
    els.btnCopyId.textContent = 'Copied!';
    setTimeout(() => {
      els.btnCopyId.textContent = 'Copy ID';
    }, 1500);
  } catch {
    els.extensionId.select();
    document.execCommand('copy');
    els.btnCopyId.textContent = 'Copied!';
    setTimeout(() => {
      els.btnCopyId.textContent = 'Copy ID';
    }, 1500);
  }
}

function handleBackendModeChange() {
  const mode = els.backendMode.value;
  if (mode === 'local') {
    els.backendUrl.value = DEFAULT_LOCAL_BACKEND_URL;
  } else if (mode === 'cloud' && els.backendUrl.value.trim() === DEFAULT_LOCAL_BACKEND_URL) {
    els.backendUrl.value = '';
    els.backendUrl.placeholder = 'https://your-backend.example.com';
  }
  validateBackendField();
  setSaveStatus('');
}

async function handleTestConnection() {
  const backendCheck = validateBackendField();
  if (!backendCheck) {
    setConnectionStatus('Fix Backend URL first.', 'error');
    return;
  }

  els.btnTestConnection.disabled = true;
  setConnectionStatus('Checking…', 'warning');

  try {
    const start = performance.now();
    const res = await chrome.runtime.sendMessage({
      type: 'CHECK_HEALTH',
      settings: {
        backendUrl: backendCheck.url,
        pairingToken: els.pairingToken.value.trim(),
      },
    });
    const elapsed = Math.round(performance.now() - start);

    if (res?.ok) {
      const version = res.data?.version ? ` v${res.data.version}` : '';
      setConnectionStatus(`Connected${version} (${elapsed} ms)`, 'ok');
    } else if (
      res?.errorCode === 'UNAUTHORIZED' ||
      res?.errorCode === 'AUTH_REQUIRED' ||
      res?.errorCode === 'FORBIDDEN'
    ) {
      setConnectionStatus(res.message || 'Authentication required.', 'warning');
    } else {
      setConnectionStatus(res?.message || 'Backend unreachable.', 'error');
    }
  } finally {
    els.btnTestConnection.disabled = false;
  }
}

async function handlePair() {
  const backendCheck = validateBackendField();
  if (!backendCheck) {
    setFeedback(els.pairFeedback, 'Enter a valid Backend URL before pairing.', 'error');
    return;
  }

  const code = els.pairingCode.value.trim();
  els.btnPair.disabled = true;
  setFeedback(els.pairFeedback, 'Exchanging pairing code…', 'ok');

  try {
    const res = await chrome.runtime.sendMessage({
      type: 'PAIR_WITH_CODE',
      code,
      backendUrl: backendCheck.url,
    });

    if (!res?.ok) {
      setFeedback(els.pairFeedback, res?.message || 'Pairing failed.', 'error');
      return;
    }

    els.pairingToken.value = res.token || '';
    els.pairingCode.value = '';
    setFeedback(
      els.pairFeedback,
      els.rememberTokenSync.checked
        ? 'Paired! Token saved locally (and synced).'
        : 'Paired! Token saved locally on this device.',
      'ok',
    );
  } finally {
    els.btnPair.disabled = false;
  }
}

async function handleSnifferToggleChange() {
  const wantEnabled = els.snifferEnabled.checked;

  if (wantEnabled) {
    let granted = false;
    try {
      granted = await chrome.permissions.request({ origins: SNIFFER_ORIGINS });
    } catch {
      granted = false;
    }
    if (!granted) {
      els.snifferEnabled.checked = false;
      setSaveStatus('Host permission declined — sniffer stays off.', true);
      await updateSnifferPermissionNote();
      return;
    }
  }

  await chrome.runtime.sendMessage({ type: 'SET_SNIFFER_ENABLED', enabled: wantEnabled });
  await updateSnifferPermissionNote();
  setSaveStatus(wantEnabled ? 'Sniffer enabled.' : 'Sniffer disabled.');
}

async function handleSave() {
  const backendCheck = validateBackendField();
  const pwaCheck = validatePwaField();
  if (!backendCheck || !pwaCheck) {
    setSaveStatus('Fix highlighted URL errors before saving.', true);
    return;
  }

  const form = readFormSettings();
  form.backendUrl = backendCheck.url;
  form.pwaUrl = pwaCheck.url;

  els.btnSave.disabled = true;
  try {
    await persistSettings(form);
    await chrome.runtime.sendMessage({ type: 'SET_SNIFFER_ENABLED', enabled: form.snifferEnabled });
    els.backendUrl.value = form.backendUrl;
    els.pwaUrl.value = form.pwaUrl;
    setSaveStatus('Settings saved.');
  } catch (err) {
    setSaveStatus(err instanceof Error ? err.message : 'Failed to save settings.', true);
  } finally {
    els.btnSave.disabled = false;
  }
}

async function handleReset() {
  populateForm(DEFAULT_SETTINGS);
  await persistSettings(DEFAULT_SETTINGS);
  await chrome.runtime.sendMessage({ type: 'SET_SNIFFER_ENABLED', enabled: false });
  await updateSnifferPermissionNote();
  setSaveStatus('Defaults restored.');
}

function wireEvents() {
  els.btnCopyId.addEventListener('click', () => {
    void handleCopyId();
  });
  els.backendMode.addEventListener('change', handleBackendModeChange);
  els.backendUrl.addEventListener('input', () => {
    validateBackendField();
    setSaveStatus('');
  });
  els.pwaUrl.addEventListener('input', () => {
    validatePwaField();
    setSaveStatus('');
  });
  els.btnTestConnection.addEventListener('click', () => {
    void handleTestConnection();
  });
  els.btnPair.addEventListener('click', () => {
    void handlePair();
  });
  els.pairingCode.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void handlePair();
    }
  });
  els.btnToggleToken.addEventListener('click', () => {
    const isPassword = els.pairingToken.type === 'password';
    els.pairingToken.type = isPassword ? 'text' : 'password';
    els.btnToggleToken.textContent = isPassword ? 'Hide' : 'Show';
  });
  els.btnClearToken.addEventListener('click', () => {
    els.pairingToken.value = '';
    setSaveStatus('Token cleared — click Save Settings to persist.');
  });
  els.rememberTokenSync.addEventListener('change', () => {
    els.syncWarning.classList.toggle('hidden', !els.rememberTokenSync.checked);
    setSaveStatus('');
  });
  els.snifferEnabled.addEventListener('change', () => {
    void handleSnifferToggleChange();
  });
  els.btnSave.addEventListener('click', () => {
    void handleSave();
  });
  els.btnReset.addEventListener('click', () => {
    void handleReset();
  });
}

async function init() {
  const manifest = chrome.runtime.getManifest();
  els.extVersion.textContent = `v${manifest.version}`;
  els.extensionId.value = chrome.runtime.id;
  els.originPreview.textContent = `ALLOWED_EXTENSION_IDS entry: chrome-extension://${chrome.runtime.id}`;

  wireEvents();
  const settings = await loadSettings();
  populateForm(settings);
  await updateSnifferPermissionNote();
}

void init();
