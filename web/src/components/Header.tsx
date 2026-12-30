import type { BackendMode } from '../api/types';
import { IconDownload, IconSettings } from './Icons';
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
      badgeLabel = 'Local Companion';
    } else if (mode === 'cloud') {
      badgeClass = 'cloud';
      badgeLabel = 'Cloud Demo';
    } else {
      badgeClass = 'custom';
      badgeLabel = 'Custom Server';
    }
  } else if (connectionState === 'unpaired') {
    badgeClass = 'offline';
    badgeLabel = 'Pairing Needed';
  } else if (connectionState === 'idle') {
    badgeClass = mode === 'local' ? 'local' : mode === 'cloud' ? 'cloud' : 'custom';
    badgeLabel =
      mode === 'local' ? 'Local (Ready)' : mode === 'cloud' ? 'Cloud Demo' : 'Custom Server';
  }

  return (
    <header className="app-header">
      <div className="header-inner">
        <a href="/" className="brand" aria-label="Universal Video Downloader Home">
          <div className="brand-mark">
            <IconDownload size={19} />
          </div>
          <div className="brand-text">
            <span className="brand-name">Universal Video Downloader</span>
            <span className="brand-sub">Private · Ad-Free · Non-DRM</span>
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
