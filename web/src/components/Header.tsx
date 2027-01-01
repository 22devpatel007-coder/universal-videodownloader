import type { BackendMode } from '../api/types';
import { BrandMark, IconSettings } from './Icons';
import { InstallButton } from './InstallButton';

interface HeaderProps {
  mode: BackendMode;
  connectionState: 'connected' | 'unpaired' | 'offline' | 'idle';
  onOpenSettings: () => void;
}

export function Header({ mode, connectionState, onOpenSettings }: HeaderProps) {
  let badgeClass = 'offline';
  let badgeLabel = 'Offline';

  if (connectionState === 'connected') {
    if (mode === 'local') {
      badgeClass = 'local';
      badgeLabel = 'Local';
    } else if (mode === 'cloud') {
      badgeClass = 'cloud';
      badgeLabel = 'Cloud';
    } else {
      badgeClass = 'custom';
      badgeLabel = 'Paired';
    }
  } else if (connectionState === 'unpaired') {
    badgeClass = 'pending';
    badgeLabel = 'Setup';
  } else if (connectionState === 'idle') {
    badgeClass = mode === 'local' ? 'local' : mode === 'cloud' ? 'cloud' : 'pending';
    badgeLabel = mode === 'local' ? 'Local' : mode === 'cloud' ? 'Cloud' : 'Setup';
  }

  return (
    <header className="app-header">
      <div className="header-inner">
        <a href="/" className="brand" aria-label="Universal Video Downloader Home">
          <div className="brand-mark">
            <BrandMark size={32} />
          </div>
          <div className="brand-text">
            <span className="brand-name">Universal Video Downloader</span>
          </div>
        </a>

        <div className="header-actions">
          <button
            type="button"
            className={`status-badge ${badgeClass}`}
            onClick={onOpenSettings}
            title="Configure backend connection"
            aria-label={`Connection status: ${badgeLabel}. Click to open settings.`}
          >
            <span className="status-dot" aria-hidden="true" />
            <span>{badgeLabel}</span>
          </button>

          <InstallButton />

          <button
            type="button"
            id="open-settings-btn"
            className="btn btn-secondary btn-sm btn-icon"
            onClick={onOpenSettings}
            aria-label="Open settings"
            title="Settings"
          >
            <IconSettings size={17} />
          </button>
        </div>
      </div>
    </header>
  );
}
