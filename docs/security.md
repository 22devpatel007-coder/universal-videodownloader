# Security Model & Policy

`universal-videodownloader` is built with defense-in-depth defaults so it can run safely as a local desktop companion or as a hardened cloud demo.

## 1. SSRF Protection

All user-supplied URLs and redirect hops are validated before any network request is made ([ssrf.rs](file:///home/antigravity/universal-videodownloader/backend/src/ssrf.rs)):
- Only `http://` and `https://` schemes are allowed (`file://`, `ftp://`, `gopher://`, `javascript:`, `data:` are rejected with `INVALID_URL`).
- Resolved IPv4 and IPv6 addresses are checked to block loopback (`127.0.0.0/8`, `::1`), RFC 1918 private ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local / cloud metadata (`169.254.0.0/16`, `fe80::/10`), CGNAT (`100.64.0.0/10`), multicast, and unspecified (`0.0.0.0`, `::`) addresses with `SSRF_BLOCKED`.
- `MODE=cloud` **refuses to start** if `ALLOW_LOCAL_URLS=true`.
- Redirects are bounded (`MAX_REDIRECTS = 5`) and re-validated.
- `ALLOWED_HOSTS` restricts accepted HTTP `Host` headers to mitigate DNS rebinding attacks against a local companion.

## 2. Command-Injection Hardening & Zero `aria2c`

- **No shell execution:** Subprocesses (`yt-dlp`, `ffmpeg`, `deno`) are invoked directly with explicit argv arrays — never through `sh -c` or `bash -c`. `scripts/check-invariants.sh` enforces this in CI.
- **No `aria2c` (CVE-2026-50574):** `aria2c` is excluded from Docker, install scripts, and backend code due to CVE-2026-50574 (CVSS 9.6, arbitrary file write / ACE in `yt-dlp < 2026.06.09` via fragmented manifests). Parallel downloading is implemented natively in Rust.
- **Secret-safe logs:** `docker/entrypoint.sh` and backend tracing never log `COMPANION_TOKEN`, download tickets, or cookie contents.

## 3. Authentication: Pairing Token & Short-Lived Tickets

- **Pairing token (`COMPANION_TOKEN`):** Must be at least 24 characters with no whitespace/control characters. When unset in `MODE=local`, the backend generates and persists a random token in `${STATE_DIR}/pairing.token` with restrictive permissions (`0600`).
- **Brute-force protection:** Repeated failed pairing attempts trigger `PAIRING_LOCKED` (HTTP 429).
- **Short-lived download tickets:** Browser-triggered native downloads (`<a href>` / `chrome.downloads`) cannot attach custom `Authorization` headers, so authenticated API calls mint short-lived, single/bounded-use download tickets instead of putting the long-lived `COMPANION_TOKEN` in URLs or browser history.
- **Strict CORS:** `MODE=cloud` rejects arbitrary origins; `ALLOWED_ORIGINS` and `ALLOWED_EXTENSION_IDS` allowlist exact browser/extension origins.

## 4. Local-Only Cookies Policy

- Netscape `cookies.txt` support exists **solely for `MODE=local`** on the user's own machine.
- In `MODE=cloud`, `config.rs` **hard-forces `allow_cookies = false`** regardless of environment variables, and cookie endpoints return `COOKIES_DISABLED_IN_CLOUD` (HTTP 403).
- Cookie files (`cookies*.txt`) are gitignored and never stored in logs or sent to third-party servers.

## 5. Non-DRM / Non-CAPTCHA Refusal Policy

`universal-videodownloader` explicitly refuses to bypass access controls:
- **DRM-protected streams** (Widevine, FairPlay, PlayReady, etc.) are rejected with `DRM_PROTECTED` (HTTP 403).
- **CAPTCHA / anti-bot gates** are surfaced honestly as `BOT_CHECK_REQUIRED` (HTTP 429) — no solvers or bypasses are integrated.
- **Private, member-only, or paywalled media** without authorized user access is rejected with `AUTH_REQUIRED` / `MEMBERS_ONLY`.

## 6. Container Hardening

The default `uvd-cloud` service in [docker-compose.yml](file:///home/antigravity/universal-videodownloader/docker/docker-compose.yml) runs with:
- Unprivileged user `uvd` (`10001:10001`) with `/usr/sbin/nologin`
- Read-only root filesystem (`read_only: true`)
- All Linux capabilities dropped (`cap_drop: [ALL]`)
- `no-new-privileges:true`
- `noexec,nosuid,nodev` tmpfs for `/tmp`
