use crate::config::Config;
use crate::engine::ytdlp_parse::{
    classify_ytdlp_error, parse_progress_line, parse_ytdlp_json, validate_container,
    validate_format_id,
};
use crate::engine::{
    content_type_for_filename, BoxFuture, CookieGuard, DownloadOutput, DownloadProgress,
    DownloadRequest, DownloadStage, EngineCapabilities, MediaEngine, ProbeRequest, ProbeResult,
};
use crate::error::{AppError, ErrorCode};
use crate::util::{check_free_disk_space, ensure_private_dir, sanitize_filename};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio_util::sync::CancellationToken;

/// Hardened subprocess-based media engine.
/// - Never invokes a shell.
/// - Clears inherited environment and injects minimal safe variables.
/// - Uses Unix `process_group(0)` + `killpg(SIGTERM -> 3s -> SIGKILL)` on cancel/timeout.
/// - Enforces `--ignore-config --no-update --no-exec --restrict-filenames --newline`.
pub struct SubprocessMediaEngine {
    ytdlp_bin: String,
    ffmpeg_bin: String,
    deno_bin: String,
    state_dir: PathBuf,
    probe_timeout: Duration,
    job_timeout: Duration,
    allow_cookies: bool,
    max_file_bytes: u64,
}

impl SubprocessMediaEngine {
    pub fn from_config(config: &Config) -> Self {
        Self {
            ytdlp_bin: config.ytdlp_bin.clone(),
            ffmpeg_bin: config.ffmpeg_bin.clone(),
            deno_bin: config.deno_bin.clone(),
            state_dir: config.state_dir.clone(),
            probe_timeout: Duration::from_secs(config.probe_timeout_secs),
            job_timeout: Duration::from_secs(config.job_timeout_secs),
            allow_cookies: config.allow_cookies,
            max_file_bytes: config.max_file_bytes,
        }
    }

    fn base_command(&self, bin: &str) -> Command {
        let mut cmd = Command::new(bin);
        cmd.env_clear();

        let path = std::env::var("PATH").unwrap_or_else(|_| "/usr/local/bin:/usr/bin:/bin".into());
        let cache_dir = self.state_dir.join("cache");
        let _ = ensure_private_dir(&cache_dir);

        cmd.env("PATH", path);
        cmd.env("HOME", &self.state_dir);
        cmd.env("XDG_CACHE_HOME", cache_dir);
        cmd.env("LANG", "C.UTF-8");
        cmd.env("LC_ALL", "C.UTF-8");
        cmd.stdin(Stdio::null());
        cmd.kill_on_drop(true);

        #[cfg(unix)]
        {
            cmd.process_group(0);
        }

        cmd
    }

    fn check_bin_available(bin: &str) -> bool {
        if bin.contains('/') {
            return Path::new(bin).is_file();
        }
        let path_var = std::env::var("PATH").unwrap_or_default();
        std::env::split_paths(&path_var).any(|dir| dir.join(bin).is_file())
    }

    fn maybe_cookie_guard(
        &self,
        cookies_txt: Option<&str>,
    ) -> Result<Option<CookieGuard>, AppError> {
        let Some(cookies) = cookies_txt else {
            return Ok(None);
        };
        if !self.allow_cookies {
            return Err(AppError::new(
                ErrorCode::CookiesDisabledInCloud,
                "Cookies are disabled in cloud mode",
            ));
        }
        ensure_private_dir(&self.state_dir).map_err(|e| {
            AppError::new(
                ErrorCode::InternalError,
                format!("Cannot create state dir: {e}"),
            )
        })?;
        Ok(Some(CookieGuard::write_temp(&self.state_dir, cookies)?))
    }

    /// Remuxes a media file with `ffmpeg` (`-c copy -movflags +faststart`), falling back to
    /// fragmented MP4 and finally MKV if faststart fails.
    async fn remux_with_fallback(
        &self,
        src: &Path,
        dest_stem_path: &Path,
        desired_ext: &str,
        cancel: &CancellationToken,
    ) -> Result<PathBuf, AppError> {
        let src_str = src.to_string_lossy().into_owned();
        if desired_ext == "mp4" {
            let mp4_out = dest_stem_path.with_extension("mp4");
            let args_faststart = [
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-protocol_whitelist",
                "file,pipe",
                "-i",
                &src_str,
                "-c",
                "copy",
                "-movflags",
                "+faststart",
                &mp4_out.to_string_lossy(),
            ];
            if self.run_ffmpeg(&args_faststart, cancel).await.is_ok() {
                return Ok(mp4_out);
            }
            let _ = std::fs::remove_file(&mp4_out);

            // Fallback 1: fragmented MP4
            let args_fmp4 = [
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-protocol_whitelist",
                "file,pipe",
                "-i",
                &src_str,
                "-c",
                "copy",
                "-movflags",
                "+frag_keyframe+empty_moov+default_base_moof",
                &mp4_out.to_string_lossy(),
            ];
            if self.run_ffmpeg(&args_fmp4, cancel).await.is_ok() {
                return Ok(mp4_out);
            }
            let _ = std::fs::remove_file(&mp4_out);

            // Fallback 2: MKV stream copy
            let mkv_out = dest_stem_path.with_extension("mkv");
            let args_mkv = [
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-protocol_whitelist",
                "file,pipe",
                "-i",
                &src_str,
                "-c",
                "copy",
                &mkv_out.to_string_lossy(),
            ];
            self.run_ffmpeg(&args_mkv, cancel).await?;
            return Ok(mkv_out);
        }

        let target = dest_stem_path.with_extension(desired_ext);
        let args = [
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-protocol_whitelist",
            "file,pipe",
            "-i",
            &src_str,
            "-c",
            "copy",
            &target.to_string_lossy(),
        ];
        self.run_ffmpeg(&args, cancel).await?;
        Ok(target)
    }

    async fn run_ffmpeg(&self, args: &[&str], cancel: &CancellationToken) -> Result<(), AppError> {
        let mut cmd = self.base_command(&self.ffmpeg_bin);
        cmd.args(args);
        cmd.stdout(Stdio::null());
        cmd.stderr(Stdio::piped());

        let mut child = cmd.spawn().map_err(|e| {
            AppError::new(
                ErrorCode::EngineUnavailable,
                format!("Failed to launch ffmpeg ({}): {e}", self.ffmpeg_bin),
            )
        })?;

        let stderr_pipe = child.stderr.take();
        let stderr_task = tokio::spawn(async move {
            let mut out = String::new();
            if let Some(err) = stderr_pipe {
                let mut reader = BufReader::new(err).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    if out.len() < 8192 {
                        out.push_str(&line);
                        out.push('\n');
                    }
                }
            }
            out
        });

        let wait_res = tokio::select! {
            status = child.wait() => status,
            _ = cancel.cancelled() => {
                terminate_process_group(&mut child).await;
                return Err(AppError::new(ErrorCode::JobCancelled, "Remux cancelled"));
            }
        };

        let stderr = stderr_task.await.unwrap_or_default();
        match wait_res {
            Ok(s) if s.success() => Ok(()),
            Ok(s) => Err(AppError::new(
                ErrorCode::FfmpegFailed,
                format!("ffmpeg failed (exit {:?}): {}", s.code(), stderr.trim()),
            )),
            Err(e) => Err(AppError::new(
                ErrorCode::FfmpegFailed,
                format!("ffmpeg wait error: {e}"),
            )),
        }
    }
}

impl MediaEngine for SubprocessMediaEngine {
    fn probe(&self, req: ProbeRequest) -> BoxFuture<'_, Result<ProbeResult, AppError>> {
        Box::pin(async move {
            let cookie_guard = self.maybe_cookie_guard(req.cookies_txt.as_deref())?;

            let mut cmd = self.base_command(&self.ytdlp_bin);
            cmd.arg("-J")
                .arg("--ignore-config")
                .arg("--no-update")
                .arg("--no-exec")
                .arg("--no-warnings")
                .arg("--js-runtimes")
                .arg("deno");

            if !req.allow_playlist {
                cmd.arg("--no-playlist");
            } else {
                cmd.arg("--flat-playlist");
            }

            if let Some(ref cg) = cookie_guard {
                cmd.arg("--cookies").arg(cg.path());
            }

            cmd.arg("--").arg(&req.url);
            cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

            let mut child = cmd.spawn().map_err(|e| {
                AppError::new(
                    ErrorCode::EngineUnavailable,
                    format!("Failed to launch yt-dlp ({}): {e}", self.ytdlp_bin),
                )
            })?;

            let stdout_pipe = child.stdout.take();
            let stderr_pipe = child.stderr.take();

            let stdout_task = tokio::spawn(async move {
                use tokio::io::AsyncReadExt;
                let mut buf = Vec::new();
                if let Some(out) = stdout_pipe {
                    let _ = out.take(32 * 1024 * 1024).read_to_end(&mut buf).await;
                }
                buf
            });
            let stderr_task = tokio::spawn(async move {
                let mut out = String::new();
                if let Some(err) = stderr_pipe {
                    let mut reader = BufReader::new(err).lines();
                    while let Ok(Some(line)) = reader.next_line().await {
                        if out.len() < 16_384 {
                            out.push_str(&line);
                            out.push('\n');
                        }
                    }
                }
                out
            });

            let status = match tokio::time::timeout(self.probe_timeout, child.wait()).await {
                Ok(res) => res.map_err(|e| {
                    AppError::new(ErrorCode::ExtractorFailed, format!("Probe wait error: {e}"))
                })?,
                Err(_) => {
                    terminate_process_group(&mut child).await;
                    return Err(AppError::new(
                        ErrorCode::UpstreamTimeout,
                        format!("Probe timed out after {}s", self.probe_timeout.as_secs()),
                    ));
                }
            };

            let stdout = stdout_task.await.unwrap_or_default();
            let stderr = stderr_task.await.unwrap_or_default();

            if !status.success() {
                let code = classify_ytdlp_error(&stderr);
                let msg = if stderr.trim().is_empty() {
                    format!("yt-dlp exited with status {:?}", status.code())
                } else {
                    stderr.lines().take(6).collect::<Vec<_>>().join(" | ")
                };
                return Err(AppError::new(code, msg));
            }

            parse_ytdlp_json(&req.url, &stdout)
        })
    }

    fn download(&self, req: DownloadRequest) -> BoxFuture<'_, Result<DownloadOutput, AppError>> {
        Box::pin(async move {
            ensure_private_dir(&req.output_dir).map_err(|e| {
                AppError::new(
                    ErrorCode::InternalError,
                    format!("Failed to prepare job directory: {e}"),
                )
            })?;

            // Preflight free-space check (minimum 32 MiB reserve before launching download).
            check_free_disk_space(&req.output_dir, 32 * 1024 * 1024)?;

            let cookie_guard = self.maybe_cookie_guard(req.cookies_txt.as_deref())?;

            let validated_format = match req.format_id.as_deref() {
                Some(f) if !f.trim().is_empty() => Some(validate_format_id(f.trim())?.to_string()),
                _ => None,
            };

            let validated_container = match req.container.as_deref() {
                Some(c) if !c.trim().is_empty() => Some(validate_container(c)?),
                _ => None,
            };

            let max_bytes = req.max_file_bytes.min(self.max_file_bytes);

            let safe_stem = sanitize_filename(&req.filename_stem, &req.job_id, Some("mp4"));
            let stem_only = Path::new(&safe_stem)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(&req.job_id)
                .to_string();

            let out_template = req
                .output_dir
                .join(format!("{stem_only}.%(ext)s"))
                .to_string_lossy()
                .into_owned();

            (req.on_progress)(DownloadProgress {
                status: DownloadStage::Preparing,
                downloaded_bytes: 0,
                total_bytes: None,
                speed_bps: None,
                eta_secs: None,
                percent: Some(0.0),
                message: Some("Starting media engine".to_string()),
            });

            let mut cmd = self.base_command(&self.ytdlp_bin);
            cmd.arg("-N")
                .arg("8")
                .arg("--downloader")
                .arg("dash,m3u8:native")
                .arg("--ignore-config")
                .arg("--no-update")
                .arg("--no-exec")
                .arg("--restrict-filenames")
                .arg("--newline")
                .arg("--no-playlist")
                .arg("--js-runtimes")
                .arg("deno")
                .arg("--max-filesize")
                .arg(max_bytes.to_string())
                .arg("-o")
                .arg(&out_template);

            if let Some(ref cg) = cookie_guard {
                cmd.arg("--cookies").arg(cg.path());
            }

            if let Some(fid) = validated_format {
                cmd.arg("-f").arg(fid);
            } else if req.audio_only {
                cmd.arg("-f").arg("bestaudio/best");
            } else {
                cmd.arg("-f").arg("bv*+ba/b");
            }

            if let Some(ref cont) = validated_container {
                cmd.arg("--merge-output-format").arg(cont);
            }

            cmd.arg("--").arg(&req.url);
            cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

            let mut child = cmd.spawn().map_err(|e| {
                AppError::new(
                    ErrorCode::EngineUnavailable,
                    format!("Failed to launch yt-dlp ({}): {e}", self.ytdlp_bin),
                )
            })?;

            let stdout_pipe = child.stdout.take();
            let stderr_pipe = child.stderr.take();
            let progress_cb = req.on_progress.clone();

            let stdout_task = tokio::spawn(async move {
                if let Some(out) = stdout_pipe {
                    let mut reader = BufReader::new(out).lines();
                    while let Ok(Some(line)) = reader.next_line().await {
                        if let Some(p) = parse_progress_line(&line) {
                            let downloaded = match (p.percent, p.total_bytes) {
                                (Some(pct), Some(tot)) => ((pct / 100.0) * tot as f64) as u64,
                                _ => 0,
                            };
                            (progress_cb)(DownloadProgress {
                                status: DownloadStage::Downloading,
                                downloaded_bytes: downloaded,
                                total_bytes: p.total_bytes,
                                speed_bps: p.speed_bps,
                                eta_secs: p.eta_secs,
                                percent: p.percent,
                                message: None,
                            });
                        }
                    }
                }
            });

            let stderr_task = tokio::spawn(async move {
                let mut err_buf = String::new();
                if let Some(err) = stderr_pipe {
                    let mut reader = BufReader::new(err).lines();
                    while let Ok(Some(line)) = reader.next_line().await {
                        if err_buf.len() < 16_384 {
                            err_buf.push_str(&line);
                            err_buf.push('\n');
                        }
                    }
                }
                err_buf
            });

            let status = tokio::select! {
                res = tokio::time::timeout(self.job_timeout, child.wait()) => {
                    match res {
                        Ok(Ok(s)) => s,
                        Ok(Err(e)) => {
                            return Err(AppError::new(ErrorCode::ExtractorFailed, format!("Wait error: {e}")));
                        }
                        Err(_) => {
                            terminate_process_group(&mut child).await;
                            return Err(AppError::new(ErrorCode::UpstreamTimeout, "Download job timed out"));
                        }
                    }
                }
                _ = req.cancel.cancelled() => {
                    terminate_process_group(&mut child).await;
                    return Err(AppError::new(ErrorCode::JobCancelled, "Download cancelled"));
                }
            };

            let _ = stdout_task.await;
            let stderr = stderr_task.await.unwrap_or_default();

            if !status.success() {
                let code = classify_ytdlp_error(&stderr);
                let msg = if stderr.trim().is_empty() {
                    format!("Download failed with exit status {:?}", status.code())
                } else {
                    stderr.lines().take(6).collect::<Vec<_>>().join(" | ")
                };
                return Err(AppError::new(code, msg));
            }

            let mut final_path = find_downloaded_file(&req.output_dir, &stem_only)?;

            // Optional remux step via ffmpeg with faststart -> fMP4 -> MKV fallback.
            if let Some(ref desired_ext) = validated_container {
                let current_ext = final_path
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                if current_ext != *desired_ext && Self::check_bin_available(&self.ffmpeg_bin) {
                    (req.on_progress)(DownloadProgress {
                        status: DownloadStage::Remuxing,
                        downloaded_bytes: 0,
                        total_bytes: None,
                        speed_bps: None,
                        eta_secs: None,
                        percent: Some(99.0),
                        message: Some(format!("Remuxing to {desired_ext}")),
                    });
                    let remux_stem = req.output_dir.join(format!("{stem_only}_remux"));
                    let remuxed = self
                        .remux_with_fallback(&final_path, &remux_stem, desired_ext, &req.cancel)
                        .await?;
                    let _ = std::fs::remove_file(&final_path);
                    let final_name = sanitize_filename(
                        &format!(
                            "{stem_only}.{}",
                            remuxed
                                .extension()
                                .and_then(|s| s.to_str())
                                .unwrap_or(desired_ext)
                        ),
                        &req.job_id,
                        Some(desired_ext),
                    );
                    let target = req.output_dir.join(&final_name);
                    std::fs::rename(&remuxed, &target).map_err(|e| {
                        AppError::new(
                            ErrorCode::InternalError,
                            format!("Rename after remux failed: {e}"),
                        )
                    })?;
                    final_path = target;
                }
            }

            let meta = std::fs::metadata(&final_path).map_err(|e| {
                AppError::new(ErrorCode::InternalError, format!("Stat output failed: {e}"))
            })?;
            let size_bytes = meta.len();
            if size_bytes > max_bytes {
                let _ = std::fs::remove_file(&final_path);
                return Err(AppError::new(
                    ErrorCode::FileTooLarge,
                    format!(
                        "Output file ({size_bytes} bytes) exceeds MAX_FILE_BYTES ({max_bytes})"
                    ),
                ));
            }

            let filename = final_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("download.mp4")
                .to_string();
            let content_type = content_type_for_filename(&filename).to_string();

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
                file_path: final_path,
                filename,
                content_type,
                size_bytes,
            })
        })
    }

    fn capabilities(&self) -> EngineCapabilities {
        EngineCapabilities {
            ytdlp_available: Self::check_bin_available(&self.ytdlp_bin),
            ffmpeg_available: Self::check_bin_available(&self.ffmpeg_bin),
            deno_available: Self::check_bin_available(&self.deno_bin),
            engine_name: "yt-dlp-native".to_string(),
        }
    }
}

fn find_downloaded_file(dir: &Path, stem: &str) -> Result<PathBuf, AppError> {
    let entries = std::fs::read_dir(dir).map_err(|e| {
        AppError::new(
            ErrorCode::InternalError,
            format!("Failed to read job dir: {e}"),
        )
    })?;

    let mut best: Option<(u64, PathBuf)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if name.ends_with(".part") || name.ends_with(".ytdl") || name.ends_with(".meta.json") {
            continue;
        }
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        if name.starts_with(stem) || best.is_none() {
            match &best {
                Some((prev_size, _)) if size <= *prev_size => {}
                _ => best = Some((size, path)),
            }
        }
    }

    best.map(|(_, p)| p).ok_or_else(|| {
        AppError::new(
            ErrorCode::ExtractorFailed,
            "Media engine finished without producing an output file",
        )
    })
}

#[cfg(unix)]
async fn terminate_process_group(child: &mut Child) {
    if let Some(pid) = child.id() {
        let pgid = -(pid as i32);
        unsafe {
            libc::kill(pgid, libc::SIGTERM);
        }
        match tokio::time::timeout(Duration::from_secs(3), child.wait()).await {
            Ok(_) => return,
            Err(_) => unsafe {
                libc::kill(pgid, libc::SIGKILL);
            },
        }
    }
    let _ = child.kill().await;
    let _ = child.wait().await;
}

#[cfg(not(unix))]
async fn terminate_process_group(child: &mut Child) {
    let _ = child.kill().await;
    let _ = child.wait().await;
}
