use crate::engine::{FormatInfo, PlaylistEntrySummary, ProbeResult, SubtitleInfo};
use crate::error::{AppError, ErrorCode};
use serde_json::Value;
use url::Url;

/// Validates `format_id` strictly against `^[A-Za-z0-9_.-]{1,32}$` and forbids leading `-`.
pub fn validate_format_id(format_id: &str) -> Result<&str, AppError> {
    if format_id.is_empty() || format_id.len() > 32 {
        return Err(AppError::new(
            ErrorCode::InvalidRequest,
            "format_id must be 1 to 32 characters long",
        ));
    }
    if format_id.starts_with('-') {
        return Err(AppError::new(
            ErrorCode::InvalidRequest,
            "format_id must not start with '-'",
        ));
    }
    if !format_id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
    {
        return Err(AppError::new(
            ErrorCode::InvalidRequest,
            "format_id contains disallowed characters (allowed: A-Za-z0-9_.-)",
        ));
    }
    Ok(format_id)
}

/// Validates requested output container against a strict allowlist.
pub fn validate_container(container: &str) -> Result<String, AppError> {
    let lower = container.trim().to_ascii_lowercase();
    match lower.as_str() {
        "mp4" | "mkv" | "webm" | "mov" | "m4a" | "mp3" | "opus" | "flac" | "wav" => Ok(lower),
        other => Err(AppError::new(
            ErrorCode::InvalidRequest,
            format!("Unsupported output container '{other}'"),
        )),
    }
}

/// Detects URLs that reference both a single video and a playlist (e.g., `?v=...&list=...`).
pub fn is_video_in_playlist_url(raw_url: &str) -> bool {
    let Ok(url) = Url::parse(raw_url) else {
        return false;
    };
    let mut has_v = false;
    let mut has_list = false;
    for (k, v) in url.query_pairs() {
        if k == "v" && !v.is_empty() {
            has_v = true;
        }
        if k == "list" && !v.is_empty() {
            has_list = true;
        }
    }
    has_v && has_list
}

/// Pure JSON parser for `yt-dlp -J` output.
pub fn parse_ytdlp_json(raw_url: &str, json_bytes: &[u8]) -> Result<ProbeResult, AppError> {
    let root: Value = serde_json::from_slice(json_bytes).map_err(|e| {
        AppError::new(
            ErrorCode::ExtractorFailed,
            format!("Failed to parse extractor JSON output: {e}"),
        )
    })?;

    let video_in_playlist = is_video_in_playlist_url(raw_url);
    let kind = root.get("_type").and_then(Value::as_str).unwrap_or("video");
    let is_playlist = kind == "playlist" || kind == "multi_video";

    let id = root
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_string();
    let title = root
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("Untitled")
        .to_string();
    let uploader = root
        .get("uploader")
        .or_else(|| root.get("channel"))
        .and_then(Value::as_str)
        .map(ToString::to_string);
    let duration_secs = root.get("duration").and_then(Value::as_f64);
    let thumbnail = root
        .get("thumbnail")
        .and_then(Value::as_str)
        .map(ToString::to_string);
    let extractor = root
        .get("extractor_key")
        .or_else(|| root.get("extractor"))
        .and_then(Value::as_str)
        .map(ToString::to_string);
    let is_live = root
        .get("is_live")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || root.get("live_status").and_then(Value::as_str) == Some("is_live");

    let mut formats = Vec::new();
    if let Some(arr) = root.get("formats").and_then(Value::as_array) {
        for f in arr {
            let Some(fid) = f.get("format_id").and_then(Value::as_str) else {
                continue;
            };
            if validate_format_id(fid).is_err() {
                continue;
            }
            let vcodec = f
                .get("vcodec")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let acodec = f
                .get("acodec")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let has_video = !matches!(vcodec.as_deref(), None | Some("none"));
            let has_audio = !matches!(acodec.as_deref(), None | Some("none"));
            let width = f.get("width").and_then(Value::as_u64).map(|v| v as u32);
            let height = f.get("height").and_then(Value::as_u64).map(|v| v as u32);
            let resolution = f
                .get("resolution")
                .and_then(Value::as_str)
                .map(ToString::to_string)
                .or_else(|| match (width, height) {
                    (Some(w), Some(h)) => Some(format!("{w}x{h}")),
                    _ => None,
                });
            let filesize = f
                .get("filesize")
                .and_then(Value::as_u64)
                .or_else(|| f.get("filesize_approx").and_then(Value::as_u64));

            formats.push(FormatInfo {
                format_id: fid.to_string(),
                ext: f
                    .get("ext")
                    .and_then(Value::as_str)
                    .unwrap_or("mp4")
                    .to_string(),
                resolution,
                width,
                height,
                fps: f.get("fps").and_then(Value::as_f64),
                vcodec,
                acodec,
                filesize,
                tbr_kbps: f.get("tbr").and_then(Value::as_f64),
                has_video,
                has_audio,
                protocol: f
                    .get("protocol")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
                format_note: f
                    .get("format_note")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
            });
        }
    }

    let mut subtitles = Vec::new();
    collect_subtitles(root.get("subtitles"), false, &mut subtitles);
    collect_subtitles(root.get("automatic_captions"), true, &mut subtitles);

    let mut playlist_entries = Vec::new();
    if is_playlist {
        if let Some(entries) = root.get("entries").and_then(Value::as_array) {
            for (idx, entry) in entries.iter().enumerate() {
                if entry.is_null() {
                    continue;
                }
                let entry_id = entry
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("item")
                    .to_string();
                let entry_title = entry
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("Untitled")
                    .to_string();
                let entry_url = entry
                    .get("webpage_url")
                    .or_else(|| entry.get("url"))
                    .and_then(Value::as_str)
                    .map(ToString::to_string);
                playlist_entries.push(PlaylistEntrySummary {
                    index: idx + 1,
                    id: entry_id,
                    title: entry_title,
                    duration_secs: entry.get("duration").and_then(Value::as_f64),
                    url: entry_url,
                });
            }
        }
    }

    Ok(ProbeResult {
        url: root
            .get("webpage_url")
            .and_then(Value::as_str)
            .unwrap_or(raw_url)
            .to_string(),
        id,
        title,
        uploader,
        duration_secs,
        thumbnail,
        extractor,
        is_live,
        is_playlist,
        video_in_playlist,
        formats,
        subtitles,
        playlist_entries,
    })
}

fn collect_subtitles(node: Option<&Value>, auto_generated: bool, out: &mut Vec<SubtitleInfo>) {
    let Some(map) = node.and_then(Value::as_object) else {
        return;
    };
    for (lang, entries) in map {
        let Some(arr) = entries.as_array() else {
            continue;
        };
        let Some(first) = arr.first() else {
            continue;
        };
        let ext = first
            .get("ext")
            .and_then(Value::as_str)
            .unwrap_or("vtt")
            .to_string();
        let name = first
            .get("name")
            .and_then(Value::as_str)
            .map(ToString::to_string);
        out.push(SubtitleInfo {
            lang: lang.clone(),
            name,
            ext,
            auto_generated,
        });
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedProgressLine {
    pub percent: Option<f64>,
    pub total_bytes: Option<u64>,
    pub speed_bps: Option<f64>,
    pub eta_secs: Option<u64>,
}

/// Parses a `yt-dlp --newline` progress line, e.g.:
/// `[download]  42.3% of   10.50MiB at    2.10MiB/s ETA 00:03`
pub fn parse_progress_line(line: &str) -> Option<ParsedProgressLine> {
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix("[download]")?.trim();
    if !rest.contains('%') {
        return None;
    }

    let pct_end = rest.find('%')?;
    let percent = rest[..pct_end].trim().parse::<f64>().ok();

    let after_pct = &rest[pct_end + 1..];
    let total_bytes = after_pct
        .split_whitespace()
        .skip_while(|&tok| tok != "of" && tok != "~")
        .find(|&tok| tok != "of" && tok != "~")
        .and_then(parse_human_size);

    let speed_bps = after_pct
        .split_once(" at ")
        .and_then(|(_, s)| s.split_whitespace().next())
        .and_then(|s| s.strip_suffix("/s"))
        .and_then(parse_human_size)
        .map(|v| v as f64);

    let eta_secs = after_pct
        .split_once(" ETA ")
        .and_then(|(_, s)| s.split_whitespace().next())
        .and_then(parse_eta);

    Some(ParsedProgressLine {
        percent,
        total_bytes,
        speed_bps,
        eta_secs,
    })
}

fn parse_human_size(s: &str) -> Option<u64> {
    let s = s.trim().trim_start_matches('~');
    let split = s
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(s.len());
    let num: f64 = s[..split].parse().ok()?;
    let unit = s[split..].trim();
    let mult = match unit {
        "B" | "" => 1.0,
        "KiB" => 1024.0,
        "MiB" => 1024.0 * 1024.0,
        "GiB" => 1024.0 * 1024.0 * 1024.0,
        "KB" | "kB" => 1_000.0,
        "MB" => 1_000_000.0,
        "GB" => 1_000_000_000.0,
        _ => return None,
    };
    Some((num * mult) as u64)
}

fn parse_eta(s: &str) -> Option<u64> {
    let parts: Vec<&str> = s.split(':').collect();
    match parts.as_slice() {
        [mm, ss] => {
            let m: u64 = mm.parse().ok()?;
            let sec: u64 = ss.parse().ok()?;
            Some(m * 60 + sec)
        }
        [hh, mm, ss] => {
            let h: u64 = hh.parse().ok()?;
            let m: u64 = mm.parse().ok()?;
            let sec: u64 = ss.parse().ok()?;
            Some(h * 3600 + m * 60 + sec)
        }
        _ => None,
    }
}

/// Classifies stderr/error messages into the exact 22 structured `ErrorCode` variants.
pub fn classify_ytdlp_error(stderr: &str) -> ErrorCode {
    let lower = stderr.to_ascii_lowercase();

    if lower.contains("cookies are disabled in cloud") {
        return ErrorCode::CookiesDisabledInCloud;
    }
    if lower.contains("ssrf")
        || lower.contains("blocked hostname")
        || lower.contains("blocked non-public")
    {
        return ErrorCode::SsrfBlocked;
    }
    if lower.contains("unauthorized") || lower.contains("invalid companion token") {
        return ErrorCode::Unauthorized;
    }
    if lower.contains("drm")
        || lower.contains("widevine")
        || lower.contains("fairplay")
        || lower.contains("encrypted stream")
    {
        return ErrorCode::DrmProtected;
    }
    if lower.contains("confirm you're not a bot")
        || lower.contains("confirm you’re not a bot")
        || lower.contains("not a bot")
        || lower.contains("captcha")
        || lower.contains("cloudflare")
    {
        return ErrorCode::BotCheckRequired;
    }
    if lower.contains("members-only")
        || lower.contains("members only")
        || lower.contains("join this channel")
        || lower.contains("subscribers only")
    {
        return ErrorCode::MembersOnly;
    }
    if lower.contains("age-restricted")
        || lower.contains("confirm your age")
        || lower.contains("inappropriate for some users")
    {
        return ErrorCode::AgeRestricted;
    }
    if lower.contains("not available in your country")
        || lower.contains("geo-restricted")
        || lower.contains("geo restricted")
        || lower.contains("uploader has not made this video available in your country")
    {
        return ErrorCode::GeoBlocked;
    }
    if lower.contains("private video")
        || lower.contains("sign in to")
        || lower.contains("login required")
        || lower.contains("requires authentication")
        || lower.contains("http error 401")
    {
        return ErrorCode::AuthRequired;
    }
    if lower.contains("requested format is not available") || lower.contains("format not found") {
        return ErrorCode::FormatNotFound;
    }
    if lower.contains("live event") || lower.contains("live stream") || lower.contains("is_live") {
        return ErrorCode::LiveStreamUnsupported;
    }
    if lower.contains("video unavailable")
        || lower.contains("has been removed")
        || lower.contains("no longer available")
        || lower.contains("does not exist")
        || lower.contains("http error 404")
    {
        return ErrorCode::VideoUnavailable;
    }
    if lower.contains("unsupported url") || lower.contains("no suitable extractor") {
        return ErrorCode::UnsupportedUrl;
    }
    if lower.contains("is not a valid url") || lower.contains("invalid url") {
        return ErrorCode::InvalidUrl;
    }
    if lower.contains("http error 429")
        || lower.contains("too many requests")
        || lower.contains("rate limit")
    {
        return ErrorCode::RateLimited;
    }
    if lower.contains("file is larger than max-filesize")
        || lower.contains("file too large")
        || lower.contains("max_file_bytes")
    {
        return ErrorCode::FileTooLarge;
    }
    if lower.contains("no space left on device")
        || lower.contains("insufficient storage")
        || lower.contains("disk full")
    {
        return ErrorCode::InsufficientStorage;
    }
    if lower.contains("timed out")
        || lower.contains("timeout")
        || lower.contains("read operation timed out")
    {
        return ErrorCode::UpstreamTimeout;
    }
    if lower.contains("ffmpeg")
        && (lower.contains("not found") || lower.contains("failed") || lower.contains("error"))
    {
        return ErrorCode::FfmpegFailed;
    }
    if lower.contains("no such file or directory") && lower.contains("yt-dlp")
        || lower.contains("engine unavailable")
    {
        return ErrorCode::EngineUnavailable;
    }
    if lower.contains("http error 5")
        || lower.contains("http error 403")
        || lower.contains("connection reset")
    {
        return ErrorCode::UpstreamHttpError;
    }

    ErrorCode::ExtractorFailed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::CLASSIFIED_ERROR_CODES;
    use std::collections::HashSet;

    #[test]
    fn format_id_validation() {
        assert!(validate_format_id("137").is_ok());
        assert!(validate_format_id("best_video-1.0").is_ok());
        assert!(validate_format_id("-f").is_err());
        assert!(validate_format_id("137;rm -rf /").is_err());
        assert!(validate_format_id("").is_err());
        assert!(validate_format_id(&"a".repeat(33)).is_err());
    }

    #[test]
    fn parses_ytdlp_json_and_playlist_disambiguation() {
        let sample = serde_json::json!({
            "id": "abc123",
            "title": "Demo Video",
            "uploader": "Channel",
            "duration": 120.5,
            "is_live": false,
            "formats": [
                {"format_id": "18", "ext": "mp4", "width": 640, "height": 360, "vcodec": "avc1", "acodec": "mp4a", "filesize": 12345},
                {"format_id": "bad id!", "ext": "mp4"}
            ],
            "subtitles": {
                "en": [{"ext": "vtt", "name": "English"}]
            }
        });
        let res = parse_ytdlp_json(
            "https://example.com/watch?v=abc123&list=PL999",
            sample.to_string().as_bytes(),
        )
        .unwrap();
        assert_eq!(res.id, "abc123");
        assert!(res.video_in_playlist);
        assert_eq!(res.formats.len(), 1);
        assert_eq!(res.formats[0].format_id, "18");
        assert_eq!(res.subtitles.len(), 1);
    }

    #[test]
    fn parses_progress_lines() {
        let p = parse_progress_line("[download]  42.3% of   10.50MiB at    2.10MiB/s ETA 00:03")
            .unwrap();
        assert_eq!(p.percent, Some(42.3));
        assert_eq!(p.total_bytes, Some((10.50 * 1024.0 * 1024.0) as u64));
        assert!(p.speed_bps.unwrap() > 2_000_000.0);
        assert_eq!(p.eta_secs, Some(3));
    }

    #[test]
    fn classifier_covers_all_22_codes() {
        let samples: &[(&str, ErrorCode)] = &[
            ("ERROR: 'foo' is not a valid URL", ErrorCode::InvalidUrl),
            (
                "ERROR: Unsupported URL: https://x.test",
                ErrorCode::UnsupportedUrl,
            ),
            ("SSRF policy blocked non-public IP", ErrorCode::SsrfBlocked),
            (
                "Unauthorized: invalid companion token",
                ErrorCode::Unauthorized,
            ),
            ("HTTP Error 429: Too Many Requests", ErrorCode::RateLimited),
            (
                "cookies are disabled in cloud mode",
                ErrorCode::CookiesDisabledInCloud,
            ),
            (
                "ERROR: Private video. Sign in to view",
                ErrorCode::AuthRequired,
            ),
            (
                "ERROR: This video is available to this channel's members-only",
                ErrorCode::MembersOnly,
            ),
            (
                "ERROR: Sign in to confirm your age (age-restricted)",
                ErrorCode::AgeRestricted,
            ),
            (
                "ERROR: This video is not available in your country",
                ErrorCode::GeoBlocked,
            ),
            (
                "ERROR: Sign in to confirm you're not a bot",
                ErrorCode::BotCheckRequired,
            ),
            (
                "ERROR: This video is DRM protected",
                ErrorCode::DrmProtected,
            ),
            ("ERROR: Video unavailable", ErrorCode::VideoUnavailable),
            (
                "ERROR: This live stream is not supported",
                ErrorCode::LiveStreamUnsupported,
            ),
            (
                "ERROR: Requested format is not available",
                ErrorCode::FormatNotFound,
            ),
            ("File is larger than max-filesize", ErrorCode::FileTooLarge),
            (
                "OSError: [Errno 28] No space left on device",
                ErrorCode::InsufficientStorage,
            ),
            (
                "ERROR: The read operation timed out",
                ErrorCode::UpstreamTimeout,
            ),
            (
                "ERROR: HTTP Error 502: Bad Gateway",
                ErrorCode::UpstreamHttpError,
            ),
            ("ERROR: ffmpeg exited with error", ErrorCode::FfmpegFailed),
            ("engine unavailable", ErrorCode::EngineUnavailable),
            (
                "ERROR: totally unknown extractor crash",
                ErrorCode::ExtractorFailed,
            ),
        ];

        let mut seen = HashSet::new();
        for &(msg, expected) in samples {
            let actual = classify_ytdlp_error(msg);
            assert_eq!(actual, expected, "mismatch for: {msg}");
            seen.insert(actual);
        }
        assert_eq!(seen.len(), CLASSIFIED_ERROR_CODES.len());
        for code in CLASSIFIED_ERROR_CODES {
            assert!(seen.contains(&code), "missing classifier test for {code:?}");
        }
    }
}
