use crate::config::Config;
use crate::engine::{content_type_for_filename, DownloadRequest, DownloadStage, MediaEngine};
use crate::error::{AppError, ErrorBody, ErrorCode};
use crate::range_dl::{download_file_resilient, RangeDownloadOptions};
use crate::util::{atomic_write, ensure_private_dir, rfc3339_now, sanitize_filename};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::sync::{broadcast, Semaphore};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobStatus {
    Queued,
    Preparing,
    Downloading,
    Remuxing,
    Paused,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobEngineKind {
    Media,
    DirectRange,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobRecord {
    pub id: String,
    pub url: String,
    pub engine: JobEngineKind,
    pub status: JobStatus,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format_id: Option<String>,
    pub audio_only: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub container: Option<String>,
    pub downloaded_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed_bps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub eta_secs: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filename: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ErrorBody>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub idempotency_key: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// Relative path inside `download_dir` (`<job_id>/<filename>`). Persisted in `jobs.json`
    /// via a separate wrapper and never exposed in public JSON or SSE responses.
    #[serde(skip)]
    pub rel_file_path: Option<String>,
}

impl JobRecord {
    pub fn is_terminal(&self) -> bool {
        matches!(
            self.status,
            JobStatus::Completed | JobStatus::Failed | JobStatus::Cancelled
        )
    }
}

#[derive(Debug, Clone)]
pub struct CreateJobParams {
    pub url: String,
    pub title: Option<String>,
    pub format_id: Option<String>,
    pub audio_only: bool,
    pub container: Option<String>,
    pub cookies_txt: Option<String>,
    pub use_direct_range: bool,
    pub idempotency_key: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum CancelReason {
    Pause,
    Cancel,
}

struct JobControl {
    cancel: CancellationToken,
    reason: Option<CancelReason>,
    tx: broadcast::Sender<JobRecord>,
}

struct Inner {
    jobs: HashMap<String, JobRecord>,
    idempotency: HashMap<String, String>,
    controls: HashMap<String, JobControl>,
}

pub struct JobManager {
    config: Arc<Config>,
    engine: Arc<dyn MediaEngine>,
    semaphore: Arc<Semaphore>,
    inner: Arc<Mutex<Inner>>,
    state_file: PathBuf,
}

#[derive(Serialize)]
struct PersistedJobRef<'a> {
    #[serde(flatten)]
    job: &'a JobRecord,
    #[serde(skip_serializing_if = "Option::is_none")]
    rel_file_path: Option<&'a str>,
}

#[derive(Deserialize)]
struct PersistedJobOwned {
    #[serde(flatten)]
    job: JobRecord,
    #[serde(default)]
    rel_file_path: Option<String>,
}

impl JobManager {
    pub fn new(config: Arc<Config>, engine: Arc<dyn MediaEngine>) -> Result<Self, AppError> {
        ensure_private_dir(&config.download_dir).map_err(|e| {
            AppError::new(
                ErrorCode::InternalError,
                format!(
                    "Failed to create DOWNLOAD_DIR {}: {e}",
                    config.download_dir.display()
                ),
            )
        })?;
        ensure_private_dir(&config.state_dir).map_err(|e| {
            AppError::new(
                ErrorCode::InternalError,
                format!(
                    "Failed to create STATE_DIR {}: {e}",
                    config.state_dir.display()
                ),
            )
        })?;

        let state_file = config.state_dir.join("jobs.json");
        let mut jobs = HashMap::new();
        let mut idempotency = HashMap::new();

        if state_file.exists() {
            if let Ok(raw) = std::fs::read_to_string(&state_file) {
                if let Ok(saved) = serde_json::from_str::<Vec<PersistedJobOwned>>(&raw) {
                    for persisted in saved {
                        let mut job = persisted.job;
                        job.rel_file_path = persisted.rel_file_path;
                        // In-flight jobs interrupted by restart become paused so users can resume cleanly.
                        if matches!(
                            job.status,
                            JobStatus::Queued
                                | JobStatus::Preparing
                                | JobStatus::Downloading
                                | JobStatus::Remuxing
                        ) {
                            job.status = JobStatus::Paused;
                            job.updated_at = rfc3339_now();
                        }
                        if let Some(ref key) = job.idempotency_key {
                            idempotency.insert(key.clone(), job.id.clone());
                        }
                        jobs.insert(job.id.clone(), job);
                    }
                }
            }
        }

        let semaphore = Arc::new(Semaphore::new(config.max_concurrent_jobs));
        Ok(Self {
            config,
            engine,
            semaphore,
            inner: Arc::new(Mutex::new(Inner {
                jobs,
                idempotency,
                controls: HashMap::new(),
            })),
            state_file,
        })
    }

    pub fn create_and_start(
        self: &Arc<Self>,
        params: CreateJobParams,
    ) -> Result<JobRecord, AppError> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());

        if let Some(ref key) = params.idempotency_key {
            if let Some(existing_id) = guard.idempotency.get(key) {
                if let Some(existing) = guard.jobs.get(existing_id) {
                    return Ok(existing.clone());
                }
            }
        }

        let id = Uuid::new_v4().to_string();
        let now = rfc3339_now();
        let title = params
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| derive_title_from_url(&params.url));

        let engine_kind = if params.use_direct_range {
            JobEngineKind::DirectRange
        } else {
            JobEngineKind::Media
        };

        let record = JobRecord {
            id: id.clone(),
            url: params.url.clone(),
            engine: engine_kind,
            status: JobStatus::Queued,
            title,
            format_id: params.format_id.clone(),
            audio_only: params.audio_only,
            container: params.container.clone(),
            downloaded_bytes: 0,
            total_bytes: None,
            speed_bps: None,
            eta_secs: None,
            percent: Some(0.0),
            filename: None,
            content_type: None,
            size_bytes: None,
            error: None,
            idempotency_key: params.idempotency_key.clone(),
            created_at: now.clone(),
            updated_at: now,
            rel_file_path: None,
        };

        let (tx, _) = broadcast::channel(64);
        let cancel = CancellationToken::new();

        if let Some(ref key) = params.idempotency_key {
            guard.idempotency.insert(key.clone(), id.clone());
        }
        guard.jobs.insert(id.clone(), record.clone());
        guard.controls.insert(
            id.clone(),
            JobControl {
                cancel: cancel.clone(),
                reason: None,
                tx,
            },
        );
        self.persist_locked(&guard);
        drop(guard);

        self.spawn_worker(record.clone(), params.cookies_txt, cancel);
        Ok(record)
    }

    pub fn list(&self) -> Vec<JobRecord> {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut items: Vec<JobRecord> = guard.jobs.values().cloned().collect();
        items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        items
    }

    pub fn get(&self, id: &str) -> Result<JobRecord, AppError> {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .jobs
            .get(id)
            .cloned()
            .ok_or_else(|| AppError::new(ErrorCode::JobNotFound, format!("Job '{id}' not found")))
    }

    pub fn subscribe(
        &self,
        id: &str,
    ) -> Result<(JobRecord, broadcast::Receiver<JobRecord>), AppError> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let record = guard.jobs.get(id).cloned().ok_or_else(|| {
            AppError::new(ErrorCode::JobNotFound, format!("Job '{id}' not found"))
        })?;

        let rx = if let Some(ctrl) = guard.controls.get(id) {
            ctrl.tx.subscribe()
        } else {
            let (tx, rx) = broadcast::channel(16);
            guard.controls.insert(
                id.to_string(),
                JobControl {
                    cancel: CancellationToken::new(),
                    reason: None,
                    tx,
                },
            );
            rx
        };
        Ok((record, rx))
    }

    pub fn pause(&self, id: &str) -> Result<JobRecord, AppError> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let current_status = guard
            .jobs
            .get(id)
            .ok_or_else(|| AppError::new(ErrorCode::JobNotFound, format!("Job '{id}' not found")))?
            .status;

        if current_status == JobStatus::Paused {
            return Ok(guard.jobs[id].clone());
        }
        if matches!(
            current_status,
            JobStatus::Completed | JobStatus::Failed | JobStatus::Cancelled
        ) {
            return Err(AppError::new(
                ErrorCode::Conflict,
                format!("Cannot pause job in state {current_status:?}"),
            ));
        }

        if let Some(ctrl) = guard.controls.get_mut(id) {
            ctrl.reason = Some(CancelReason::Pause);
            ctrl.cancel.cancel();
        }

        let job = guard.jobs.get_mut(id).unwrap();
        job.status = JobStatus::Paused;
        job.speed_bps = None;
        job.eta_secs = None;
        job.updated_at = rfc3339_now();
        let snapshot = job.clone();

        if let Some(ctrl) = guard.controls.get(id) {
            let _ = ctrl.tx.send(snapshot.clone());
        }
        self.persist_locked(&guard);
        Ok(snapshot)
    }

    pub fn resume(
        self: &Arc<Self>,
        id: &str,
        cookies_txt: Option<String>,
    ) -> Result<JobRecord, AppError> {
        let (snapshot, cancel) = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let current_status = guard
                .jobs
                .get(id)
                .ok_or_else(|| {
                    AppError::new(ErrorCode::JobNotFound, format!("Job '{id}' not found"))
                })?
                .status;

            if !matches!(
                current_status,
                JobStatus::Paused | JobStatus::Failed | JobStatus::Cancelled
            ) {
                return Err(AppError::new(
                    ErrorCode::Conflict,
                    format!("Cannot resume job in state {current_status:?}"),
                ));
            }

            let new_cancel = CancellationToken::new();
            let job = guard.jobs.get_mut(id).unwrap();
            job.status = JobStatus::Queued;
            job.error = None;
            job.updated_at = rfc3339_now();
            let snapshot = job.clone();

            if let Some(ctrl) = guard.controls.get_mut(id) {
                ctrl.cancel = new_cancel.clone();
                ctrl.reason = None;
                let _ = ctrl.tx.send(snapshot.clone());
            } else {
                let (tx, _) = broadcast::channel(64);
                let _ = tx.send(snapshot.clone());
                guard.controls.insert(
                    id.to_string(),
                    JobControl {
                        cancel: new_cancel.clone(),
                        reason: None,
                        tx,
                    },
                );
            }
            self.persist_locked(&guard);
            (snapshot, new_cancel)
        };

        self.spawn_worker(snapshot.clone(), cookies_txt, cancel);
        Ok(snapshot)
    }

    pub fn cancel(&self, id: &str) -> Result<JobRecord, AppError> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let current_status = guard
            .jobs
            .get(id)
            .ok_or_else(|| AppError::new(ErrorCode::JobNotFound, format!("Job '{id}' not found")))?
            .status;

        if current_status == JobStatus::Cancelled {
            return Ok(guard.jobs[id].clone());
        }
        if current_status == JobStatus::Completed {
            return Err(AppError::new(
                ErrorCode::Conflict,
                "Cannot cancel an already completed job",
            ));
        }

        if let Some(ctrl) = guard.controls.get_mut(id) {
            ctrl.reason = Some(CancelReason::Cancel);
            ctrl.cancel.cancel();
        }

        let job = guard.jobs.get_mut(id).unwrap();
        job.status = JobStatus::Cancelled;
        job.speed_bps = None;
        job.eta_secs = None;
        job.updated_at = rfc3339_now();
        let snapshot = job.clone();

        if let Some(ctrl) = guard.controls.get(id) {
            let _ = ctrl.tx.send(snapshot.clone());
        }
        self.persist_locked(&guard);
        Ok(snapshot)
    }

    pub fn delete(&self, id: &str) -> Result<(), AppError> {
        let removed = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let Some(job) = guard.jobs.remove(id) else {
                return Err(AppError::new(
                    ErrorCode::JobNotFound,
                    format!("Job '{id}' not found"),
                ));
            };
            if let Some(ref key) = job.idempotency_key {
                guard.idempotency.remove(key);
            }
            if let Some(ctrl) = guard.controls.remove(id) {
                ctrl.cancel.cancel();
            }
            self.persist_locked(&guard);
            job
        };

        // Remove only the dedicated job subdirectory inside DOWNLOAD_DIR.
        if Uuid::parse_str(&removed.id).is_ok() {
            let job_dir = self.config.download_dir.join(&removed.id);
            if job_dir.exists() {
                let _ = std::fs::remove_dir_all(&job_dir);
            }
        }
        Ok(())
    }

    fn spawn_worker(
        self: &Arc<Self>,
        record: JobRecord,
        cookies_txt: Option<String>,
        cancel: CancellationToken,
    ) {
        let manager = Arc::clone(self);
        tokio::spawn(async move {
            let permit = tokio::select! {
                p = manager.semaphore.clone().acquire_owned() => match p {
                    Ok(p) => p,
                    Err(_) => return,
                },
                _ = cancel.cancelled() => return,
            };
            let _permit = permit;

            let job_dir = manager.config.download_dir.join(&record.id);
            if let Err(e) = ensure_private_dir(&job_dir) {
                manager.mark_failed(
                    &record.id,
                    AppError::new(
                        ErrorCode::InternalError,
                        format!("Failed to create job directory: {e}"),
                    ),
                );
                return;
            }

            manager.update_job(&record.id, |j| {
                j.status = JobStatus::Preparing;
                j.updated_at = rfc3339_now();
            });

            let result = match record.engine {
                JobEngineKind::DirectRange => {
                    let ext_hint = record.container.as_deref().or_else(|| {
                        let p = record.url.split('?').next().unwrap_or(&record.url);
                        p.rsplit_once('.').map(|(_, e)| e)
                    });
                    let filename = sanitize_filename(&record.title, &record.id, ext_hint);
                    let dest_path = job_dir.join(&filename);
                    let mgr_prog = Arc::clone(&manager);
                    let jid = record.id.clone();

                    download_file_resilient(RangeDownloadOptions {
                        url: record.url.clone(),
                        dest_path: dest_path.clone(),
                        max_file_bytes: manager.config.max_file_bytes,
                        allow_local_urls: manager.config.allow_local_urls,
                        cancel: cancel.clone(),
                        on_progress: Arc::new(move |done, total| {
                            let pct = total
                                .filter(|&t| t > 0)
                                .map(|t| (done as f64 / t as f64) * 100.0);
                            mgr_prog.update_job(&jid, |j| {
                                j.status = JobStatus::Downloading;
                                j.downloaded_bytes = done;
                                j.total_bytes = total;
                                j.percent = pct;
                                j.updated_at = rfc3339_now();
                            });
                        }),
                    })
                    .await
                    .map(|size| {
                        let ctype = content_type_for_filename(&filename).to_string();
                        (filename, ctype, size)
                    })
                }
                JobEngineKind::Media => {
                    let mgr_prog = Arc::clone(&manager);
                    let jid = record.id.clone();
                    let req = DownloadRequest {
                        job_id: record.id.clone(),
                        url: record.url.clone(),
                        output_dir: job_dir.clone(),
                        filename_stem: record.title.clone(),
                        format_id: record.format_id.clone(),
                        audio_only: record.audio_only,
                        container: record.container.clone(),
                        cookies_txt,
                        max_file_bytes: manager.config.max_file_bytes,
                        cancel: cancel.clone(),
                        on_progress: Arc::new(move |p| {
                            mgr_prog.update_job(&jid, |j| {
                                j.status = match p.status {
                                    DownloadStage::Preparing => JobStatus::Preparing,
                                    DownloadStage::Downloading => JobStatus::Downloading,
                                    DownloadStage::Remuxing => JobStatus::Remuxing,
                                    DownloadStage::Completed => JobStatus::Completed,
                                };
                                j.downloaded_bytes = p.downloaded_bytes;
                                if p.total_bytes.is_some() {
                                    j.total_bytes = p.total_bytes;
                                }
                                j.speed_bps = p.speed_bps;
                                j.eta_secs = p.eta_secs;
                                if p.percent.is_some() {
                                    j.percent = p.percent;
                                }
                                j.updated_at = rfc3339_now();
                            });
                        }),
                    };
                    manager
                        .engine
                        .download(req)
                        .await
                        .map(|out| (out.filename, out.content_type, out.size_bytes))
                }
            };

            match result {
                Ok((filename, content_type, size_bytes)) => {
                    let rel = format!("{}/{}", record.id, filename);
                    manager.update_job_persist(&record.id, |j| {
                        j.status = JobStatus::Completed;
                        j.filename = Some(filename);
                        j.content_type = Some(content_type);
                        j.size_bytes = Some(size_bytes);
                        j.downloaded_bytes = size_bytes;
                        j.total_bytes = Some(size_bytes);
                        j.percent = Some(100.0);
                        j.speed_bps = None;
                        j.eta_secs = Some(0);
                        j.error = None;
                        j.rel_file_path = Some(rel);
                        j.updated_at = rfc3339_now();
                    });
                }
                Err(err) => {
                    if err.code == ErrorCode::JobCancelled || cancel.is_cancelled() {
                        let reason = {
                            let guard = manager.inner.lock().unwrap_or_else(|e| e.into_inner());
                            guard.controls.get(&record.id).and_then(|c| c.reason)
                        };
                        match reason {
                            Some(CancelReason::Pause) => {
                                manager.update_job_persist(&record.id, |j| {
                                    j.status = JobStatus::Paused;
                                    j.speed_bps = None;
                                    j.eta_secs = None;
                                    j.updated_at = rfc3339_now();
                                });
                            }
                            _ => {
                                manager.update_job_persist(&record.id, |j| {
                                    j.status = JobStatus::Cancelled;
                                    j.speed_bps = None;
                                    j.eta_secs = None;
                                    j.updated_at = rfc3339_now();
                                });
                            }
                        }
                    } else {
                        manager.mark_failed(&record.id, err);
                    }
                }
            }
        });
    }

    fn mark_failed(&self, id: &str, err: AppError) {
        self.update_job_persist(id, |j| {
            j.status = JobStatus::Failed;
            j.speed_bps = None;
            j.eta_secs = None;
            j.error = Some(err.to_body());
            j.updated_at = rfc3339_now();
        });
    }

    fn update_job<F: FnOnce(&mut JobRecord)>(&self, id: &str, f: F) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(job) = guard.jobs.get_mut(id) {
            f(job);
            let snapshot = job.clone();
            if let Some(ctrl) = guard.controls.get(id) {
                let _ = ctrl.tx.send(snapshot);
            }
        }
    }

    fn update_job_persist<F: FnOnce(&mut JobRecord)>(&self, id: &str, f: F) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(job) = guard.jobs.get_mut(id) {
            f(job);
            let snapshot = job.clone();
            if let Some(ctrl) = guard.controls.get(id) {
                let _ = ctrl.tx.send(snapshot);
            }
            self.persist_locked(&guard);
        }
    }

    fn persist_locked(&self, guard: &Inner) {
        let records: Vec<PersistedJobRef<'_>> = guard
            .jobs
            .values()
            .map(|job| PersistedJobRef {
                job,
                rel_file_path: job.rel_file_path.as_deref(),
            })
            .collect();
        if let Ok(bytes) = serde_json::to_vec(&records) {
            let _ = atomic_write(&self.state_file, &bytes, true);
        }
    }
}

fn derive_title_from_url(raw: &str) -> String {
    if let Ok(url) = url::Url::parse(raw) {
        if let Some(seg) = url
            .path_segments()
            .and_then(|mut s| s.rfind(|p| !p.is_empty()))
        {
            return seg.to_string();
        }
        if let Some(host) = url.host_str() {
            return host.to_string();
        }
    }
    "download".to_string()
}
