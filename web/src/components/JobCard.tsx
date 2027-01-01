import {
  extractJobError,
  isJobStatusActive,
  resolveErrorInfo,
  type JobRecord,
} from '../api/types';
import { formatBytes, formatEta, formatSpeed } from '../utils/format';
import { IconTrash } from './Icons';

interface JobCardProps {
  job: JobRecord;
  busyAction?: string | null;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  onDelete: (id: string) => void;
  onSaveFile: (id: string) => void;
}

function statusLabel(status: JobRecord['status']): string {
  switch (status) {
    case 'queued':
      return 'Queued';
    case 'preparing':
      return 'Preparing';
    case 'downloading':
      return 'Downloading';
    case 'remuxing':
      return 'Remuxing';
    case 'paused':
      return 'Paused';
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
    default: {
      const unknownStatus = String(status || 'unknown').replace(/_/g, ' ');
      return unknownStatus.charAt(0).toUpperCase() + unknownStatus.slice(1);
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

  const isActive = isJobStatusActive(job.status);
  const isPaused = job.status === 'paused';
  const isCompleted = job.status === 'completed';
  const isFailed = job.status === 'failed';

  const totalBytes = job.total_bytes ?? job.size_bytes ?? job.filesize ?? null;
  const downloadedBytes = job.downloaded_bytes ?? (isCompleted ? totalBytes : null);
  const formatExt = (job.container || job.output_ext || '').toUpperCase();

  const jobErr = extractJobError(job);
  const errorInfo = isFailed
    ? resolveErrorInfo(jobErr?.code, jobErr?.message, jobErr?.hint)
    : null;

  const metaParts: string[] = [];
  if (totalBytes != null) {
    metaParts.push(`${formatBytes(downloadedBytes)} / ${formatBytes(totalBytes)}`);
  } else if (downloadedBytes != null) {
    metaParts.push(formatBytes(downloadedBytes));
  }
  if (isActive && job.speed_bps != null && job.speed_bps > 0) {
    metaParts.push(formatSpeed(job.speed_bps));
  }
  if (isActive && etaVal != null && etaVal >= 0) {
    metaParts.push(`ETA ${formatEta(etaVal)}`);
  }
  if (formatExt) {
    metaParts.push(formatExt);
  }

  return (
    <article className="job-row" aria-label={`Download job: ${job.title || job.url}`}>
      <div className="job-top">
        <div className="job-info">
          <h3 className="job-title">{job.title || job.filename || 'Media Download'}</h3>
          <p className="job-url">{job.url}</p>
        </div>

        <div className="job-status-meta tabular">
          {job.playlist_total != null && job.playlist_total > 1 && (
            <span className="text-muted">
              {job.playlist_index ?? 1}/{job.playlist_total}
              <span className="meta-dot" aria-hidden="true">
                ·
              </span>
            </span>
          )}
          <span className={`job-status-text ${job.status}`}>{statusLabel(job.status)}</span>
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
        <div className={`progress-fill ${job.status}`} style={{ width: `${displayPct}%` }} />
      </div>

      <div className="job-bottom tabular">
        <div className="job-stats-group">
          <strong className="job-pct">{displayPct.toFixed(1)}%</strong>
          {metaParts.map((part, idx) => (
            <span key={`${part}-${idx}`}>
              <span className="meta-dot" aria-hidden="true">
                ·
              </span>
              {part}
            </span>
          ))}
        </div>

        <div className="job-actions">
          {isCompleted && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onSaveFile(job.id)}
              disabled={busyAction === 'save'}
            >
              {busyAction === 'save' ? 'Preparing…' : 'Save File'}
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
              Pause
            </button>
          )}

          {isPaused && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => onResume(job.id)}
              disabled={Boolean(busyAction)}
              aria-label="Resume download"
            >
              Resume
            </button>
          )}

          {(isActive || isPaused) && (
            <button
              type="button"
              className="btn btn-text btn-sm"
              onClick={() => onCancel(job.id)}
              disabled={Boolean(busyAction)}
              aria-label="Cancel download"
            >
              Cancel
            </button>
          )}

          {!isActive && (
            <button
              type="button"
              className="icon-btn"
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
        <div className="job-error-strip">
          <div className="job-error-heading">
            <strong>{errorInfo.title}</strong>
            {jobErr?.code && <span className="mono notice-code">{jobErr.code}</span>}
          </div>
          <p className="job-error-desc">{errorInfo.description}</p>
          {errorInfo.hint && <p className="job-error-hint">{errorInfo.hint}</p>}
        </div>
      )}
    </article>
  );
}
