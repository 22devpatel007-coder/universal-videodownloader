# Verified Technical Research Summary (December 2026)

This document summarizes the key engineering, security, browser, and hosting decisions behind `universal-videodownloader` as verified in December 2026.

## 1. Backend Runtime: Rust (`axum` + `tokio`) vs Go / Node.js

| Criterion | Rust (`axum` + `tokio` + `reqwest`) | Go (`net/http`) | Node.js / TypeScript |
| --- | --- | --- | --- |
| Memory footprint (idle / streaming) | Very low (~10–25 MB RSS); predictable on 512 MB demo containers | Low (~20–40 MB RSS) | Higher (~60–150 MB RSS + GC spikes) |
| Zero-copy / bounded-buffer 1–10 GB streaming | Native `tokio::io` + `bytes` + backpressure | Good `io.Copy` | Stream backpressure easy to misconfigure |
| Memory & concurrency safety | Compile-time ownership guarantees for parallel Range workers | GC + race detector | Single-threaded event loop |
| TLS without OpenSSL dev bloat | `reqwest` with `rustls-tls` | Native `crypto/tls` | Bundled OpenSSL |
| Binary deployment | Single stripped binary (~5–15 MB) | Single static binary | Requires runtime + `node_modules` |

**Decision:** Rust (`uvd-backend`, Edition 2021, MSRV 1.82) using `axum 0.8`, `tokio`, `reqwest` (`rustls-tls`, `stream`, `json`), and `tower-http 0.6`.

## 2. Extraction Toolchain: `yt-dlp[default,curl-cffi]` + Deno

- **EJS challenge solving:** `yt-dlp-ejs` requires a supported external JavaScript runtime. Standalone `curl` binary installs of `yt-dlp` skip Python EJS scripts unless installed with `pip install "yt-dlp[default,curl-cffi]"`.
- **Deno requirement:** `yt-dlp-ejs` requires **Deno `>= 2.3.0`** (enabled by default in `yt-dlp`). We install pinned Deno (`ARG DENO_VERSION=2.3.1`, easily bumped via build arg) in Docker and verify `>= 2.3.0` in `scripts/install-companion.sh`.
- **Runtime roadmap note (verified Oct 2026):** Deno 2.9 shipped in June 2026; on October 9, 2026, Deno announced deprecation in 2027 following acquisition by Cloudflare (with security/runtime fixes pledged for a year). `yt-dlp-ejs` also supports `node >= 22` and `quickjs-ng`, so the `DENO_BIN` abstraction keeps switching runtimes straightforward in 2027.
- **TLS/JA3 fingerprinting:** `curl-cffi` (installed via the `curl-cffi` extra) provides browser-compatible TLS impersonation for non-DRM public sites that reject standard Python TLS handshakes.

## 3. Security Decision: Permanent Removal of `aria2c` (CVE-2026-50574)

- **Advisory:** **CVE-2026-50574** (published June 23, 2026; CVSS 9.6 Critical).
- **Root cause:** In `yt-dlp` prior to `2026.06.09`, passing insufficiently sanitized input from fragmented manifests (HLS/DASH) to `aria2c` as an external downloader enabled arbitrary file writes — leading to immediate arbitrary code execution on Windows and ACE on next `yt-dlp` invocation on non-Windows.
- **Policy:** Even though `yt-dlp >= 2026.06.09` patches the issue, `universal-videodownloader` enforces a **zero-`aria2c` invariant**: no `aria2c` package in Docker, no installer references, and no external downloader invocation anywhere in backend code. `scripts/check-invariants.sh` and CI enforce this automatically. Parallel downloading is implemented directly in Rust using strict HTTP `Range` requests.

## 4. Large Files (1 GB / 5 GB / 10 GB): HTTP Range & MP4 `faststart` / fMP4

- **No in-memory buffering:** Files of 1–10 GB must never be buffered in RAM or passed through Service Worker caches/Blob URLs.
- **Parallel HTTP Range engine:** Splits validated `Accept-Ranges: bytes` targets into bounded chunks written directly via positional/offset writes to a `.part` staging file with a `.meta.json` checkpoint sidecar, enabling safe pause/resume across restarts.
- **Server-side `Accept-Ranges` & `Content-Range`:** Downloads served to browsers support `GET`/`HEAD`, `Range: bytes=...`, `206 Partial Content`, `416 Range Not Satisfiable`, and `ETag`/`If-Range` safety.
- **Container seekability:**
  - Merged/remuxed MP4 uses `-movflags +faststart` when staged to disk so the `moov` atom sits at the start of the file (instant seeking).
  - Live/streaming MP4 pipes (when disk staging is skipped) must use fragmented MP4 (`-movflags frag_keyframe+empty_moov+default_base_moof`) because non-seekable pipes cannot relocate the `moov` atom backward.

## 5. Browser Save Matrix (Large Files)

| Strategy | Max Practical Size | Resume Support | Browser Support | Notes |
| --- | --- | --- | --- | --- |
| Native anchor / `Content-Disposition: attachment` | Unlimited (disk-limited) | Yes (browser + server `Range`) | All browsers | **Default & most reliable** for 1–10 GB files |
| File System Access API (`showSaveFilePicker`) | Large (streamed to disk) | Partial | Chromium desktop only | Optional progressive enhancement |
| `Blob` / `URL.createObjectURL` | ~500 MB–2 GB (RAM-bound) | No | All | **Avoided** for large media (causes tab OOM) |
| Service Worker caching | Quota-limited | No | All | Never cache media downloads in SW |

## 6. PWA Install / Uninstall APIs

- **Installability:** Web App Manifest (`manifest.webmanifest`) + Service Worker (app-shell caching only, bypassing `/api/*` and media downloads) + HTTPS (or `localhost`).
- **Install UX:** Listen for `beforeinstallprompt` on Chromium to offer an in-app install button; show manual "Add to Home Screen" instructions on Safari/iOS.
- **Uninstall:** Browsers do **not** expose a programmatic JS API to uninstall a PWA — UI guidance directs users to OS/browser app settings (e.g., Chrome `chrome://apps` / app menu → Uninstall).

## 7. Chrome Extension MV3 & Chrome Web Store (CWS) Policy

- **Manifest V3:** Uses a service worker background script, minimal permissions (`activeTab`, `storage`, `downloads` as needed), explicit host permissions or optional grants, and strict CSP.
- **CWS YouTube restriction:** Chrome Web Store Program Policies prohibit extensions from downloading videos from YouTube. Keep the repository honest and ship a **CWS-safe build mode** (excluding YouTube handling) for store submission, while documenting unpacked Developer Mode installation for personal/local companion use.

## 8. Free Hosting Matrix (Checked December 2026)

| Platform | Compute / RAM | Egress / Disk | Fit for `universal-videodownloader` |
| --- | --- | --- | --- |
| **Cloudflare Pages** | Static edge CDN | Unlimited static requests / bandwidth | **Recommended** for the React/Vite PWA frontend |
| **Local Companion (user PC / Docker)** | Full host CPU/RAM | Zero hosting egress cost; full local disk | **Recommended** for 1–10 GB downloads, FFmpeg, and cookies |
| **Render Free Web Service** | 512 MB RAM, 0.1 CPU (sleeps after 15 min idle, ~60s wake) | 5 GB/mo Hobby allowance ($0.15/GB over); no persistent disk | **Demo / metadata-only** (`render.yaml` caps files at 100 MiB) |
| **Railway** | Metered ($20/vCPU-mo, $10/GB RAM-mo) | Trial: $5 / 30 days, then $1/mo free credit; $0.05/GB egress | Good for small API demos; watch egress on large files |
| **Oracle Cloud Always Free** | Up to 4 ARM OCPUs / 24 GB RAM (capacity varies by region) | Generous egress + block volume | Viable self-hosted VPS (treat as personal companion with auth!) |

## 9. Chrome Local Network Access (LNA)

- **Timeline:** Chrome **142** (Oct 28, 2025) enabled Local Network Access permission prompts when a public HTTPS origin (e.g., `https://your-app.pages.dev`) fetches `http://127.0.0.1:8787` or LAN IPs. Chrome **145** (early 2026) split LNA into more granular permissions (`local-network` vs `loopback-network`).
- **Impact:** Users pairing a Cloudflare Pages PWA with their local companion will see a browser permission prompt asking to allow connecting to their local device/loopback.
- **UX Guidance:** Explain clearly why the prompt appears (connecting only to `127.0.0.1:8787` on their own machine), avoid firing background polls before the user initiates pairing, and offer a troubleshooting hint to re-enable Local Network Access in Chrome site settings if previously denied.
