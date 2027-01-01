import { IconX } from './Icons';

interface UpdateToastProps {
  onApply: () => void;
  onDismiss: () => void;
}

export function UpdateToast({ onApply, onDismiss }: UpdateToastProps) {
  return (
    <div className="update-toast" role="status" aria-live="polite">
      <span>Update ready</span>
      <button type="button" className="btn btn-primary btn-sm" onClick={onApply}>
        Reload
      </button>
      <button
        type="button"
        className="icon-btn"
        onClick={onDismiss}
        aria-label="Dismiss update notification"
      >
        <IconX size={14} />
      </button>
    </div>
  );
}
