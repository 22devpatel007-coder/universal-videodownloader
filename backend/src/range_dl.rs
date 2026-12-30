use crate::error::{AppError, ErrorCode};
use crate::ssrf::{build_safe_client, fetch_with_safe_redirects, map_reqwest_err, validate_url};
use crate::util::{atomic_write, check_free_disk_space};
use futures_util::StreamExt;
use rand::RngCore;
use reqwest::header::{
    HeaderMap, HeaderValue, ACCEPT_ENCODING, ACCEPT_RANGES, CONTENT_ENCODING, CONTENT_LENGTH,
    CONTENT_RANGE, ETAG, IF_RANGE, LAST_MODIFIED, RANGE, RETRY_AFTER,
};
use reqwest::{Client, Method, StatusCode};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

pub const CHUNK_SIZE_BYTES: u64 = 8 * 1024 * 1024; // 8 MiB
pub const INITIAL_CONCURRENCY: usize = 4;
pub const MIN_CONCURRENCY: usize = 1;
pub const MAX_CONCURRENCY: usize = 8;
pub const BACKOFF_BASE_MS: u64 = 500;
pub const BACKOFF_CAP_MS: u64 = 30_000;
pub const MAX_CHUNK_RETRIES: u32 = 6;
pub const AIMD_OK_THRESHOLD: u32 = 4;
pub const AIMD_COOLDOWN_SECS: u64 = 10;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProbeInfo {
    pub final_url: String,
    pub total_size: Option<u64>,
    pub accept_ranges: bool,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub content_type: Option<String>,
    pub content_encoding: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChunkState {
    pub index: usize,
    pub start: u64,
    pub end: u64,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PartMetadata {
    pub url: String,
    pub total_size: u64,
    pub chunk_size: u64,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub chunks: Vec<ChunkState>,
}

impl PartMetadata {
    fn new(probe: &ProbeInfo, total_size: u64) -> Self {
        let mut chunks = Vec::new();
        let mut offset = 0u64;
        let mut idx = 0usize;
        while offset < total_size {
            let end = (offset + CHUNK_SIZE_BYTES - 1).min(total_size - 1);
            chunks.push(ChunkState {
                index: idx,
                start: offset,
                end,
                done: false,
            });
            offset = end + 1;
            idx += 1;
        }
        Self {
            url: probe.final_url.clone(),
            total_size,
            chunk_size: CHUNK_SIZE_BYTES,
            etag: strong_etag(probe.etag.as_deref()).map(ToString::to_string),
            last_modified: probe.last_modified.clone(),
            chunks,
        }
    }

    fn completed_bytes(&self) -> u64 {
        self.chunks
            .iter()
            .filter(|c| c.done)
            .map(|c| c.end - c.start + 1)
            .sum()
    }

    fn validator_header(&self) -> Option<&str> {
        // Prefer strong ETag (never weak W/), else Last-Modified.
        if let Some(ref et) = self.etag {
            if is_strong_etag(et) {
                return Some(et.as_str());
            }
        }
        self.last_modified.as_deref()
    }
}

pub fn is_strong_etag(etag: &str) -> bool {
    let trimmed = etag.trim();
    !trimmed.is_empty() && !trimmed.starts_with("W/") && !trimmed.starts_with("w/")
}

pub fn strong_etag(etag: Option<&str>) -> Option<&str> {
    etag.map(str::trim).filter(|e| is_strong_etag(e))
}

/// Computes Full Jitter exponential backoff duration (`[0, min(cap, base * 2^attempt)]`).
pub fn full_jitter_backoff(attempt: u32) -> Duration {
    let shift = attempt.min(10);
    let exp_ms = BACKOFF_BASE_MS.saturating_mul(1u64 << shift);
    let ceiling_ms = exp_ms.min(BACKOFF_CAP_MS);
    let mut b = [0u8; 8];
    rand::rng().fill_bytes(&mut b);
    let rand_u64 = u64::from_le_bytes(b);
    let ms = if ceiling_ms == 0 {
        0
    } else {
        rand_u64 % (ceiling_ms + 1)
    };
    Duration::from_millis(ms)
}

/// AIMD concurrency controller: halves on congestion, +1 after 4 OK chunks + 10s cooldown.
pub struct AimdController {
    limit: usize,
    ok_streak: u32,
    last_change: Instant,
}

impl AimdController {
    pub fn new(initial: usize) -> Self {
        Self {
            limit: initial.clamp(MIN_CONCURRENCY, MAX_CONCURRENCY),
            ok_streak: 0,
            last_change: Instant::now(),
        }
    }

    pub fn current(&self) -> usize {
        self.limit
    }

    pub fn on_success(&mut self) {
        self.ok_streak += 1;
        if self.ok_streak >= AIMD_OK_THRESHOLD
            && self.last_change.elapsed() >= Duration::from_secs(AIMD_COOLDOWN_SECS)
            && self.limit < MAX_CONCURRENCY
        {
            self.limit += 1;
            self.ok_streak = 0;
            self.last_change = Instant::now();
        }
    }

    pub fn on_congestion(&mut self) {
        self.ok_streak = 0;
        let next = (self.limit / 2).max(MIN_CONCURRENCY);
        if next != self.limit {
            self.limit = next;
            self.last_change = Instant::now();
        }
    }
}

/// Shared per-host `Retry-After` gate preventing thundering herds against rate-limited hosts.
#[derive(Default)]
pub struct HostRetryGate {
    next_allowed: Mutex<HashMap<String, Instant>>,
}

impl HostRetryGate {
    pub async fn wait_for_host(&self, host: &str, cancel: &CancellationToken) -> bool {
        loop {
            let sleep_dur = {
                let map = self.next_allowed.lock().unwrap_or_else(|e| e.into_inner());
                map.get(host).and_then(|&until| {
                    let now = Instant::now();
                    if until > now {
                        Some(until - now)
                    } else {
                        None
                    }
                })
            };
            match sleep_dur {
                Some(dur) => {
                    tokio::select! {
                        _ = tokio::time::sleep(dur) => {},
                        _ = cancel.cancelled() => return false,
                    }
                }
                None => return true,
            }
        }
    }

    pub fn defer_host(&self, host: &str, dur: Duration) {
        let mut map = self.next_allowed.lock().unwrap_or_else(|e| e.into_inner());
        let target = Instant::now() + dur;
        let entry = map.entry(host.to_string()).or_insert(target);
        if target > *entry {
            *entry = target;
        }
    }
}

fn parse_retry_after(headers: &HeaderMap) -> Option<Duration> {
    let val = headers.get(RETRY_AFTER)?.to_str().ok()?.trim();
    if let Ok(secs) = val.parse::<u64>() {
        return Some(Duration::from_secs(secs.min(120)));
    }
    None
}

fn identity_headers() -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert(ACCEPT_ENCODING, HeaderValue::from_static("identity"));
    h
}

fn is_non_identity_encoding(headers: &HeaderMap) -> bool {
    headers
        .get(CONTENT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .map(|s| {
            let t = s.trim().to_ascii_lowercase();
            !t.is_empty() && t != "identity"
        })
        .unwrap_or(false)
}

fn parse_total_from_content_range(header: &str) -> Option<u64> {
    // e.g. "bytes 0-0/123456"
    let slash = header.rsplit_once('/')?.1.trim();
    if slash == "*" {
        return None;
    }
    slash.parse::<u64>().ok()
}

/// Probes a URL with `HEAD` -> fallback `GET Range: bytes=0-0` -> fallback metadata.
pub async fn probe_url(
    client: &Client,
    url: &str,
    allow_local_urls: bool,
) -> Result<ProbeInfo, AppError> {
    let headers = identity_headers();

    // 1. Try HEAD first
    if let Ok((final_url, resp)) =
        fetch_with_safe_redirects(client, Method::HEAD, url, headers.clone(), allow_local_urls)
            .await
    {
        if resp.status().is_success() {
            let non_identity = is_non_identity_encoding(resp.headers());
            let total_size = if non_identity {
                None
            } else {
                resp.headers()
                    .get(CONTENT_LENGTH)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.parse::<u64>().ok())
            };
            let accept_ranges = !non_identity
                && resp
                    .headers()
                    .get(ACCEPT_RANGES)
                    .and_then(|v| v.to_str().ok())
                    .map(|s| s.trim().eq_ignore_ascii_case("bytes"))
                    .unwrap_or(false);
            let etag = resp
                .headers()
                .get(ETAG)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            let last_modified = resp
                .headers()
                .get(LAST_MODIFIED)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            let content_type = resp
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            let content_encoding = resp
                .headers()
                .get(CONTENT_ENCODING)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());

            if total_size.is_some() && accept_ranges {
                return Ok(ProbeInfo {
                    final_url: final_url.to_string(),
                    total_size,
                    accept_ranges,
                    etag,
                    last_modified,
                    content_type,
                    content_encoding,
                });
            }
            // Fall through to GET Range: bytes=0-0 if HEAD lacked Accept-Ranges/Content-Length.
        }
    }

    // 2. Fallback: GET with Range: bytes=0-0
    let mut range_headers = identity_headers();
    range_headers.insert(RANGE, HeaderValue::from_static("bytes=0-0"));

    let (final_url, resp) =
        fetch_with_safe_redirects(client, Method::GET, url, range_headers, allow_local_urls)
            .await?;

    let status = resp.status();
    if !status.is_success() && status != StatusCode::PARTIAL_CONTENT {
        return Err(AppError::new(
            ErrorCode::UpstreamHttpError,
            format!("Probe failed with HTTP status {}", status.as_u16()),
        ));
    }

    let non_identity = is_non_identity_encoding(resp.headers());
    let etag = resp
        .headers()
        .get(ETAG)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let last_modified = resp
        .headers()
        .get(LAST_MODIFIED)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let content_encoding = resp
        .headers()
        .get(CONTENT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let (accept_ranges, total_size) = if status == StatusCode::PARTIAL_CONTENT && !non_identity {
        let total = resp
            .headers()
            .get(CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(parse_total_from_content_range);
        (total.is_some(), total)
    } else if !non_identity {
        let total = resp
            .headers()
            .get(CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u64>().ok());
        (false, total)
    } else {
        (false, None)
    };

    Ok(ProbeInfo {
        final_url: final_url.to_string(),
        total_size,
        accept_ranges,
        etag,
        last_modified,
        content_type,
        content_encoding,
    })
}

pub struct RangeDownloadOptions {
    pub url: String,
    pub dest_path: PathBuf,
    pub max_file_bytes: u64,
    pub allow_local_urls: bool,
    pub cancel: CancellationToken,
    pub on_progress: Arc<dyn Fn(u64, Option<u64>) + Send + Sync>,
}

/// Downloads `opts.url` into `opts.dest_path` using resilient parallel HTTP Range chunks
/// (or falls back to single-stream download when Range or identity encoding is unavailable).
pub async fn download_file_resilient(opts: RangeDownloadOptions) -> Result<u64, AppError> {
    let client = build_safe_client(opts.allow_local_urls, Some(Duration::from_secs(30)));
    let probe = probe_url(&client, &opts.url, opts.allow_local_urls).await?;

    if let Some(size) = probe.total_size {
        if size > opts.max_file_bytes {
            return Err(AppError::new(
                ErrorCode::FileTooLarge,
                format!(
                    "Remote file size ({size} bytes) exceeds MAX_FILE_BYTES ({})",
                    opts.max_file_bytes
                ),
            ));
        }
        if let Some(parent) = opts.dest_path.parent() {
            check_free_disk_space(parent, size)?;
        }
    }

    let part_path = sidecar_path(&opts.dest_path, "part");
    let meta_path = sidecar_path(&opts.dest_path, "meta.json");

    if !probe.accept_ranges || probe.total_size.is_none() || probe.total_size == Some(0) {
        let written = download_single_stream(
            &client,
            &probe.final_url,
            &part_path,
            opts.max_file_bytes,
            opts.allow_local_urls,
            &opts.cancel,
            opts.on_progress,
        )
        .await?;
        let _ = std::fs::remove_file(&meta_path);
        std::fs::rename(&part_path, &opts.dest_path).map_err(|e| {
            AppError::new(
                ErrorCode::InternalError,
                format!("Failed to finalize downloaded file: {e}"),
            )
        })?;
        return Ok(written);
    }

    let total_size = probe.total_size.unwrap();
    let host = validate_url(&probe.final_url, opts.allow_local_urls)?
        .host_str()
        .unwrap_or("")
        .to_string();

    // Attempt to load checkpoint metadata for resume if validators match.
    let meta = load_compatible_meta(&meta_path, &part_path, &probe, total_size)
        .unwrap_or_else(|| PartMetadata::new(&probe, total_size));

    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&part_path)
        .map_err(|e| {
            AppError::new(
                ErrorCode::InternalError,
                format!("Failed to open .part file: {e}"),
            )
        })?;
    file.set_len(total_size).map_err(|e| {
        AppError::new(
            ErrorCode::InsufficientStorage,
            format!("Failed to preallocate .part file: {e}"),
        )
    })?;
    persist_meta(&meta_path, &meta)?;

    let file = Arc::new(file);
    let meta_arc = Arc::new(Mutex::new(meta));
    let aimd = Arc::new(Mutex::new(AimdController::new(INITIAL_CONCURRENCY)));
    let gate = Arc::new(HostRetryGate::default());
    let sem = Arc::new(Semaphore::new(MAX_CONCURRENCY));
    let restart_single = Arc::new(std::sync::atomic::AtomicBool::new(false));

    let pending_indices: Vec<usize> = {
        let g = meta_arc.lock().unwrap_or_else(|e| e.into_inner());
        (opts.on_progress)(g.completed_bytes(), Some(total_size));
        g.chunks
            .iter()
            .filter(|c| !c.done)
            .map(|c| c.index)
            .collect()
    };

    let mut handles = Vec::new();
    for idx in pending_indices {
        if opts.cancel.is_cancelled() {
            return Err(AppError::new(
                ErrorCode::JobCancelled,
                "Download paused or cancelled",
            ));
        }

        // Respect dynamic AIMD concurrency limit by acquiring permits carefully.
        let target_limit = aimd.lock().unwrap_or_else(|e| e.into_inner()).current();
        while MAX_CONCURRENCY - sem.available_permits() >= target_limit {
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(25)) => {},
                _ = opts.cancel.cancelled() => {
                    return Err(AppError::new(ErrorCode::JobCancelled, "Download paused or cancelled"));
                }
            }
            if restart_single.load(std::sync::atomic::Ordering::SeqCst) {
                break;
            }
        }
        if restart_single.load(std::sync::atomic::Ordering::SeqCst) {
            break;
        }

        let permit = tokio::select! {
            p = sem.clone().acquire_owned() => p.map_err(|_| AppError::new(ErrorCode::InternalError, "semaphore closed"))?,
            _ = opts.cancel.cancelled() => {
                return Err(AppError::new(ErrorCode::JobCancelled, "Download paused or cancelled"));
            }
        };

        let client = client.clone();
        let url = probe.final_url.clone();
        let host = host.clone();
        let file = file.clone();
        let meta_arc = meta_arc.clone();
        let meta_path = meta_path.clone();
        let aimd = aimd.clone();
        let gate = gate.clone();
        let cancel = opts.cancel.clone();
        let on_progress = opts.on_progress.clone();
        let restart_single = restart_single.clone();
        let allow_local = opts.allow_local_urls;

        let handle = tokio::spawn(async move {
            let _permit = permit;
            let (chunk, validator) = {
                let g = meta_arc.lock().unwrap_or_else(|e| e.into_inner());
                (
                    g.chunks[idx].clone(),
                    g.validator_header().map(ToString::to_string),
                )
            };

            let res = fetch_chunk_with_retry(
                &client,
                &url,
                &host,
                &chunk,
                validator.as_deref(),
                allow_local,
                &file,
                &aimd,
                &gate,
                &cancel,
            )
            .await;

            match res {
                Ok(ChunkOutcome::Completed) => {
                    let done_bytes = {
                        let mut g = meta_arc.lock().unwrap_or_else(|e| e.into_inner());
                        g.chunks[idx].done = true;
                        let _ = persist_meta(&meta_path, &g);
                        g.completed_bytes()
                    };
                    (on_progress)(done_bytes, Some(total_size));
                    Ok(())
                }
                Ok(ChunkOutcome::FallbackSingleStream) => {
                    restart_single.store(true, std::sync::atomic::Ordering::SeqCst);
                    Ok(())
                }
                Err(e) => Err(e),
            }
        });
        handles.push(handle);
    }

    let mut first_err: Option<AppError> = None;
    for handle in handles {
        match handle.await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                if first_err.is_none() {
                    first_err = Some(e);
                }
            }
            Err(join_err) => {
                if first_err.is_none() {
                    first_err = Some(AppError::new(
                        ErrorCode::InternalError,
                        format!("Chunk worker panicked: {join_err}"),
                    ));
                }
            }
        }
    }

    if restart_single.load(std::sync::atomic::Ordering::SeqCst) {
        // Server returned 200 OK instead of 206 (or changed encoding/resource): restart cleanly from 0.
        let _ = std::fs::remove_file(&meta_path);
        let _ = std::fs::remove_file(&part_path);
        let written = download_single_stream(
            &client,
            &probe.final_url,
            &part_path,
            opts.max_file_bytes,
            opts.allow_local_urls,
            &opts.cancel,
            opts.on_progress,
        )
        .await?;
        std::fs::rename(&part_path, &opts.dest_path).map_err(|e| {
            AppError::new(
                ErrorCode::InternalError,
                format!("Failed to finalize downloaded file: {e}"),
            )
        })?;
        return Ok(written);
    }

    if let Some(err) = first_err {
        return Err(err);
    }

    if opts.cancel.is_cancelled() {
        return Err(AppError::new(
            ErrorCode::JobCancelled,
            "Download paused or cancelled",
        ));
    }

    file.sync_all().map_err(|e| {
        AppError::new(
            ErrorCode::InternalError,
            format!("Failed to fsync .part file: {e}"),
        )
    })?;
    drop(file);

    std::fs::rename(&part_path, &opts.dest_path).map_err(|e| {
        AppError::new(
            ErrorCode::InternalError,
            format!("Failed to rename .part file to destination: {e}"),
        )
    })?;
    let _ = std::fs::remove_file(&meta_path);

    Ok(total_size)
}

enum ChunkOutcome {
    Completed,
    FallbackSingleStream,
}

#[allow(clippy::too_many_arguments)]
async fn fetch_chunk_with_retry(
    client: &Client,
    url: &str,
    host: &str,
    chunk: &ChunkState,
    validator: Option<&str>,
    allow_local_urls: bool,
    file: &Arc<File>,
    aimd: &Arc<Mutex<AimdController>>,
    gate: &Arc<HostRetryGate>,
    cancel: &CancellationToken,
) -> Result<ChunkOutcome, AppError> {
    let expected_len = chunk.end - chunk.start + 1;

    for attempt in 0..=MAX_CHUNK_RETRIES {
        if !gate.wait_for_host(host, cancel).await {
            return Err(AppError::new(
                ErrorCode::JobCancelled,
                "Download paused or cancelled",
            ));
        }

        let mut headers = identity_headers();
        if let Ok(v) = HeaderValue::from_str(&format!("bytes={}-{}", chunk.start, chunk.end)) {
            headers.insert(RANGE, v);
        }
        if let Some(val) = validator {
            if let Ok(hv) = HeaderValue::from_str(val) {
                headers.insert(IF_RANGE, hv);
            }
        }

        let resp_res =
            fetch_with_safe_redirects(client, Method::GET, url, headers, allow_local_urls).await;

        let (_, resp) = match resp_res {
            Ok(pair) => pair,
            Err(err) => {
                aimd.lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .on_congestion();
                if attempt == MAX_CHUNK_RETRIES {
                    return Err(err);
                }
                let wait = full_jitter_backoff(attempt);
                tokio::select! {
                    _ = tokio::time::sleep(wait) => continue,
                    _ = cancel.cancelled() => return Err(AppError::new(ErrorCode::JobCancelled, "Download cancelled")),
                }
            }
        };

        let status = resp.status();
        if status == StatusCode::TOO_MANY_REQUESTS || status == StatusCode::SERVICE_UNAVAILABLE {
            aimd.lock()
                .unwrap_or_else(|e| e.into_inner())
                .on_congestion();
            let wait =
                parse_retry_after(resp.headers()).unwrap_or_else(|| full_jitter_backoff(attempt));
            gate.defer_host(host, wait);
            if attempt == MAX_CHUNK_RETRIES {
                return Err(AppError::new(
                    ErrorCode::RateLimited,
                    format!("Upstream returned HTTP {}", status.as_u16()),
                ));
            }
            continue;
        }

        if status == StatusCode::OK {
            // Server ignored Range or If-Range failed: restart cleanly as single stream from byte 0.
            return Ok(ChunkOutcome::FallbackSingleStream);
        }

        if status == StatusCode::RANGE_NOT_SATISFIABLE {
            // Resource changed size or range invalid -> restart cleanly.
            return Ok(ChunkOutcome::FallbackSingleStream);
        }

        if status != StatusCode::PARTIAL_CONTENT {
            if status.is_server_error() && attempt < MAX_CHUNK_RETRIES {
                aimd.lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .on_congestion();
                let wait = full_jitter_backoff(attempt);
                tokio::select! {
                    _ = tokio::time::sleep(wait) => continue,
                    _ = cancel.cancelled() => return Err(AppError::new(ErrorCode::JobCancelled, "Download cancelled")),
                }
            }
            return Err(AppError::new(
                ErrorCode::UpstreamHttpError,
                format!(
                    "Unexpected HTTP status {} for range chunk {}",
                    status.as_u16(),
                    chunk.index
                ),
            ));
        }

        if is_non_identity_encoding(resp.headers()) {
            return Ok(ChunkOutcome::FallbackSingleStream);
        }

        let mut stream = resp.bytes_stream();
        let mut offset = chunk.start;
        let mut received = 0u64;
        let mut failed_mid_stream = false;

        loop {
            let next_item = tokio::select! {
                item = stream.next() => item,
                _ = cancel.cancelled() => {
                    return Err(AppError::new(ErrorCode::JobCancelled, "Download paused or cancelled"));
                }
            };

            match next_item {
                Some(Ok(bytes)) => {
                    let len = bytes.len() as u64;
                    if received + len > expected_len {
                        return Ok(ChunkOutcome::FallbackSingleStream);
                    }
                    write_positional(file, &bytes, offset)?;
                    offset += len;
                    received += len;
                }
                Some(Err(_)) => {
                    failed_mid_stream = true;
                    break;
                }
                None => break,
            }
        }

        if !failed_mid_stream && received == expected_len {
            aimd.lock().unwrap_or_else(|e| e.into_inner()).on_success();
            return Ok(ChunkOutcome::Completed);
        }

        aimd.lock()
            .unwrap_or_else(|e| e.into_inner())
            .on_congestion();
        if attempt == MAX_CHUNK_RETRIES {
            return Err(AppError::new(
                ErrorCode::UpstreamHttpError,
                format!(
                    "Incomplete chunk {} after retries ({received}/{expected_len} bytes)",
                    chunk.index
                ),
            ));
        }
        let wait = full_jitter_backoff(attempt);
        tokio::select! {
            _ = tokio::time::sleep(wait) => {},
            _ = cancel.cancelled() => return Err(AppError::new(ErrorCode::JobCancelled, "Download cancelled")),
        }
    }

    Err(AppError::new(
        ErrorCode::UpstreamHttpError,
        "Exhausted chunk retries",
    ))
}

async fn download_single_stream(
    client: &Client,
    url: &str,
    part_path: &Path,
    max_file_bytes: u64,
    allow_local_urls: bool,
    cancel: &CancellationToken,
    on_progress: Arc<dyn Fn(u64, Option<u64>) + Send + Sync>,
) -> Result<u64, AppError> {
    let (_, resp) = fetch_with_safe_redirects(
        client,
        Method::GET,
        url,
        identity_headers(),
        allow_local_urls,
    )
    .await?;

    if !resp.status().is_success() {
        return Err(AppError::new(
            ErrorCode::UpstreamHttpError,
            format!(
                "Single-stream download failed with HTTP {}",
                resp.status().as_u16()
            ),
        ));
    }

    let total = if is_non_identity_encoding(resp.headers()) {
        None
    } else {
        resp.content_length()
    };

    if let Some(t) = total {
        if t > max_file_bytes {
            return Err(AppError::new(
                ErrorCode::FileTooLarge,
                format!("File size {t} exceeds MAX_FILE_BYTES {max_file_bytes}"),
            ));
        }
    }

    let mut file = File::create(part_path).map_err(|e| {
        AppError::new(
            ErrorCode::InternalError,
            format!("Failed to create output file: {e}"),
        )
    })?;

    let mut stream = resp.bytes_stream();
    let mut written = 0u64;

    loop {
        let next = tokio::select! {
            item = stream.next() => item,
            _ = cancel.cancelled() => return Err(AppError::new(ErrorCode::JobCancelled, "Download cancelled")),
        };
        match next {
            Some(Ok(bytes)) => {
                let len = bytes.len() as u64;
                if written + len > max_file_bytes {
                    drop(file);
                    let _ = std::fs::remove_file(part_path);
                    return Err(AppError::new(
                        ErrorCode::FileTooLarge,
                        format!("Stream exceeded MAX_FILE_BYTES ({max_file_bytes})"),
                    ));
                }
                file.write_all(&bytes).map_err(|e| {
                    AppError::new(
                        ErrorCode::InsufficientStorage,
                        format!("Disk write failed: {e}"),
                    )
                })?;
                written += len;
                (on_progress)(written, total);
            }
            Some(Err(e)) => return Err(map_reqwest_err(e)),
            None => break,
        }
    }

    file.sync_all()
        .map_err(|e| AppError::new(ErrorCode::InternalError, format!("fsync failed: {e}")))?;
    Ok(written)
}

#[cfg(unix)]
fn write_positional(file: &File, buf: &[u8], offset: u64) -> Result<(), AppError> {
    use std::os::unix::fs::FileExt;
    file.write_all_at(buf, offset).map_err(|e| {
        AppError::new(
            ErrorCode::InsufficientStorage,
            format!("Positional write at offset {offset} failed: {e}"),
        )
    })
}

#[cfg(not(unix))]
fn write_positional(file: &File, buf: &[u8], offset: u64) -> Result<(), AppError> {
    use std::io::{Seek, SeekFrom};
    let mut cloned = file
        .try_clone()
        .map_err(|e| AppError::new(ErrorCode::InternalError, format!("File clone failed: {e}")))?;
    cloned
        .seek(SeekFrom::Start(offset))
        .and_then(|_| cloned.write_all(buf))
        .map_err(|e| {
            AppError::new(
                ErrorCode::InsufficientStorage,
                format!("Write at offset {offset} failed: {e}"),
            )
        })
}

fn sidecar_path(dest: &Path, ext: &str) -> PathBuf {
    let mut os = dest.as_os_str().to_os_string();
    os.push(".");
    os.push(ext);
    PathBuf::from(os)
}

fn load_compatible_meta(
    meta_path: &Path,
    part_path: &Path,
    probe: &ProbeInfo,
    total_size: u64,
) -> Option<PartMetadata> {
    if !part_path.exists() {
        return None;
    }
    let raw = std::fs::read_to_string(meta_path).ok()?;
    let meta: PartMetadata = serde_json::from_str(&raw).ok()?;
    if meta.total_size != total_size || meta.url != probe.final_url {
        return None;
    }
    if let Some(strong) = strong_etag(probe.etag.as_deref()) {
        if meta.etag.as_deref() != Some(strong) {
            return None;
        }
    } else if meta.last_modified != probe.last_modified {
        return None;
    }
    Some(meta)
}

fn persist_meta(meta_path: &Path, meta: &PartMetadata) -> Result<(), AppError> {
    let json = serde_json::to_vec(meta).map_err(|e| {
        AppError::new(
            ErrorCode::InternalError,
            format!("Failed to serialize part metadata: {e}"),
        )
    })?;
    atomic_write(meta_path, &json, false).map_err(|e| {
        AppError::new(
            ErrorCode::InternalError,
            format!("Failed to persist part metadata: {e}"),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strong_etag_filter_rejects_weak() {
        assert!(!is_strong_etag("W/\"abc123\""));
        assert!(!is_strong_etag("w/\"abc123\""));
        assert!(is_strong_etag("\"abc123\""));
        assert_eq!(strong_etag(Some("W/\"1\"")), None);
        assert_eq!(strong_etag(Some("\"1\"")), Some("\"1\""));
    }

    #[test]
    fn aimd_halves_on_congestion() {
        let mut c = AimdController::new(8);
        c.on_congestion();
        assert_eq!(c.current(), 4);
        c.on_congestion();
        assert_eq!(c.current(), 2);
        c.on_congestion();
        assert_eq!(c.current(), 1);
        c.on_congestion();
        assert_eq!(c.current(), 1);
    }

    #[test]
    fn full_jitter_is_bounded() {
        for attempt in 0..12 {
            let d = full_jitter_backoff(attempt);
            assert!(d <= Duration::from_millis(BACKOFF_CAP_MS));
        }
    }
}
