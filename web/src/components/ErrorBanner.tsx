import { resolveErrorInfo, type ErrorActionKind } from '../api/types';
import { IconX } from './Icons';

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

  return (
    <div className="notice-strip" role="alert" aria-live="assertive">
      <div className="notice-body">
        <div className="notice-title-row">
          <h3 className="notice-title">{info.title}</h3>
          {error.code && <span className="notice-code mono">{error.code}</span>}
        </div>
        <p className="notice-desc">{info.description}</p>
        {info.hint && <p className="notice-hint">{info.hint}</p>}
        {info.action !== 'none' && info.actionLabel && (
          <div className="notice-actions">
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
      <button
        type="button"
        className="icon-btn notice-close"
        onClick={onDismiss}
        aria-label="Dismiss error"
      >
        <IconX size={16} />
      </button>
    </div>
  );
}
