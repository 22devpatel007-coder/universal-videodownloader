use crate::config::MAX_REDIRECTS;
use crate::error::{AppError, ErrorCode};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::header::{HeaderMap, LOCATION};
use reqwest::redirect::Policy;
use reqwest::{Client, Method, Response};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;
use url::Url;

pub const MAX_URL_LEN: usize = 4096;

/// Validates a URL syntactically against SSRF invariants before any network call.
/// Returns the parsed `Url` if valid.
pub fn validate_url(raw: &str, allow_local_urls: bool) -> Result<Url, AppError> {
    if raw.is_empty() || raw.len() > MAX_URL_LEN {
        return Err(AppError::new(
            ErrorCode::InvalidUrl,
            format!("URL length must be between 1 and {MAX_URL_LEN} bytes"),
        ));
    }

    if raw.chars().any(|c| c.is_control()) {
        return Err(AppError::new(
            ErrorCode::InvalidUrl,
            "URL must not contain control characters",
        ));
    }

    let trimmed = raw.trim();
    let parsed = Url::parse(trimmed)
        .map_err(|e| AppError::new(ErrorCode::InvalidUrl, format!("Malformed URL: {e}")))?;

    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::new(
            ErrorCode::InvalidUrl,
            format!(
                "Unsupported URL scheme '{}': only http and https are allowed",
                parsed.scheme()
            ),
        ));
    }

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::new(
            ErrorCode::SsrfBlocked,
            "URLs with embedded userinfo credentials are not permitted",
        ));
    }

    let host_str = parsed
        .host_str()
        .ok_or_else(|| AppError::new(ErrorCode::InvalidUrl, "URL is missing a host"))?;

    check_host_not_metadata(host_str)?;
    if !allow_local_urls {
        check_host_not_blocked(host_str)?;
    }

    Ok(parsed)
}

fn normalize_host(host_str: &str) -> String {
    host_str
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

/// Checks whether a normalized hostname/IP literal is a cloud metadata endpoint.
/// These are blocked unconditionally, even when `ALLOW_LOCAL_URLS=true`.
pub fn is_metadata_hostname(host_lower_no_trailing_dot: &str) -> bool {
    matches!(
        host_lower_no_trailing_dot,
        "metadata"
            | "metadata.google.internal"
            | "metadata.goog"
            | "169.254.169.254"
            | "100.100.100.200"
            | "fd00:ec2::254"
    )
}

/// Returns true if `ip` is a cloud metadata endpoint address (including IPv4-mapped IPv6).
pub fn is_metadata_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4 == Ipv4Addr::new(169, 254, 169, 254) || v4 == Ipv4Addr::new(100, 100, 100, 200)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return v4 == Ipv4Addr::new(169, 254, 169, 254)
                    || v4 == Ipv4Addr::new(100, 100, 100, 200);
            }
            v6 == "fd00:ec2::254".parse::<Ipv6Addr>().expect("valid ipv6")
        }
    }
}

/// Rejects cloud metadata endpoints regardless of `ALLOW_LOCAL_URLS`.
pub fn check_host_not_metadata(host_str: &str) -> Result<(), AppError> {
    let normalized = normalize_host(host_str);
    if normalized.is_empty() {
        return Err(AppError::new(ErrorCode::InvalidUrl, "Empty host"));
    }

    if is_metadata_hostname(&normalized) {
        return Err(AppError::new(
            ErrorCode::SsrfBlocked,
            format!("Cloud metadata host '{normalized}' is blocked by SSRF policy"),
        ));
    }

    if let Ok(ip) = normalized.parse::<IpAddr>() {
        if is_metadata_ip(ip) {
            return Err(AppError::new(
                ErrorCode::SsrfBlocked,
                format!("Cloud metadata IP address {ip} is blocked by SSRF policy"),
            ));
        }
    }

    Ok(())
}

/// Checks a hostname or IP literal against SSRF blocklists.
pub fn check_host_not_blocked(host_str: &str) -> Result<(), AppError> {
    let normalized = normalize_host(host_str);

    if normalized.is_empty() {
        return Err(AppError::new(ErrorCode::InvalidUrl, "Empty host"));
    }

    if is_blocked_hostname(&normalized) {
        return Err(AppError::new(
            ErrorCode::SsrfBlocked,
            format!("Host '{normalized}' is blocked by SSRF policy"),
        ));
    }

    if let Ok(ip) = normalized.parse::<IpAddr>() {
        if !is_ip_public(ip) {
            return Err(AppError::new(
                ErrorCode::SsrfBlocked,
                format!("IP address {ip} is blocked by SSRF policy"),
            ));
        }
    }

    Ok(())
}

pub fn is_blocked_hostname(host_lower_no_trailing_dot: &str) -> bool {
    let h = host_lower_no_trailing_dot;
    h == "localhost"
        || h.ends_with(".localhost")
        || h.ends_with(".local")
        || h.ends_with(".internal")
        || h.ends_with(".home.arpa")
        || is_metadata_hostname(h)
}

/// Returns true only if `ip` is globally routable / public.
pub fn is_ip_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_ipv4_public(v4),
        IpAddr::V6(v6) => is_ipv6_public(v6),
    }
}

pub fn is_ipv4_public(ip: Ipv4Addr) -> bool {
    let [a, b, c, d] = ip.octets();
    // 0.0.0.0/8 (this network)
    if a == 0 {
        return false;
    }
    // 10.0.0.0/8 (RFC1918)
    if a == 10 {
        return false;
    }
    // 100.64.0.0/10 (CGNAT / RFC6598)
    if a == 100 && (64..=127).contains(&b) {
        return false;
    }
    // 127.0.0.0/8 (loopback)
    if a == 127 {
        return false;
    }
    // 169.254.0.0/16 (link-local & cloud metadata)
    if a == 169 && b == 254 {
        return false;
    }
    // 172.16.0.0/12 (RFC1918)
    if a == 172 && (16..=31).contains(&b) {
        return false;
    }
    // 192.0.0.0/24 (IETF protocol assignments)
    if a == 192 && b == 0 && c == 0 {
        return false;
    }
    // 192.0.2.0/24 (TEST-NET-1)
    if a == 192 && b == 0 && c == 2 {
        return false;
    }
    // 192.168.0.0/16 (RFC1918)
    if a == 192 && b == 168 {
        return false;
    }
    // 198.18.0.0/15 (benchmarking)
    if a == 198 && (b == 18 || b == 19) {
        return false;
    }
    // 198.51.100.0/24 (TEST-NET-2)
    if a == 198 && b == 51 && c == 100 {
        return false;
    }
    // 203.0.113.0/24 (TEST-NET-3)
    if a == 203 && b == 0 && c == 113 {
        return false;
    }
    // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved + broadcast 255.255.255.255)
    if a >= 224 {
        return false;
    }
    let _ = d;
    true
}

pub fn is_ipv6_public(ip: Ipv6Addr) -> bool {
    let segs = ip.segments();

    // Unspecified (::) and loopback (::1)
    if ip.is_unspecified() || ip.is_loopback() {
        return false;
    }

    // Unmap IPv4-mapped IPv6 (::ffff:0:0/96)
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_ipv4_public(v4);
    }

    // Deprecated IPv4-compatible IPv6 (::/96) - block entirely (and check embedded v4)
    if segs[0] == 0 && segs[1] == 0 && segs[2] == 0 && segs[3] == 0 && segs[4] == 0 && segs[5] == 0
    {
        return false;
    }

    // NAT64 well-known prefix (64:ff9b::/96) and local-use (64:ff9b:1::/48)
    if segs[0] == 0x0064 && segs[1] == 0xff9b {
        return false;
    }

    // Discard-only prefix (100::/64)
    if segs[0] == 0x0100 && segs[1] == 0 && segs[2] == 0 && segs[3] == 0 {
        return false;
    }

    // Teredo (2001::/32)
    if segs[0] == 0x2001 && segs[1] == 0x0000 {
        return false;
    }

    // Documentation (2001:db8::/32)
    if segs[0] == 0x2001 && segs[1] == 0x0db8 {
        return false;
    }

    // 6to4 (2002::/16)
    if segs[0] == 0x2002 {
        return false;
    }

    // Unique local address (fc00::/7)
    if (segs[0] & 0xfe00) == 0xfc00 {
        return false;
    }

    // Link-local (fe80::/10)
    if (segs[0] & 0xffc0) == 0xfe80 {
        return false;
    }

    // Multicast (ff00::/8)
    if (segs[0] & 0xff00) == 0xff00 {
        return false;
    }

    true
}

/// Custom DNS resolver that prevents DNS rebinding by validating every resolved IP
/// against the SSRF policy before `reqwest` establishes a TCP socket.
#[derive(Debug, Clone)]
pub struct SafeResolver {
    pub allow_local_urls: bool,
}

impl SafeResolver {
    pub fn new(allow_local_urls: bool) -> Self {
        Self { allow_local_urls }
    }
}

impl Resolve for SafeResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        let allow_local = self.allow_local_urls;
        Box::pin(async move {
            let normalized = normalize_host(&host);
            if is_metadata_hostname(&normalized) {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    format!("blocked hostname: {normalized}"),
                ))
                    as Box<dyn std::error::Error + Send + Sync>);
            }
            if !allow_local && is_blocked_hostname(&normalized) {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    format!("blocked hostname: {normalized}"),
                ))
                    as Box<dyn std::error::Error + Send + Sync>);
            }

            let addrs: Vec<SocketAddr> =
                tokio::net::lookup_host((host.as_str(), 0)).await?.collect();

            if addrs.is_empty() {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::AddrNotAvailable,
                    format!("DNS resolution returned no addresses for {host}"),
                ))
                    as Box<dyn std::error::Error + Send + Sync>);
            }

            for addr in &addrs {
                if is_metadata_ip(addr.ip()) {
                    return Err(Box::new(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        format!("blocked non-public IP {} resolved for {host}", addr.ip()),
                    ))
                        as Box<dyn std::error::Error + Send + Sync>);
                }
                if !allow_local && !is_ip_public(addr.ip()) {
                    return Err(Box::new(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        format!("blocked non-public IP {} resolved for {host}", addr.ip()),
                    ))
                        as Box<dyn std::error::Error + Send + Sync>);
                }
            }

            let iter: Addrs = Box::new(addrs.into_iter());
            Ok(iter)
        })
    }
}

/// Builds a `reqwest::Client` hardened against SSRF and implicit redirects.
/// Uses `connect_timeout` (15s) and per-read `read_timeout` (no total-request timeout)
/// so multi-GB streams do not abort mid-transfer.
pub fn build_safe_client(allow_local_urls: bool, read_timeout: Option<Duration>) -> Client {
    let mut builder = Client::builder()
        .dns_resolver(Arc::new(SafeResolver::new(allow_local_urls)))
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .user_agent("uvd-backend/0.1");

    if let Some(t) = read_timeout {
        builder = builder.read_timeout(t);
    }

    builder.build().expect("failed to construct reqwest client")
}

/// Performs an HTTP request while manually following up to `MAX_REDIRECTS` (5) hops,
/// re-validating every hop target against SSRF policy.
pub async fn fetch_with_safe_redirects(
    client: &Client,
    method: Method,
    initial_url: &str,
    headers: HeaderMap,
    allow_local_urls: bool,
) -> Result<(Url, Response), AppError> {
    let mut current_url = validate_url(initial_url, allow_local_urls)?;
    let mut current_method = method;

    for hop in 0..=MAX_REDIRECTS {
        let mut req = client.request(current_method.clone(), current_url.clone());
        req = req.headers(headers.clone());

        let resp = req.send().await.map_err(map_reqwest_err)?;
        let status = resp.status();

        if status.is_redirection() {
            if hop == MAX_REDIRECTS {
                return Err(AppError::new(
                    ErrorCode::UpstreamHttpError,
                    format!("Exceeded maximum of {MAX_REDIRECTS} redirects"),
                ));
            }
            let loc = resp
                .headers()
                .get(LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| {
                    AppError::new(
                        ErrorCode::UpstreamHttpError,
                        "Redirect response missing valid Location header",
                    )
                })?;

            let next_url = current_url.join(loc).map_err(|e| {
                AppError::new(ErrorCode::InvalidUrl, format!("Invalid redirect URL: {e}"))
            })?;
            current_url = validate_url(next_url.as_str(), allow_local_urls)?;

            // RFC 9110: 303 converts to GET (unless already HEAD/GET)
            if status == reqwest::StatusCode::SEE_OTHER && current_method != Method::HEAD {
                current_method = Method::GET;
            }
            continue;
        }

        return Ok((current_url, resp));
    }

    Err(AppError::new(
        ErrorCode::UpstreamHttpError,
        format!("Exceeded maximum of {MAX_REDIRECTS} redirects"),
    ))
}

pub fn map_reqwest_err(err: reqwest::Error) -> AppError {
    let msg = err.to_string();
    if msg.contains("blocked hostname") || msg.contains("blocked non-public IP") {
        return AppError::new(ErrorCode::SsrfBlocked, msg);
    }
    if err.is_timeout() {
        return AppError::new(
            ErrorCode::UpstreamTimeout,
            format!("Upstream timeout: {msg}"),
        );
    }
    AppError::new(
        ErrorCode::UpstreamHttpError,
        format!("Upstream request failed: {msg}"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_private_and_metadata_ips() {
        assert!(!is_ip_public("127.0.0.1".parse().unwrap()));
        assert!(!is_ip_public("10.0.0.1".parse().unwrap()));
        assert!(!is_ip_public("172.16.5.4".parse().unwrap()));
        assert!(!is_ip_public("192.168.1.1".parse().unwrap()));
        assert!(!is_ip_public("169.254.169.254".parse().unwrap()));
        assert!(!is_ip_public("100.64.0.1".parse().unwrap()));
        assert!(!is_ip_public("0.0.0.0".parse().unwrap()));
        assert!(!is_ip_public("224.0.0.1".parse().unwrap()));
        assert!(!is_ip_public("255.255.255.255".parse().unwrap()));

        assert!(!is_ip_public("::1".parse().unwrap()));
        assert!(!is_ip_public("::".parse().unwrap()));
        assert!(!is_ip_public("fc00::1".parse().unwrap()));
        assert!(!is_ip_public("fe80::1".parse().unwrap()));
        assert!(!is_ip_public("ff02::1".parse().unwrap()));
        assert!(!is_ip_public("64:ff9b::1".parse().unwrap()));
        assert!(!is_ip_public("2001:0000::1".parse().unwrap()));
        assert!(!is_ip_public("2002:c0a8:0101::".parse().unwrap()));
        assert!(!is_ip_public("::ffff:127.0.0.1".parse().unwrap()));
        assert!(!is_ip_public("::ffff:169.254.169.254".parse().unwrap()));
        assert!(!is_ip_public("::127.0.0.1".parse().unwrap()));

        assert!(is_ip_public("1.1.1.1".parse().unwrap()));
        assert!(is_ip_public("93.184.216.34".parse().unwrap()));
        assert!(is_ip_public(
            "2606:2800:220:1:248:1893:25c8:1946".parse().unwrap()
        ));
        assert!(is_ip_public("::ffff:93.184.216.34".parse().unwrap()));
    }

    #[test]
    fn blocks_url_tricks() {
        assert!(validate_url("file:///etc/passwd", false).is_err());
        assert!(validate_url("http://user:pass@example.com/a.mp4", false).is_err());
        assert!(
            validate_url("http://metadata.google.internal/computeMetadata/v1/", false).is_err()
        );
        assert!(validate_url("http://localhost:8080/secret", false).is_err());
        assert!(validate_url("http://foo.internal/x", false).is_err());
        assert!(validate_url("https://example.com/video\r\n.mp4", false).is_err());
        assert!(validate_url("https://example.com/video.mp4", false).is_ok());
        assert!(validate_url("http://127.0.0.1:9999/test.mp4", true).is_ok());
        assert!(validate_url("http://localhost:9999/test.mp4", true).is_ok());
        assert!(validate_url("http://[::1]:9999/test.mp4", true).is_ok());

        // Cloud metadata endpoints MUST be blocked even when ALLOW_LOCAL_URLS=true
        assert!(validate_url("http://169.254.169.254/latest/meta-data/", true).is_err());
        assert!(validate_url("http://100.100.100.200/latest/meta-data/", true).is_err());
        assert!(validate_url("http://[fd00:ec2::254]/latest/meta-data/", true).is_err());
        assert!(validate_url("http://[fd00:0ec2::0254]/latest/meta-data/", true).is_err());
        assert!(validate_url("http://metadata.google.internal/computeMetadata/v1/", true).is_err());
        assert!(validate_url("http://metadata.goog/computeMetadata/v1/", true).is_err());
        assert!(validate_url("http://[::ffff:169.254.169.254]/latest/meta-data/", true).is_err());
    }
}
