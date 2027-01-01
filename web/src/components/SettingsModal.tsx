import { useEffect, useRef, useState, type FormEvent } from 'react';
import { DEFAULT_LOCAL_URL, exchangePairingCode, getCapabilities, getHealth } from '../api/client';
import type { BackendConfig, BackendMode, CapabilitiesResponse, HealthResponse } from '../api/types';
import { IconX } from './Icons';

interface SettingsModalProps {
  config: BackendConfig;
  defaultCookies: string;
  capabilities: CapabilitiesResponse | null;
  onSaveConfig: (next: BackendConfig) => void;
  onSaveDefaultCookies: (cookies: string) => void;
  onClose: () => void;
}

export function SettingsModal({
  config,
  defaultCookies,
  capabilities,
  onSaveConfig,
  onSaveDefaultCookies,
  onClose,
}: SettingsModalProps) {
  const [mode, setMode] = useState<BackendMode>(config.mode);
  const [baseUrl, setBaseUrl] = useState(config.baseUrl);
  const [token, setToken] = useState(config.token);
  const [rememberToken, setRememberToken] = useState(config.rememberToken);
  const [pairCode, setPairCode] = useState('');
  const [cookies, setCookies] = useState(defaultCookies);

  const [testing, setTesting] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    health?: HealthResponse;
  } | null>(null);

  const initialFocusRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    initialFocusRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus();
    };
  }, []);

  const handleModeChange = (nextMode: BackendMode) => {
    setMode(nextMode);
    setTestResult(null);
    if (nextMode === 'local') {
      setBaseUrl(DEFAULT_LOCAL_URL);
    } else if (nextMode === 'cloud') {
      setBaseUrl('');
    }
  };

  const draftConfig: BackendConfig = {
    mode,
    baseUrl: baseUrl.trim(),
    token: token.trim(),
    rememberToken,
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const health = await getHealth(draftConfig);
      let capNote = '';
      try {
        const caps = await getCapabilities(draftConfig);
        const allowCookies = caps.allow_cookies ?? caps.cookies_allowed ?? false;
        const eng = caps.engine;
        const engNote = eng
          ? ` · Engine: ${eng.engine_name} (yt-dlp ${eng.ytdlp_available ? 'ok' : 'missing'}, ffmpeg ${eng.ffmpeg_available ? 'ok' : 'missing'}, deno ${eng.deno_available ? 'ok' : 'missing'})`
          : '';
        capNote = ` · Mode: ${caps.mode}${allowCookies ? ' (local cookies allowed)' : ' (cookies off)'}${engNote}`;
      } catch {
        // Health succeeded even if capabilities require pairing
      }
      setTestResult({
        ok: true,
        message: `Connected (${health.status}${capNote})`,
        health,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Connection failed.',
      });
    } finally {
      setTesting(false);
    }
  };

  const handlePairExchange = async () => {
    if (!pairCode.trim()) return;
    setPairing(true);
    setTestResult(null);
    try {
      const res = await exchangePairingCode(draftConfig, pairCode.trim());
      setToken(res.token);
      setPairCode('');
      setTestResult({
        ok: true,
        message: 'Paired. Companion token loaded into memory.',
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Pairing code exchange failed.',
      });
    } finally {
      setPairing(false);
    }
  };

  const handleSave = (e: FormEvent) => {
    e.preventDefault();
    onSaveConfig(draftConfig);
    onSaveDefaultCookies(mode === 'cloud' ? '' : cookies);
    onClose();
  };

  const cookiesAllowed =
    mode !== 'cloud' && (capabilities?.allow_cookies ?? capabilities?.cookies_allowed ?? true);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form className="modal-panel" onSubmit={handleSave} noValidate>
        <div className="modal-header">
          <h2 id="settings-modal-title" className="modal-title">
            Settings
          </h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close settings"
          >
            <IconX size={18} />
          </button>
        </div>

        <div className="modal-body">
          {/* Backend Mode — borderless tonal list rows */}
          <div className="settings-section">
            <span className="field-label">Backend Mode</span>
            <div className="mode-list">
              <label className={`mode-row ${mode === 'local' ? 'active' : ''}`}>
                <input
                  type="radio"
                  name="backend-mode"
                  checked={mode === 'local'}
                  onChange={() => handleModeChange('local')}
                />
                <div className="mode-row-copy">
                  <div className="mode-row-title">Local Companion</div>
                  <div className="mode-row-desc">127.0.0.1:8787 · Full speed &amp; cookies</div>
                </div>
              </label>

              <label className={`mode-row ${mode === 'cloud' ? 'active' : ''}`}>
                <input
                  type="radio"
                  name="backend-mode"
                  checked={mode === 'cloud'}
                  onChange={() => handleModeChange('cloud')}
                />
                <div className="mode-row-copy">
                  <div className="mode-row-title">Cloud Demo</div>
                  <div className="mode-row-desc">Public links only · Cookies disabled</div>
                </div>
              </label>

              <label className={`mode-row ${mode === 'custom' ? 'active' : ''}`}>
                <input
                  type="radio"
                  name="backend-mode"
                  checked={mode === 'custom'}
                  onChange={() => handleModeChange('custom')}
                />
                <div className="mode-row-copy">
                  <div className="mode-row-title">Custom Server</div>
                  <div className="mode-row-desc">Self-hosted VPS or Docker URL</div>
                </div>
              </label>
            </div>
          </div>

          {/* Backend URL */}
          <div className="underline-field">
            <label htmlFor="settings-backend-url" className="field-label">
              Backend URL
            </label>
            <input
              ref={initialFocusRef}
              id="settings-backend-url"
              type="url"
              inputMode="url"
              spellCheck={false}
              className="tonal-input mono"
              placeholder={mode === 'cloud' ? '/ (same-origin proxy)' : 'http://127.0.0.1:8787'}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
            <span className="field-hint">
              Leave blank in Cloud Demo to use the same-origin <code className="mono">/api</code>{' '}
              proxy.
            </span>
          </div>

          <div className="settings-divider" />

          {/* Pairing Code Exchange */}
          <div className="underline-field">
            <label htmlFor="settings-pair-code" className="field-label">
              6-Digit Pairing Code
            </label>
            <div className="pair-input-row">
              <input
                id="settings-pair-code"
                type="text"
                inputMode="numeric"
                className="tonal-input mono tabular"
                placeholder="e.g. 482910"
                value={pairCode}
                onChange={(e) => setPairCode(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void handlePairExchange()}
                disabled={pairing || !pairCode.trim()}
              >
                {pairing ? 'Pairing…' : 'Exchange'}
              </button>
            </div>
          </div>

          <div className="underline-field">
            <label htmlFor="settings-token" className="field-label">
              Companion Token
            </label>
            <input
              id="settings-token"
              type="password"
              className="tonal-input mono"
              placeholder="Optional X-Companion-Token value"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              autoComplete="off"
            />
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={rememberToken}
                onChange={(e) => setRememberToken(e.target.checked)}
              />
              <span>Remember token on this browser (in memory only when off)</span>
            </label>
          </div>

          {/* Connection Test */}
          <div className="connection-test-group">
            <div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void handleTestConnection()}
                disabled={testing}
              >
                {testing ? 'Testing…' : 'Test Connection'}
              </button>
            </div>
            {testResult && (
              <p
                role="status"
                className={`test-result ${testResult.ok ? 'test-result-ok' : 'test-result-err'}`}
              >
                {testResult.message}
              </p>
            )}
          </div>

          <div className="settings-divider" />

          {/* Local-Only Cookies */}
          <div className="underline-field">
            <label htmlFor="settings-cookies" className="field-label">
              Default Cookies
            </label>
            {cookiesAllowed ? (
              <>
                <p className="field-hint">
                  Session cookies grant account access. Sent only to your Local Companion and never
                  saved to browser storage.
                </p>
                <textarea
                  id="settings-cookies"
                  className="tonal-textarea"
                  placeholder="Paste Netscape cookies.txt content (memory only)…"
                  value={cookies}
                  onChange={(e) => setCookies(e.target.value)}
                />
              </>
            ) : (
              <p className="field-hint">
                Cookies are disabled in Cloud Demo mode or by server policy.
              </p>
            )}
          </div>

          <div className="settings-divider" />

          {/* Extension note */}
          <div className="extension-note">
            <p className="field-label">Browser Extension</p>
            <p className="field-hint">
              Load <code className="mono">extension/</code> unpacked in{' '}
              <code className="mono">chrome://extensions</code>. The icon opens this app with the
              tab URL and immediately clears it from the address bar.
            </p>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-text btn-sm" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" id="save-settings-btn" className="btn btn-primary btn-sm">
            Save Settings
          </button>
        </div>
      </form>
    </div>
  );
}
