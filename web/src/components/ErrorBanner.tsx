import { resolveErrorInfo, type ErrorActionKind } from '../api/types';
import { IconAlertTriangle, IconShield, IconX } from './Icons';

export interface AppErrorState {
  code?: string | null;
  message?: string | null;
  hint?: string | null;
}

interface ErrorBannerProps {
  error: AppErrorState;
  onAction: (action: ErrorActionKind) => void;
  onDismiss: () => void;
}

export function ErrorBanner({ error, onAction, onDismiss }: ErrorBannerProps) {
  const info = resolveErrorInfo(error.code, error.message, error.hint);
  const isDrm = (error.code || '').toUpperCase() === 'DRM_PROTECTED';

  return (
    <div className="banner error" role="alert" aria-live="assertive">
      <div className="banner-row">
        <div className="banner-icon">
          {isDrm ? <IconShield size={18} /> : <IconAlertTriangle size={18} />}
        </div>
        <div className="banner-body">
          <h3 className="banner-title">
            <span>{info.title}</span>
            {error.code && <span className="badge badge-rose mono">{error.code}</span>}
          </h3>
          <p className="banner-desc">{info.description}</p>
          {info.hint && <p className="banner-hint">{info.hint}</p>}
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm btn-icon"
          onClick={onDismiss}
          aria-label="Dismiss error"
        >
          <IconX size={16} />
        </button>
      </div>

      {info.action !== 'none' && info.actionLabel && (
        <div className="banner-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => onAction(info.action)}
          >
            {info.actionLabel}
          </button>
        </div>
      )}
    </div>
  );
}
