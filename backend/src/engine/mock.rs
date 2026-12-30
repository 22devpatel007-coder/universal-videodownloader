use crate::engine::ytdlp_parse::{is_video_in_playlist_url, validate_format_id};
use crate::engine::{
    content_type_for_filename, BoxFuture, DownloadOutput, DownloadProgress, DownloadRequest,
    DownloadStage, EngineCapabilities, FormatInfo, MediaEngine, ProbeRequest, ProbeResult,
    SubtitleInfo,
};
use crate::error::{AppError, ErrorCode};
use crate::util::sanitize_filename;
use std::time::Duration;

/// Deterministic mock media engine exported for integration tests.
#[derive(Clone, Default)]
pub struct MockMediaEngine {
    pub fail_probe_with: Option<ErrorCode>,
    pub fail_download_with: Option<ErrorCode>,
    pub simulated_payload: Vec<u8>,
    pub delay_ms: u64,
}

impl MockMediaEngine {
    pub fn new() -> Self {
        Self {
            fail_probe_with: None,
            fail_download_with: None,
            simulated_payload: b"MOCK_MP4_PAYLOAD_0123456789abcdefghijklmnopqrstuvwxyz".to_vec(),
            delay_ms: 0,
        }
    }

    pub fn with_payload(mut self, payload: Vec<u8>) -> Self {
        self.simulated_payload = payload;
        self
    }

    pub fn with_probe_error(mut self, code: ErrorCode) -> Self {
        self.fail_probe_with = Some(code);
        self
    }

    pub fn with_download_error(mut self, code: ErrorCode) -> Self {
        self.fail_download_with = Some(code);
        self
    }

    pub fn with_delay_ms(mut self, delay_ms: u64) -> Self {
        self.delay_ms = delay_ms;
        self
    }
}

impl MediaEngine for MockMediaEngine {
    fn probe(&self, req: ProbeRequest) -> BoxFuture<'_, Result<ProbeResult, AppError>> {
        let fail = self.fail_probe_with;
        let payload_len = self.simulated_payload.len() as u64;
        Box::pin(async move {
            if let Some(code) = fail {
                return Err(AppError::new(
                    code,
                    format!("Mock probe failure: {}", code.as_str()),
                ));
            }
            Ok(ProbeResult {
                url: req.url.clone(),
                id: "mock-id-001".to_string(),
                title: "Mock Sample Video".to_string(),
                uploader: Some("Mock Channel".to_string()),
                duration_secs: Some(42.0),
                thumbnail: Some("https://example.com/thumb.jpg".to_string()),
                extractor: Some("MockExtractor".to_string()),
                is_live: false,
                is_playlist: false,
                video_in_playlist: is_video_in_playlist_url(&req.url),
                formats: vec![
                    FormatInfo {
                        format_id: "18".to_string(),
                        ext: "mp4".to_string(),
                        resolution: Some("640x360".to_string()),
                        width: Some(640),
                        height: Some(360),
                        fps: Some(30.0),
                        vcodec: Some("avc1".to_string()),
                        acodec: Some("mp4a".to_string()),
                        filesize: Some(payload_len),
                        tbr_kbps: Some(500.0),
                        has_video: true,
                        has_audio: true,
                        protocol: Some("https".to_string()),
                        format_note: Some("360p".to_string()),
                    },
                    FormatInfo {
                        format_id: "140".to_string(),
                        ext: "m4a".to_string(),
                        resolution: None,
                        width: None,
                        height: None,
                        fps: None,
                        vcodec: Some("none".to_string()),
                        acodec: Some("mp4a".to_string()),
                        filesize: Some(payload_len / 2),
                        tbr_kbps: Some(128.0),
                        has_video: false,
                        has_audio: true,
                        protocol: Some("https".to_string()),
                        format_note: Some("audio".to_string()),
                    },
                ],
                subtitles: vec![SubtitleInfo {
                    lang: "en".to_string(),
                    name: Some("English".to_string()),
                    ext: "vtt".to_string(),
                    auto_generated: false,
                }],
                playlist_entries: Vec::new(),
            })
        })
    }

    fn download(&self, req: DownloadRequest) -> BoxFuture<'_, Result<DownloadOutput, AppError>> {
        let fail = self.fail_download_with;
        let payload = self.simulated_payload.clone();
        let delay_ms = self.delay_ms;

        Box::pin(async move {
            if let Some(ref fid) = req.format_id {
                if !fid.trim().is_empty() {
                    validate_format_id(fid.trim())?;
                }
            }

            if let Some(code) = fail {
                return Err(AppError::new(
                    code,
                    format!("Mock download failure: {}", code.as_str()),
                ));
            }

            std::fs::create_dir_all(&req.output_dir).map_err(|e| {
                AppError::new(ErrorCode::InternalError, format!("mkdir failed: {e}"))
            })?;

            (req.on_progress)(DownloadProgress {
                status: DownloadStage::Downloading,
                downloaded_bytes: payload.len() as u64 / 2,
                total_bytes: Some(payload.len() as u64),
                speed_bps: Some(1024.0 * 1024.0),
                eta_secs: Some(1),
                percent: Some(50.0),
                message: Some("Downloading mock payload".to_string()),
            });

            if delay_ms > 0 {
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_millis(delay_ms)) => {},
                    _ = req.cancel.cancelled() => {
                        return Err(AppError::new(ErrorCode::JobCancelled, "Cancelled"));
                    }
                }
            }

            if req.cancel.is_cancelled() {
                return Err(AppError::new(ErrorCode::JobCancelled, "Cancelled"));
            }

            let ext = if req.audio_only {
                "m4a"
            } else {
                req.container.as_deref().unwrap_or("mp4")
            };
            let filename = sanitize_filename(&req.filename_stem, &req.job_id, Some(ext));
            let file_path = req.output_dir.join(&filename);
            std::fs::write(&file_path, &payload).map_err(|e| {
                AppError::new(ErrorCode::InternalError, format!("write failed: {e}"))
            })?;

            let size_bytes = payload.len() as u64;
            (req.on_progress)(DownloadProgress {
                status: DownloadStage::Completed,
                downloaded_bytes: size_bytes,
                total_bytes: Some(size_bytes),
                speed_bps: None,
                eta_secs: Some(0),
                percent: Some(100.0),
                message: Some("Completed".to_string()),
            });

            Ok(DownloadOutput {
                file_path,
                filename: filename.clone(),
                content_type: content_type_for_filename(&filename).to_string(),
                size_bytes,
            })
        })
    }

    fn capabilities(&self) -> EngineCapabilities {
        EngineCapabilities {
            ytdlp_available: true,
            ffmpeg_available: true,
            deno_available: true,
            engine_name: "mock".to_string(),
        }
    }
}
