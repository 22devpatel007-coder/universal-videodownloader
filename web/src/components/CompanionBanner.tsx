import { useState, type FormEvent } from 'react';
import type { LnaPermissionState } from '../pwa/lna';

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

  if (!isLocalMode || connectionState === 'connected') {
    return null;
  }

  const handlePairSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = code.trim();
    if (!cleaned) return;
    await onPairCode(cleaned);
    setCode('');
  };

  // Browser denied Local Network Access
  if (lnaState === 'denied') {
    return (
      <section className="companion-strip" aria-label="Local Network Access blocked">
        <div className="companion-copy">
          <h2 className="companion-title">Local access blocked</h2>
          <p className="companion-desc">
            Denied <span className="meta-dot" aria-hidden="true">·</span> Allow{' '}
            <code className="mono">127.0.0.1:8787</code> in site settings.
          </p>
        </div>
        <div className="companion-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onConnectLocal}
            disabled={isProbing}
          >
            {isProbing ? 'Checking…' : 'Re-check'}
          </button>
          <button type="button" className="btn btn-text btn-sm" onClick={onSwitchToCloud}>
            Use Cloud
          </button>
        </div>
      </section>
    );
  }

  // Companion reachable, requires pairing code
  if (connectionState === 'unpaired') {
    return (
      <section className="companion-strip" aria-label="Pair Local Companion">
        <div className="companion-copy">
          <h2 className="companion-title">Pair browser</h2>
          <p className="companion-desc">Enter the 6-digit terminal code.</p>
        </div>
        <form className="inline-pair-form" onSubmit={(e) => void handlePairSubmit(e)}>
          <label htmlFor="banner-pair-code" className="sr-only">
            6-digit pairing code
          </label>
          <input
            id="banner-pair-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="000000"
            maxLength={12}
            className="underline-input pair-code-input mono tabular"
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
          <button type="button" className="btn btn-text btn-sm" onClick={onOpenSettings}>
            Token
          </button>
        </form>
      </section>
    );
  }

  // Idle / prompt / offline
  return (
    <section className="companion-strip" aria-label="Local Companion onboarding">
      <div className="companion-copy">
        <h2 className="companion-title">
          {connectionState === 'offline' ? 'Local engine offline' : 'Connect local engine'}
        </h2>
        <p className="companion-desc mono">127.0.0.1:8787</p>
      </div>
      <div className="companion-actions">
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
            'Connect Companion'
          )}
        </button>
        <button type="button" className="btn btn-text btn-sm" onClick={onOpenSettings}>
          Settings
        </button>
      </div>
    </section>
  );
}
