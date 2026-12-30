import {
  extractJobError,
  isJobStatusActive,
  resolveErrorInfo,
  type JobRecord,
} from '../api/types';
import { formatBytes, formatEta, formatSpeed } from '../utils/format';
import {
  IconFileDown,
  IconPause,
  IconPlay,
  IconTrash,
  IconX,
} from './Icons';

interface JobCardProps {
  job: JobRecord;
  busyAction?: string | null;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  onDelete: (id: string) => void;
  onSaveFile: (id: string) => void;
}

function statusBadgeMeta(status: JobRecord['status']): { label: string; className: string } {
  switch (status) {
    case 'queued':
      return { label: 'Queued', className: 'badge' };
    case 'preparing':
      return { label: 'Preparing', className: 'badge badge-sky' };
    case 'downloading':
      return { label: 'Downloading', className: 'badge badge-teal' };
    case 'remuxing':
      return { label: 'Remuxing', className: 'badge badge-sky' };
    case 'paused':
      return { label: 'Paused', className: 'badge badge-amber' };
    case 'completed':
      return { label: 'Completed', className: 'badge badge-emerald' };
    case 'failed':
      return { label: 'Failed', className: 'badge badge-rose' };
    case 'cancelled':
      return { label: 'Cancelled', className: 'badge badge-rose' };
    default: {
      const unknownStatus = String(status || 'unknown').replace(/_/g, ' ');
      const label = unknownStatus.charAt(0).toUpperCase() + unknownStatus.slice(1);
      return { label, className: 'badge' };
    }
  }
}

export function JobCard({
  job,
  busyAction,
  onPause,
  onResume,
  onCancel,
  onDelete,
  onSaveFile,
}: JobCardProps) {
  const rawPct =
    typeof job.percent === 'number' && Number.isFinite(job.percent)
      ? job.percent
      : typeof job.progress === 'number' && Number.isFinite(job.progress)
        ? job.progress
        : 0;
  const clamped = Math.max(0, Math.min(100, rawPct));
  const displayPct = job.status === 'completed' ? 100 : clamped;
  const etaVal = job.eta_seconds ?? job.eta_secs;
  const badge = statusBadgeMeta(job.status);

  const isActive = isJobStatusActive(job.status);
  const isPaused = job.status === 'paused';
  const isCompleted = job.status === 'completed';
  const isFailed = job.status === 'failed';

  const totalBytes = job.total_bytes ?? job.size_bytes ?? job.filesize ?? null;
  const downloadedBytes = job.downloaded_bytes ?? (isCompleted ? totalBytes : null);
  const formatBadge = job.container || job.output_ext;

  const jobErr = extractJobError(job);
  const errorInfo = isFailed
    ? resolveErrorInfo(jobErr?.code, jobErr?.message, jobErr?.hint)
    : null;

  return (
    <article className="glass-panel job-card" aria-label={`Download job: ${job.title || job.url}`}>
      <div className="job-top">
        <div className="job-info">
          <h3 className="job-title">{job.title || job.filename || 'Media Download'}</h3>
          <p className="job-url">{job.url}</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexShrink: 0 }}>
          {job.playlist_total != null && job.playlist_total > 1 && (
            <span className="badge tabular">
              {job.playlist_index ?? 1}/{job.playlist_total}
            </span>
          )}
          <span className={badge.className}>{badge.label}</span>
        </div>
      </div>

      <div
        className="progress-track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(displayPct)}
        aria-label="Download progress"
      >
        <div
          className={`progress-fill ${job.status}`}
          style={{ width: `${displayPct}%` }}
        />
      </div>

      <div className="job-stats tabular">
        <div className="job-stats-group">
          <strong style={{ color: 'var(--text-primary)' }}>{displayPct.toFixed(1)}%</strong>
          <span>
            {formatBytes(downloadedBytes)}
            {totalBytes != null ? ` / ${formatBytes(totalBytes)}` : ''}
          </span>
          {isActive && job.speed_bps != null && job.speed_bps > 0 && (
            <span>{formatSpeed(job.speed_bps)}</span>
          )}
          {isActive && etaVal != null && etaVal >= 0 && (
            <span>ETA {formatEta(etaVal)}</span>
          )}
          {formatBadge && <span className="badge mono">{formatBadge}</span>}
        </div>

        <div className="job-actions">
          {isCompleted && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onSaveFile(job.id)}
              disabled={busyAction === 'save'}
            >
              <IconFileDown size={14} />
              {busyAction === 'save' ? 'Ticket…' : 'Save File'}
            </button>
          )}

          {isActive && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => onPause(job.id)}
              disabled={Boolean(busyAction)}
              aria-label="Pause download"
            >
              <IconPause size={14} />
              Pause
            </button>
          )}

          {isPaused && (
            <button
              type="button"
              className="btn btn-accent-soft btn-sm"
              onClick={() => onResume(job.id)}
              disabled={Boolean(busyAction)}
              aria-label="Resume download"
            >
              <IconPlay size={14} />
              Resume
            </button>
          )}

          {(isActive || isPaused) && (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() => onCancel(job.id)}
              disabled={Boolean(busyAction)}
              aria-label="Cancel download"
            >
              <IconX size={14} />
              Cancel
            </button>
          )}

          {!isActive && (
            <button
              type="button"
              className="btn btn-ghost btn-sm btn-icon"
              onClick={() => onDelete(job.id)}
              disabled={Boolean(busyAction)}
              aria-label="Delete job from queue"
              title="Delete"
            >
              <IconTrash size={15} />
            </button>
          )}
        </div>
      </div>

      {errorInfo && (
        <div
          style={{
            padding: '0.55rem 0.72rem',
            borderRadius: '8px',
            background: 'var(--rose-soft)',
            border: '1px solid rgba(244, 63, 94, 0.25)',
            fontSize: '0.78rem',
            color: '#fecdd3',
          }}
        >
          <strong>{errorInfo.title}</strong>
          {jobErr?.code && (
            <span className="mono" style={{ opacity: 0.8, marginLeft: 6 }}>
              [{jobErr.code}]
            </span>
          )}
          <div style={{ marginTop: 2, opacity: 0.9 }}>{errorInfo.description}</div>
          {errorInfo.hint && (
            <div style={{ marginTop: 2, color: '#fda4af' }}>{errorInfo.hint}</div>
          )}
        </div>
      )}
    </article>
  );
}
