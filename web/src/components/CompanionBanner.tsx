import { useState, type FormEvent } from 'react';
import type { LnaPermissionState } from '../pwa/lna';
import { IconAlertTriangle, IconCpu, IconKey, IconRefresh, IconSettings } from './Icons';

interface CompanionBannerProps {
  lnaState: LnaPermissionState;
  connectionState: 'connected' | 'unpaired' | 'offline' | 'idle';
  isLocalMode: boolean;
  isProbing: boolean;
  pairingBusy: boolean;
  onConnectLocal: () => void;
  onPairCode: (code: string) => Promise<void>;
  onOpenSettings: () => void;
  onSwitchToCloud: () => void;
}

export function CompanionBanner({
  lnaState,
  connectionState,
  isLocalMode,
  isProbing,
  pairingBusy,
  onConnectLocal,
  onPairCode,
  onOpenSettings,
  onSwitchToCloud,
}: CompanionBannerProps) {
  const [code, setCode] = useState('');

  if (!isLocalMode) {
    return null;
  }

  // Case 1: Connected and paired — no banner clutter!
  if (connectionState === 'connected') {
    return null;
  }

  const handlePairSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = code.trim();
    if (!cleaned) return;
    await onPairCode(cleaned);
    setCode('');
  };

  // Case 2: Browser denied Local Network Access
  if (lnaState === 'denied') {
    return (
      <section className="banner warning" aria-label="Local Network Access blocked">
        <div className="banner-row">
          <div className="banner-icon">
            <IconAlertTriangle size={18} />
          </div>
          <div className="banner-body">
            <h2 className="banner-title">
              Local access blocked
              <span className="badge badge-amber">Denied</span>
            </h2>
            <p className="banner-desc">
              Allow <code className="mono">127.0.0.1:8787</code> in site settings.
            </p>
          </div>
        </div>
        <div className="banner-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onConnectLocal}
            disabled={isProbing}
          >
            <IconRefresh size={14} />
            {isProbing ? 'Checking…' : 'Re-check'}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onSwitchToCloud}>
            Use Cloud
          </button>
        </div>
      </section>
    );
  }

  // Case 3: Companion reachable, requires pairing token / 6-digit code
  if (connectionState === 'unpaired') {
    return (
      <section className="banner info" aria-label="Pair Local Companion">
        <div className="banner-row">
          <div className="banner-icon">
            <IconKey size={18} />
          </div>
          <div className="banner-body">
            <h2 className="banner-title">Pair browser</h2>
            <p className="banner-desc">Enter 6-digit terminal code.</p>
            <form className="inline-pair-form" onSubmit={(e) => void handlePairSubmit(e)}>
              <label htmlFor="banner-pair-code" className="sr-only">
                6-digit pairing code
              </label>
              <input
                id="banner-pair-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="6-digit code"
                maxLength={12}
                className="inline-pair-input mono"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={pairingBusy || !code.trim()}
              >
                {pairingBusy ? 'Pairing…' : 'Pair Browser'}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={onOpenSettings}
              >
                Token
              </button>
            </form>
          </div>
        </div>
      </section>
    );
  }

  // Case 4: LNA permission is 'prompt' (never auto-probed on load!) or idle/offline
  return (
    <section className="banner info" aria-label="Local Companion onboarding">
      <div className="banner-row">
        <div className="banner-icon">
          <IconCpu size={18} />
        </div>
        <div className="banner-body">
          <h2 className="banner-title">
            {connectionState === 'offline' ? 'Local engine offline' : 'Connect local engine'}
          </h2>
          <p className="banner-desc">
            {connectionState === 'offline'
              ? 'Start engine on 127.0.0.1:8787.'
              : 'Allow access to 127.0.0.1:8787.'}
          </p>
        </div>
      </div>
      <div className="banner-actions">
        <button
          type="button"
          id="connect-companion-btn"
          className="btn btn-primary btn-sm"
          onClick={onConnectLocal}
          disabled={isProbing}
        >
          {isProbing ? (
            <>
              <span className="spinner" aria-hidden="true" />
              Connecting…
            </>
          ) : (
            <>
              <IconCpu size={15} />
              Connect Companion
            </>
          )}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onOpenSettings}>
          <IconSettings size={14} />
          Settings
        </button>
      </div>
    </section>
  );
}
