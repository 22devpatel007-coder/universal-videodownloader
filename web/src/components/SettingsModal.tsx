import { useEffect, useRef, useState, type FormEvent } from 'react';
import { DEFAULT_LOCAL_URL, exchangePairingCode, getCapabilities, getHealth } from '../api/client';
import type { BackendConfig, BackendMode, CapabilitiesResponse, HealthResponse } from '../api/types';
import { IconCheck, IconCookie, IconKey, IconRefresh, IconX } from './Icons';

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
      // Cloud mode uses same-origin or configured proxy URL; keep empty for relative /api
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
        message: 'Paired successfully! Companion token loaded into memory.',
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
            Connection &amp; Privacy Settings
          </h2>
          <button
            type="button"
            className="btn btn-ghost btn-sm btn-icon"
            onClick={onClose}
            aria-label="Close settings"
          >
            <IconX size={18} />
          </button>
        </div>

        <div className="modal-body">
          {/* Backend Mode */}
          <div>
            <span className="section-label">Backend Mode</span>
            <div className="radio-cards">
              <label className={`radio-card ${mode === 'local' ? 'active' : ''}`}>
                <input
                  type="radio"
                  name="backend-mode"
                  checked={mode === 'local'}
                  onChange={() => handleModeChange('local')}
                />
                <div>
                  <div className="radio-card-title">Local Companion</div>
                  <div className="radio-card-desc">127.0.0.1:8787 · Full speed &amp; cookies</div>
                </div>
              </label>

              <label className={`radio-card ${mode === 'cloud' ? 'active' : ''}`}>
                <input
                  type="radio"
                  name="backend-mode"
                  checked={mode === 'cloud'}
                  onChange={() => handleModeChange('cloud')}
                />
                <div>
                  <div className="radio-card-title">Cloud Demo</div>
                  <div className="radio-card-desc">Public links only · Cookies disabled</div>
                </div>
              </label>

              <label className={`radio-card ${mode === 'custom' ? 'active' : ''}`}>
                <input
                  type="radio"
                  name="backend-mode"
                  checked={mode === 'custom'}
                  onChange={() => handleModeChange('custom')}
                />
                <div>
                  <div className="radio-card-title">Custom Server</div>
                  <div className="radio-card-desc">Your self-hosted VPS or Docker URL</div>
                </div>
              </label>
            </div>
          </div>

          {/* Backend URL */}
          <div className="field-group">
            <label htmlFor="settings-backend-url" className="field-label">
              Backend URL
            </label>
            <input
              ref={initialFocusRef}
              id="settings-backend-url"
              type="url"
              inputMode="url"
              spellCheck={false}
              className="field-input mono"
              placeholder={mode === 'cloud' ? '/ (same-origin proxy)' : 'http://127.0.0.1:8787'}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
            <span className="field-hint">
              Leave blank in Cloud Demo or Vite dev mode to use the same-origin <code className="mono">/api</code> proxy.
            </span>
          </div>

          <div className="settings-divider" />

          {/* Pairing Code Exchange + Manual Token */}
          <div className="field-group">
            <label htmlFor="settings-pair-code" className="field-label field-label-icon">
              <IconKey size={13} />
              <span>
                6-Digit Pairing Code (<code className="mono">POST /api/pair</code>)
              </span>
            </label>
            <div className="pair-input-row">
              <input
                id="settings-pair-code"
                type="text"
                inputMode="numeric"
                className="field-input mono tabular"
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

          <div className="field-group">
            <label htmlFor="settings-token" className="field-label">
              Companion Token (sent via <code className="mono">X-Companion-Token</code> header)
            </label>
            <input
              id="settings-token"
              type="password"
              className="field-input mono"
              placeholder="Optional manual bearer/companion token"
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
              <span>Remember token on this browser (off by default — stays in memory only)</span>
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
                <IconRefresh size={14} />
                {testing ? 'Testing Connection…' : 'Test Connection'}
              </button>
            </div>
            {testResult && (
              <div
                role="status"
                className={`test-result ${testResult.ok ? 'test-result-ok' : 'test-result-err'}`}
              >
                {testResult.ok && <IconCheck size={14} className="test-result-icon" />}
                <span>{testResult.message}</span>
              </div>
            )}
          </div>

          <div className="settings-divider" />

          {/* Local-Only Cookies */}
          <div className="field-group">
            <label htmlFor="settings-cookies" className="field-label field-label-icon">
              <IconCookie size={13} />
              <span>
                Default Cookies (Netscape <code className="mono">cookies.txt</code>)
              </span>
            </label>
            {cookiesAllowed ? (
              <>
                <div className="warning-box">
                  <strong>Security warning:</strong> Session cookies grant access to your personal
                  accounts. Only use them with your own loopback Local Companion — they are never
                  saved to browser localStorage or sent to Cloud Demo servers.
                </div>
                <textarea
                  id="settings-cookies"
                  className="field-textarea"
                  placeholder="Paste Netscape cookies.txt content (kept in memory only)…"
                  value={cookies}
                  onChange={(e) => setCookies(e.target.value)}
                />
              </>
            ) : (
              <div className="warning-box">
                Cookies are disabled in Cloud Demo mode or by the server’s capabilities policy.
              </div>
            )}
          </div>

          {/* Chrome Extension Quick Guide */}
          <div className="extension-guide-box">
            <strong className="extension-guide-title">Chrome Extension Companion Handoff</strong>
            <p className="extension-guide-desc">
              Load the unpacked MV3 extension from <code className="mono">extension/</code> in{' '}
              <code className="mono">chrome://extensions</code> (Developer Mode). Clicking the
              extension icon opens this PWA with{' '}
              <code className="mono">#url=&lt;encoded&gt;&amp;source=extension</code>, which is
              immediately read and cleared from the address bar.
            </p>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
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
