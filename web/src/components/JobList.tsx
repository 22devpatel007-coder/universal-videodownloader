import { isJobStatusActive, type JobRecord } from '../api/types';
import { IconDownload, IconRefresh } from './Icons';
import { JobCard } from './JobCard';

interface JobListProps {
  jobs: JobRecord[];
  busyJobs: Record<string, string>;
  onRefresh: () => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  onDelete: (id: string) => void;
  onSaveFile: (id: string) => void;
}

export function JobList({
  jobs,
  busyJobs,
  onRefresh,
  onPause,
  onResume,
  onCancel,
  onDelete,
  onSaveFile,
}: JobListProps) {
  const activeCount = jobs.filter((j) => isJobStatusActive(j.status)).length;

  return (
    <section className="jobs-section" aria-label="Download queue">
      <div className="jobs-header">
        <h2 className="jobs-title">
          Downloads Queue
          {jobs.length > 0 && (
            <span className="badge tabular">
              {activeCount > 0 ? `${activeCount} active · ` : ''}
              {jobs.length} total
            </span>
          )}
        </h2>

        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={onRefresh}
          aria-label="Refresh download queue"
        >
          <IconRefresh size={14} />
          Refresh
        </button>
      </div>

      {jobs.length === 0 ? (
        <div className="glass-panel empty-state">
          <div className="empty-state-icon" aria-hidden="true">
            <IconDownload size={20} />
          </div>
          <div className="empty-state-title">Queue is empty</div>
          <p className="empty-state-hint">
            Paste a public video, playlist, or direct media link above to analyze formats and queue downloads.
          </p>
        </div>
      ) : (
        <div className="jobs-list">
          {jobs.map((job) => (
            <JobCard
              key={job.id}
              job={job}
              busyAction={busyJobs[job.id] ?? null}
              onPause={onPause}
              onResume={onResume}
              onCancel={onCancel}
              onDelete={onDelete}
              onSaveFile={onSaveFile}
            />
          ))}
        </div>
      )}
    </section>
  );
}
