use crate::error::{AppError, ErrorCode};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_FILENAME_BYTES: usize = 220;

const ALLOWED_EXTENSIONS: &[&str] = &[
    "mp4", "mkv", "webm", "mov", "m4v", "avi", "flv", "ts", "m4a", "mp3", "aac", "opus", "ogg",
    "flac", "wav", "srt", "vtt", "ass", "jpg", "jpeg", "png", "webp", "gif", "json", "txt", "bin",
];

const WINDOWS_RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM0", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
    "COM8", "COM9", "LPT0", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Returns current UTC timestamp formatted as RFC 3339 (`YYYY-MM-DDTHH:MM:SSZ`).
pub fn rfc3339_now() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    rfc3339_from_unix_secs(secs)
}

/// Pure Howard Hinnant `civil_from_days` RFC 3339 UTC timestamp formatter.
pub fn rfc3339_from_unix_secs(unix_secs: i64) -> String {
    let days = unix_secs.div_euclid(86_400);
    let secs_of_day = unix_secs.rem_euclid(86_400);

    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant civil_from_days algorithm
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = y + if m <= 2 { 1 } else { 0 };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

pub fn hex_encode(bytes: &[u8]) -> String {
    const LUT: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(LUT[(b >> 4) as usize] as char);
        out.push(LUT[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn is_windows_reserved(stem: &str) -> bool {
    let base = stem.split('.').next().unwrap_or(stem).trim();
    WINDOWS_RESERVED
        .iter()
        .any(|r| r.eq_ignore_ascii_case(base))
}

fn is_bidi_or_zw(c: char) -> bool {
    matches!(
        c,
        '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{2069}'
            | '\u{FEFF}'
    )
}

fn sanitize_segment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut last_was_space = false;
    for c in raw.chars() {
        if c.is_control() || is_bidi_or_zw(c) {
            continue;
        }
        if matches!(c, '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*') {
            if !last_was_space {
                out.push('_');
                last_was_space = true;
            }
            continue;
        }
        if c.is_whitespace() {
            if !last_was_space {
                out.push(' ');
                last_was_space = true;
            }
        } else {
            out.push(c);
            last_was_space = false;
        }
    }
    out.trim_matches(|c: char| c == ' ' || c == '.' || c == '_')
        .to_string()
}

/// Cross-platform filename sanitizer:
/// - Strips control chars, bidi/zero-width chars, path separators, shell/FS reserved chars.
/// - Forbids Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM0-9`, `LPT0-9`).
/// - Validates extension against allowlist (defaults to `mp4` if omitted or disallowed).
/// - Caps total UTF-8 byte length at 220 bytes while preserving the extension.
pub fn sanitize_filename(raw: &str, fallback_stem: &str, ext_hint: Option<&str>) -> String {
    let leaf = raw.rsplit(['/', '\\']).next().unwrap_or(raw);

    let (raw_stem, raw_ext) = match leaf.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && !e.is_empty() && e.len() <= 10 => (s, Some(e)),
        _ => (leaf, None),
    };

    let chosen_ext = ext_hint
        .or(raw_ext)
        .map(|e| e.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|e| ALLOWED_EXTENSIONS.contains(&e.as_str()))
        .unwrap_or_else(|| "mp4".to_string());

    let mut stem = sanitize_segment(raw_stem);
    if stem.is_empty() || stem == "." || stem == ".." {
        stem = sanitize_segment(fallback_stem);
    }
    if stem.is_empty() {
        stem = "download".to_string();
    }
    if is_windows_reserved(&stem) {
        stem = format!("_{stem}");
    }

    let suffix = format!(".{chosen_ext}");
    let max_stem_bytes = MAX_FILENAME_BYTES.saturating_sub(suffix.len());
    if stem.len() > max_stem_bytes {
        let mut end = max_stem_bytes;
        while end > 0 && !stem.is_char_boundary(end) {
            end -= 1;
        }
        stem.truncate(end);
        stem = stem
            .trim_matches(|c: char| c == ' ' || c == '.' || c == '_')
            .to_string();
        if stem.is_empty() {
            stem = "download".to_string();
        }
    }

    format!("{stem}{suffix}")
}

/// Generates an RFC 5987-compliant `Content-Disposition: attachment` header value.
pub fn content_disposition_attachment(filename: &str) -> String {
    let ascii_fallback: String = filename
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let ascii_fallback = if ascii_fallback.trim().is_empty() {
        "download.mp4".to_string()
    } else {
        ascii_fallback
    };

    let mut encoded = String::with_capacity(filename.len() * 2);
    for b in filename.as_bytes() {
        let unreserved = b.is_ascii_alphanumeric()
            || matches!(
                *b,
                b'!' | b'#' | b'$' | b'&' | b'+' | b'-' | b'.' | b'^' | b'_' | b'`' | b'|' | b'~'
            );
        if unreserved {
            encoded.push(*b as char);
        } else {
            encoded.push('%');
            const LUT: &[u8; 16] = b"0123456789ABCDEF";
            encoded.push(LUT[(b >> 4) as usize] as char);
            encoded.push(LUT[(b & 0x0f) as usize] as char);
        }
    }

    format!("attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded}")
}

/// Ensures `candidate` resolves strictly inside `base` with no traversal and no symlinks.
pub fn resolve_under_dir(base: &Path, candidate: &Path) -> Result<PathBuf, AppError> {
    let canonical_base = std::fs::canonicalize(base).map_err(|e| {
        AppError::new(
            ErrorCode::InternalError,
            format!("Base directory unavailable: {e}"),
        )
    })?;

    // Reject parent dir traversal explicitly on relative paths.
    let relative = if candidate.is_absolute() {
        candidate
            .strip_prefix(&canonical_base)
            .or_else(|_| candidate.strip_prefix(base))
            .map_err(|_| {
                AppError::new(
                    ErrorCode::InvalidRequest,
                    "Resolved path escapes allowed directory",
                )
            })?
    } else {
        candidate
    };

    let mut current = canonical_base.clone();
    for comp in relative.components() {
        match comp {
            Component::CurDir => continue,
            Component::Normal(seg) => {
                current.push(seg);
                let meta = std::fs::symlink_metadata(&current).map_err(|_| {
                    AppError::new(ErrorCode::JobNotFound, "Requested file does not exist")
                })?;
                if meta.file_type().is_symlink() {
                    return Err(AppError::new(
                        ErrorCode::InvalidRequest,
                        "Refusing to follow symlink inside download directory",
                    ));
                }
            }
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(AppError::new(
                    ErrorCode::InvalidRequest,
                    "Path traversal is not permitted",
                ));
            }
        }
    }

    let canonical_target = std::fs::canonicalize(&current)
        .map_err(|_| AppError::new(ErrorCode::JobNotFound, "Requested file does not exist"))?;

    if !canonical_target.starts_with(&canonical_base) {
        return Err(AppError::new(
            ErrorCode::InvalidRequest,
            "Resolved path escapes allowed directory",
        ));
    }

    Ok(canonical_target)
}

/// Checks available disk space in `dir` via Unix `statvfs`. Returns available bytes.
pub fn check_free_disk_space(dir: &Path, required_bytes: u64) -> Result<u64, AppError> {
    let avail = free_disk_bytes(dir)?;
    if avail < required_bytes {
        return Err(AppError::new(
            ErrorCode::InsufficientStorage,
            format!(
                "Insufficient disk space: need {required_bytes} bytes, only {avail} bytes available"
            ),
        ));
    }
    Ok(avail)
}

#[cfg(unix)]
pub fn free_disk_bytes(dir: &Path) -> Result<u64, AppError> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let c_path = CString::new(dir.as_os_str().as_bytes()).map_err(|_| {
        AppError::new(
            ErrorCode::InvalidRequest,
            "Directory path contains NUL byte",
        )
    })?;

    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) };
    if rc != 0 {
        return Err(AppError::new(
            ErrorCode::InternalError,
            format!(
                "statvfs failed for {}: {}",
                dir.display(),
                std::io::Error::last_os_error()
            ),
        ));
    }

    #[allow(clippy::unnecessary_cast)]
    let frsize = stat.f_frsize as u64;
    #[allow(clippy::unnecessary_cast)]
    let bavail = stat.f_bavail as u64;
    Ok(frsize.saturating_mul(bavail))
}

#[cfg(not(unix))]
pub fn free_disk_bytes(_dir: &Path) -> Result<u64, AppError> {
    Ok(u64::MAX)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvalidRange;

impl std::fmt::Display for InvalidRange {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("invalid or unsatisfiable byte range")
    }
}

impl std::error::Error for InvalidRange {}

/// Parses a single RFC 9110 `Range: bytes=...` header into an inclusive `(start, end)` pair.
/// - Returns `Ok(None)` if not a `bytes=` range or unsupported multi-range.
/// - Returns `Err(InvalidRange)` if unsatisfiable (416).
pub fn parse_http_range(header: &str, total_len: u64) -> Result<Option<(u64, u64)>, InvalidRange> {
    let trimmed = header.trim();
    let Some(spec) = trimmed.strip_prefix("bytes=") else {
        return Ok(None);
    };
    if spec.contains(',') {
        // Multi-range not supported; ignore Range header and serve 200 per RFC 9110.
        return Ok(None);
    }
    if total_len == 0 {
        return Err(InvalidRange);
    }

    let Some((start_s, end_s)) = spec.split_once('-') else {
        return Err(InvalidRange);
    };
    let start_s = start_s.trim();
    let end_s = end_s.trim();

    if start_s.is_empty() {
        // Suffix range: bytes=-N
        let suffix: u64 = end_s.parse().map_err(|_| InvalidRange)?;
        if suffix == 0 {
            return Err(InvalidRange);
        }
        let len = suffix.min(total_len);
        Ok(Some((total_len - len, total_len - 1)))
    } else if end_s.is_empty() {
        // Open-ended range: bytes=N-
        let start: u64 = start_s.parse().map_err(|_| InvalidRange)?;
        if start >= total_len {
            return Err(InvalidRange);
        }
        Ok(Some((start, total_len - 1)))
    } else {
        let start: u64 = start_s.parse().map_err(|_| InvalidRange)?;
        let end: u64 = end_s.parse().map_err(|_| InvalidRange)?;
        if start > end || start >= total_len {
            return Err(InvalidRange);
        }
        Ok(Some((start, end.min(total_len - 1))))
    }
}

/// Ensures a directory exists with restrictive permissions (`0700` on Unix).
pub fn ensure_private_dir(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

/// Atomically writes bytes to `path` using a temp file in the same directory + `sync_all` + rename.
pub fn atomic_write(path: &Path, data: &[u8], mode_0600: bool) -> std::io::Result<()> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let tmp_name = format!(
        ".{}.tmp.{}",
        path.file_name().and_then(|s| s.to_str()).unwrap_or("file"),
        uuid::Uuid::new_v4().simple()
    );
    let tmp_path = parent.join(tmp_name);

    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    if mode_0600 {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(&tmp_path)?;
    file.write_all(data)?;
    file.sync_all()?;
    drop(file);

    if let Err(e) = std::fs::rename(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(e);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc3339_known_dates() {
        assert_eq!(rfc3339_from_unix_secs(0), "1970-01-01T00:00:00Z");
        assert_eq!(
            rfc3339_from_unix_secs(1_700_000_000),
            "2023-11-14T22:13:20Z"
        );
        assert_eq!(
            rfc3339_from_unix_secs(1_798_675_200),
            "2026-12-31T00:00:00Z"
        );
    }

    #[test]
    fn filename_sanitization() {
        assert_eq!(sanitize_filename("CON.mp4", "video", None), "_CON.mp4");
        assert_eq!(
            sanitize_filename("../../evil:name?.mkv", "video", None),
            "evil_name.mkv"
        );
        assert_eq!(sanitize_filename("clip.exe", "video", None), "clip.mp4");
        let long = format!("{}.mp4", "a".repeat(300));
        let sanitized = sanitize_filename(&long, "video", None);
        assert!(sanitized.len() <= MAX_FILENAME_BYTES);
        assert!(sanitized.ends_with(".mp4"));
    }

    #[test]
    fn range_parsing() {
        assert_eq!(parse_http_range("bytes=0-9", 100), Ok(Some((0, 9))));
        assert_eq!(parse_http_range("bytes=90-", 100), Ok(Some((90, 99))));
        assert_eq!(parse_http_range("bytes=-10", 100), Ok(Some((90, 99))));
        assert_eq!(parse_http_range("bytes=100-110", 100), Err(InvalidRange));
        assert_eq!(parse_http_range("bytes=50-20", 100), Err(InvalidRange));
        assert_eq!(parse_http_range("bytes=0-1, 4-5", 100), Ok(None));
    }
}
