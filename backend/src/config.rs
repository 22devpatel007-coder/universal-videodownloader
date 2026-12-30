use std::env;
use std::net::IpAddr;
use std::path::PathBuf;

pub const DEFAULT_PORT: u16 = 8787;
pub const DEFAULT_MAX_FILE_BYTES: u64 = 10 * 1024 * 1024 * 1024; // 10 GiB
pub const CLOUD_DEFAULT_MAX_FILE_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB
pub const DEFAULT_RATE_LIMIT_PER_MIN: u32 = 120;
pub const DEFAULT_MAX_CONCURRENT_JOBS: usize = 4;
pub const MIN_COMPANION_TOKEN_LEN: usize = 24;
pub const MAX_REDIRECTS: usize = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppMode {
    Local,
    Cloud,
}

impl AppMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            AppMode::Local => "local",
            AppMode::Cloud => "cloud",
        }
    }

    pub fn is_cloud(&self) -> bool {
        matches!(self, AppMode::Cloud)
    }
}

#[derive(Debug, Clone)]
pub struct Config {
    pub mode: AppMode,
    pub bind_host: String,
    pub port: u16,
    pub require_pairing: bool,
    pub allow_cookies: bool,
    pub allow_local_urls: bool,
    pub max_file_bytes: u64,
    pub allowed_origins: Vec<String>,
    pub allowed_extension_ids: Vec<String>,
    pub allowed_hosts: Vec<String>,
    pub companion_token: Option<String>,
    pub download_dir: PathBuf,
    pub state_dir: PathBuf,
    pub static_dir: Option<PathBuf>,
    pub ytdlp_bin: String,
    pub ffmpeg_bin: String,
    pub deno_bin: String,
    pub rate_limit_per_min: u32,
    pub max_concurrent_jobs: usize,
    pub probe_timeout_secs: u64,
    pub job_timeout_secs: u64,
}

#[derive(Debug)]
pub struct ConfigError(pub String);

impl std::fmt::Display for ConfigError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ConfigError {}

impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        let lookup = |k: &str| env::var(k).ok();
        Self::from_lookup(lookup)
    }

    pub fn from_lookup<F>(get: F) -> Result<Self, ConfigError>
    where
        F: Fn(&str) -> Option<String>,
    {
        let raw_mode = get("MODE")
            .unwrap_or_else(|| "local".to_string())
            .trim()
            .to_ascii_lowercase();

        let mode = match raw_mode.as_str() {
            "local" | "" => AppMode::Local,
            "cloud" => AppMode::Cloud,
            other => {
                return Err(ConfigError(format!(
                    "Invalid MODE '{other}': expected 'local' or 'cloud'"
                )))
            }
        };

        let explicit_allow_local_urls = parse_opt_bool(&get, "ALLOW_LOCAL_URLS")?;
        if mode.is_cloud() && explicit_allow_local_urls == Some(true) {
            return Err(ConfigError(
                "Refusing to start: MODE=cloud forbids ALLOW_LOCAL_URLS=true (SSRF invariant)"
                    .to_string(),
            ));
        }

        let port = match get("PORT") {
            Some(v) if !v.trim().is_empty() => v
                .trim()
                .parse::<u16>()
                .map_err(|_| ConfigError(format!("Invalid PORT value: '{v}'")))?,
            _ => DEFAULT_PORT,
        };

        let bind_host = get("HOST")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| match mode {
                AppMode::Local => "127.0.0.1".to_string(),
                AppMode::Cloud => "0.0.0.0".to_string(),
            });

        // Validate bind_host parses as IP or non-empty hostname
        if bind_host.parse::<IpAddr>().is_err()
            && bind_host
                .chars()
                .any(|c| c.is_control() || c.is_whitespace())
        {
            return Err(ConfigError(format!("Invalid HOST value: '{bind_host}'")));
        }

        let require_pairing = parse_opt_bool(&get, "REQUIRE_PAIRING")?.unwrap_or(match mode {
            AppMode::Local => true,
            AppMode::Cloud => false,
        });

        // Hard-forced false in cloud mode regardless of env var.
        let allow_cookies = if mode.is_cloud() {
            false
        } else {
            parse_opt_bool(&get, "ALLOW_COOKIES")?.unwrap_or(true)
        };

        // Hard-forced false in cloud mode (and startup refused above if explicitly true).
        let allow_local_urls = if mode.is_cloud() {
            false
        } else {
            explicit_allow_local_urls.unwrap_or(false)
        };

        let max_file_bytes = match get("MAX_FILE_BYTES") {
            Some(v) if !v.trim().is_empty() => {
                let parsed = v
                    .trim()
                    .parse::<u64>()
                    .map_err(|_| ConfigError(format!("Invalid MAX_FILE_BYTES: '{v}'")))?;
                if parsed == 0 {
                    return Err(ConfigError("MAX_FILE_BYTES must be > 0".to_string()));
                }
                parsed
            }
            _ => match mode {
                AppMode::Local => DEFAULT_MAX_FILE_BYTES,
                AppMode::Cloud => CLOUD_DEFAULT_MAX_FILE_BYTES,
            },
        };

        let allowed_origins = parse_csv(&get, "ALLOWED_ORIGINS");
        let allowed_extension_ids = parse_csv(&get, "ALLOWED_EXTENSION_IDS");
        let allowed_hosts = parse_csv(&get, "ALLOWED_HOSTS");

        let companion_token = get("COMPANION_TOKEN")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        if let Some(ref tok) = companion_token {
            if tok.len() < MIN_COMPANION_TOKEN_LEN {
                return Err(ConfigError(format!(
                    "COMPANION_TOKEN must be at least {MIN_COMPANION_TOKEN_LEN} characters long"
                )));
            }
            if tok.chars().any(|c| c.is_control() || c.is_whitespace()) {
                return Err(ConfigError(
                    "COMPANION_TOKEN must not contain whitespace or control characters".to_string(),
                ));
            }
        }

        let state_dir = get("STATE_DIR")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(default_state_dir);

        let download_dir = get("DOWNLOAD_DIR")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| default_download_dir(&state_dir));

        let static_dir = get("STATIC_DIR")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);

        let ytdlp_bin = get("YTDLP_BIN")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "yt-dlp".to_string());

        let ffmpeg_bin = get("FFMPEG_BIN")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "ffmpeg".to_string());

        let deno_bin = get("DENO_BIN")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "deno".to_string());

        let rate_limit_per_min = match get("RATE_LIMIT_PER_MIN") {
            Some(v) if !v.trim().is_empty() => v
                .trim()
                .parse::<u32>()
                .map_err(|_| ConfigError(format!("Invalid RATE_LIMIT_PER_MIN: '{v}'")))?
                .max(1),
            _ => DEFAULT_RATE_LIMIT_PER_MIN,
        };

        let max_concurrent_jobs = match get("MAX_CONCURRENT_JOBS") {
            Some(v) if !v.trim().is_empty() => v
                .trim()
                .parse::<usize>()
                .map_err(|_| ConfigError(format!("Invalid MAX_CONCURRENT_JOBS: '{v}'")))?
                .clamp(1, 32),
            _ => DEFAULT_MAX_CONCURRENT_JOBS,
        };

        let probe_timeout_secs = match get("PROBE_TIMEOUT_SECS") {
            Some(v) if !v.trim().is_empty() => v
                .trim()
                .parse::<u64>()
                .map_err(|_| ConfigError(format!("Invalid PROBE_TIMEOUT_SECS: '{v}'")))?
                .clamp(5, 300),
            _ => 45,
        };

        let job_timeout_secs = match get("JOB_TIMEOUT_SECS") {
            Some(v) if !v.trim().is_empty() => v
                .trim()
                .parse::<u64>()
                .map_err(|_| ConfigError(format!("Invalid JOB_TIMEOUT_SECS: '{v}'")))?
                .clamp(30, 86400),
            _ => 3600,
        };

        Ok(Self {
            mode,
            bind_host,
            port,
            require_pairing,
            allow_cookies,
            allow_local_urls,
            max_file_bytes,
            allowed_origins,
            allowed_extension_ids,
            allowed_hosts,
            companion_token,
            download_dir,
            state_dir,
            static_dir,
            ytdlp_bin,
            ffmpeg_bin,
            deno_bin,
            rate_limit_per_min,
            max_concurrent_jobs,
            probe_timeout_secs,
            job_timeout_secs,
        })
    }

    pub fn bind_addr(&self) -> String {
        if self.bind_host.contains(':') && !self.bind_host.starts_with('[') {
            format!("[{}]:{}", self.bind_host, self.port)
        } else {
            format!("{}:{}", self.bind_host, self.port)
        }
    }

    /// Returns true if the supplied Origin header is explicitly permitted.
    pub fn is_origin_allowed(&self, origin: &str) -> bool {
        let origin_trimmed = origin.trim().trim_end_matches('/');
        if origin_trimmed.is_empty() {
            return false;
        }

        // Configured explicit origins
        if self
            .allowed_origins
            .iter()
            .any(|o| o.trim_end_matches('/').eq_ignore_ascii_case(origin_trimmed))
        {
            return true;
        }

        // Configured Chrome/Firefox extension origins
        if let Some(ext_id) = origin_trimmed.strip_prefix("chrome-extension://") {
            if self
                .allowed_extension_ids
                .iter()
                .any(|id| id.eq_ignore_ascii_case(ext_id))
            {
                return true;
            }
        }
        if let Some(ext_id) = origin_trimmed.strip_prefix("moz-extension://") {
            if self
                .allowed_extension_ids
                .iter()
                .any(|id| id.eq_ignore_ascii_case(ext_id))
            {
                return true;
            }
        }

        // In local mode, allow loopback origins by default so local UI/dev works out of the box.
        if !self.mode.is_cloud() {
            if let Ok(parsed) = url::Url::parse(origin_trimmed) {
                if matches!(parsed.scheme(), "http" | "https") {
                    if let Some(host) = parsed.host_str() {
                        if matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]") {
                            return true;
                        }
                    }
                }
            }
        }

        false
    }

    /// Returns true if the Host header is allowed (DNS rebinding protection).
    pub fn is_host_allowed(&self, host_header: &str) -> bool {
        if self.allowed_hosts.is_empty() {
            return true;
        }
        let host_only = strip_port(host_header.trim()).to_ascii_lowercase();
        self.allowed_hosts
            .iter()
            .any(|h| strip_port(h.trim()).eq_ignore_ascii_case(&host_only))
    }
}

fn strip_port(host: &str) -> &str {
    if let Some(rest) = host.strip_prefix('[') {
        if let Some(end) = rest.find(']') {
            return &rest[..end];
        }
        return host;
    }
    if let Some((h, port)) = host.rsplit_once(':') {
        if port.chars().all(|c| c.is_ascii_digit()) {
            return h;
        }
    }
    host
}

fn parse_opt_bool<F>(get: &F, key: &str) -> Result<Option<bool>, ConfigError>
where
    F: Fn(&str) -> Option<String>,
{
    match get(key) {
        None => Ok(None),
        Some(v) => match v.trim().to_ascii_lowercase().as_str() {
            "" => Ok(None),
            "1" | "true" | "yes" | "on" => Ok(Some(true)),
            "0" | "false" | "no" | "off" => Ok(Some(false)),
            other => Err(ConfigError(format!(
                "Invalid boolean value '{other}' for {key}"
            ))),
        },
    }
}

fn parse_csv<F>(get: &F, key: &str) -> Vec<String>
where
    F: Fn(&str) -> Option<String>,
{
    get(key)
        .unwrap_or_default()
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn default_state_dir() -> PathBuf {
    if let Ok(xdg) = env::var("XDG_STATE_HOME") {
        if !xdg.trim().is_empty() {
            return PathBuf::from(xdg).join("uvd");
        }
    }
    if let Ok(home) = env::var("HOME") {
        if !home.trim().is_empty() {
            return PathBuf::from(home).join(".local/state/uvd");
        }
    }
    PathBuf::from("./.uvd-state")
}

fn default_download_dir(state_dir: &std::path::Path) -> PathBuf {
    if let Ok(home) = env::var("HOME") {
        if !home.trim().is_empty() {
            return PathBuf::from(home).join("Downloads/uvd");
        }
    }
    state_dir.join("downloads")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn lookup_from(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect();
        move |k: &str| map.get(k).cloned()
    }

    #[test]
    fn cloud_refuses_allow_local_urls() {
        let err = Config::from_lookup(lookup_from(&[
            ("MODE", "cloud"),
            ("ALLOW_LOCAL_URLS", "true"),
        ]))
        .unwrap_err();
        assert!(err.to_string().contains("ALLOW_LOCAL_URLS"));
    }

    #[test]
    fn cloud_forces_cookies_false() {
        let cfg = Config::from_lookup(lookup_from(&[
            ("MODE", "cloud"),
            ("ALLOW_COOKIES", "true"),
            ("PORT", "9090"),
        ]))
        .unwrap();
        assert_eq!(cfg.mode, AppMode::Cloud);
        assert_eq!(cfg.bind_host, "0.0.0.0");
        assert_eq!(cfg.port, 9090);
        assert!(!cfg.allow_cookies);
        assert!(!cfg.allow_local_urls);
    }

    #[test]
    fn local_defaults() {
        let cfg = Config::from_lookup(lookup_from(&[])).unwrap();
        assert_eq!(cfg.mode, AppMode::Local);
        assert_eq!(cfg.bind_host, "127.0.0.1");
        assert_eq!(cfg.port, 8787);
        assert!(cfg.require_pairing);
        assert!(cfg.allow_cookies);
        assert_eq!(cfg.max_file_bytes, DEFAULT_MAX_FILE_BYTES);
    }

    #[test]
    fn rejects_short_companion_token() {
        let err =
            Config::from_lookup(lookup_from(&[("COMPANION_TOKEN", "too-short")])).unwrap_err();
        assert!(err.to_string().contains("24"));
    }
}
