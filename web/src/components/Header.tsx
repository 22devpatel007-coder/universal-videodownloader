import type { BackendMode } from '../api/types';
import { BrandMark, IconSettings } from './Icons';
import { InstallButton } from './InstallButton';

interface HeaderProps {
  mode: BackendMode;
  connectionState: 'connected' | 'unpaired' | 'offline' | 'idle';
  onOpenSettings: () => void;
}

export function Header({ mode, connectionState, onOpenSettings }: HeaderProps) {
  let stateClass = 'offline';
  let stateLabel = 'Offline';

  if (connectionState === 'connected') {
    if (mode === 'local') {
      stateClass = 'local';
      stateLabel = 'Local';
    } else if (mode === 'cloud') {
      stateClass = 'cloud';
      stateLabel = 'Cloud';
    } else {
      stateClass = 'paired';
      stateLabel = 'Paired';
    }
  } else if (connectionState === 'unpaired') {
    stateClass = 'pending';
    stateLabel = 'Setup';
  } else if (connectionState === 'idle') {
    stateClass = mode === 'local' ? 'local' : mode === 'cloud' ? 'cloud' : 'pending';
    stateLabel = mode === 'local' ? 'Local' : mode === 'cloud' ? 'Cloud' : 'Setup';
  }

  return (
    <header className="app-header">
      <div className="header-inner">
        <a href="/" className="brand" aria-label="Universal Video Downloader Home">
          <BrandMark size={22} className="brand-mark-svg" />
          <span className="brand-name">Universal Video Downloader</span>
        </a>

        <div className="header-actions">
          <button
            type="button"
            className={`status-inline ${stateClass}`}
            onClick={onOpenSettings}
            title="Configure backend connection"
            aria-label={`Connection status: ${stateLabel}. Click to open settings.`}
          >
            <span className="status-dot" aria-hidden="true" />
            <span>{stateLabel}</span>
          </button>

          <InstallButton />

          <button
            type="button"
            id="open-settings-btn"
            className="icon-btn"
            onClick={onOpenSettings}
            aria-label="Open settings"
            title="Settings"
          >
            <IconSettings size={18} />
          </button>
        </div>
      </div>
    </header>
  );
}
