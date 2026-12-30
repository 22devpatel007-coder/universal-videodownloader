pub mod mock;
pub mod subprocess;
pub mod ytdlp_parse;

use crate::error::{AppError, ErrorCode};
use crate::util::atomic_write;
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FormatInfo {
    pub format_id: String,
    pub ext: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolution: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vcodec: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub acodec: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filesize: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tbr_kbps: Option<f64>,
    pub has_video: bool,
    pub has_audio: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub protocol: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubtitleInfo {
    pub lang: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub ext: String,
    pub auto_generated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaylistEntrySummary {
    pub index: usize,
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_secs: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProbeResult {
    pub url: String,
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uploader: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_secs: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extractor: Option<String>,
    pub is_live: bool,
    pub is_playlist: bool,
    /// When a URL contains both a video ID and playlist ID (e.g. `watch?v=...&list=...`),
    /// this flags the ambiguity so the UI can offer single-video vs playlist selection.
    pub video_in_playlist: bool,
    pub formats: Vec<FormatInfo>,
    pub subtitles: Vec<SubtitleInfo>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub playlist_entries: Vec<PlaylistEntrySummary>,
}

#[derive(Debug, Clone)]
pub struct ProbeRequest {
    pub url: String,
    pub cookies_txt: Option<String>,
    pub allow_playlist: bool,
}

#[derive(Debug, Clone)]
pub struct DownloadProgress {
    pub status: DownloadStage,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub speed_bps: Option<f64>,
    pub eta_secs: Option<u64>,
    pub percent: Option<f64>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DownloadStage {
    Preparing,
    Downloading,
    Remuxing,
    Completed,
}

#[derive(Clone)]
pub struct DownloadRequest {
    pub job_id: String,
    pub url: String,
    pub output_dir: PathBuf,
    pub filename_stem: String,
    pub format_id: Option<String>,
    pub audio_only: bool,
    pub container: Option<String>,
    pub cookies_txt: Option<String>,
    pub max_file_bytes: u64,
    pub cancel: CancellationToken,
    pub on_progress: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
}

#[derive(Debug, Clone)]
pub struct DownloadOutput {
    pub file_path: PathBuf,
    pub filename: String,
    pub content_type: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EngineCapabilities {
    pub ytdlp_available: bool,
    pub ffmpeg_available: bool,
    pub deno_available: bool,
    pub engine_name: String,
}

/// Abstract media extraction and download engine (implemented by `SubprocessMediaEngine`
/// and `MockMediaEngine`).
pub trait MediaEngine: Send + Sync + 'static {
    fn probe(&self, req: ProbeRequest) -> BoxFuture<'_, Result<ProbeResult, AppError>>;
    fn download(&self, req: DownloadRequest) -> BoxFuture<'_, Result<DownloadOutput, AppError>>;
    fn capabilities(&self) -> EngineCapabilities;
}

/// RAII guard for a temporary Netscape `cookies.txt` file created with mode `0600`.
/// Automatically deleted on drop to avoid persisting user credentials on disk.
pub struct CookieGuard {
    path: PathBuf,
}

impl CookieGuard {
    pub fn write_temp(dir: &Path, contents: &str) -> Result<Self, AppError> {
        if contents.trim().is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidRequest,
                "Cookies payload must not be empty",
            ));
        }
        if contents.len() > 1024 * 1024 {
            return Err(AppError::new(
                ErrorCode::InvalidRequest,
                "Cookies payload exceeds 1 MiB limit",
            ));
        }
        let path = dir.join(format!(
            ".uvd-cookies-{}.txt",
            uuid::Uuid::new_v4().simple()
        ));
        atomic_write(&path, contents.as_bytes(), true).map_err(|e| {
            AppError::new(
                ErrorCode::InternalError,
                format!("Failed to write temporary cookies file: {e}"),
            )
        })?;
        Ok(Self { path })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for CookieGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// Guess a reasonable MIME Content-Type from filename extension.
pub fn content_type_for_filename(filename: &str) -> &'static str {
    let ext = Path::new(filename)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "mkv" => "video/x-matroska",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "avi" => "video/x-msvideo",
        "flv" => "video/x-flv",
        "ts" => "video/mp2t",
        "m4a" => "audio/mp4",
        "mp3" => "audio/mpeg",
        "aac" => "audio/aac",
        "opus" | "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "vtt" => "text/vtt; charset=utf-8",
        "srt" => "application/x-subrip; charset=utf-8",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        _ => "application/octet-stream",
    }
}
