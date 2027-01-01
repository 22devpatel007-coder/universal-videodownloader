import { isJobStatusActive, type JobRecord } from '../api/types';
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
        <div className="jobs-title-group">
          <h2 className="jobs-title">Downloads</h2>
          {jobs.length > 0 && (
            <span className="jobs-count tabular">
              {activeCount > 0 ? `${activeCount} active · ` : ''}
              {jobs.length} total
            </span>
          )}
        </div>

        <button
          type="button"
          className="btn btn-text btn-sm"
          onClick={onRefresh}
          aria-label="Refresh download queue"
        >
          Refresh
        </button>
      </div>

      {jobs.length === 0 ? (
        <div className="empty-state">
          <p className="empty-state-title">No downloads</p>
          <p className="empty-state-hint">Paste a link above.</p>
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
