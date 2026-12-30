import { IconRefresh, IconX } from './Icons';

interface UpdateToastProps {
  onApply: () => void;
  onDismiss: () => void;
}

export function UpdateToast({ onApply, onDismiss }: UpdateToastProps) {
  return (
    <div className="update-toast" role="status" aria-live="polite">
      <span>A new version of Universal VD is ready.</span>
      <button type="button" className="btn btn-primary btn-sm" onClick={onApply}>
        <IconRefresh size={14} />
        Update
      </button>
      <button
        type="button"
        className="btn btn-ghost btn-sm btn-icon"
        onClick={onDismiss}
        aria-label="Dismiss update notification"
      >
        <IconX size={14} />
      </button>
    </div>
  );
}
