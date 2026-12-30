# Architecture

## Monorepo Layout

```text
universal-videodownloader/
├── backend/              # Rust (axum 0.8 + tokio + reqwest/rustls) backend (`uvd-backend`)
│   ├── Cargo.toml
│   └── src/              # Config, SSRF validator, rate limiter, error codes, Range engine, API
├── web/                  # React 19 + TypeScript + Vite 6 PWA frontend
│   ├── public/           # manifest.webmanifest, sw.js, icons, _headers, _redirects
│   └── src/              # API client, PWA install state machine, Chrome LNA helper, UI
├── extension/            # Chrome Extension (Manifest V3) companion launcher
│   ├── manifest.json
│   └── icons/
├── docker/               # Multi-stage Dockerfile, docker-compose.yml, entrypoint.sh
├── scripts/              # Companion setup, yt-dlp updater, dev runner, invariant & smoke checks
├── docs/                 # Research, architecture, security, deployment docs
├── .github/workflows/    # CI + Docker weekly baseline workflows
├── .env.example
├── railway.json
└── render.yaml
```

## Dual-Mode Design (`local` vs `cloud`)

A single compiled `uvd-backend` binary serves both deployment modes, selected via `MODE`:

| Behavior | `MODE=local` (Companion) | `MODE=cloud` (Public / Demo) |
| --- | --- | --- |
| Default bind host | `127.0.0.1` | `0.0.0.0` |
| `REQUIRE_PAIRING` default | `true` | `false` |
| `ALLOW_COOKIES` | `true` default (opt-out) | **Hard-forced `false`** in config |
| `ALLOW_LOCAL_URLS` | `false` default | **Startup error** if explicitly `true` |
| `MAX_FILE_BYTES` default | 10 GiB (`10737418240`) | 2 GiB (`2147483648`; overridden lower on Render demo) |
| Loopback CORS origins | Allowed automatically | Denied unless explicitly in `ALLOWED_ORIGINS` |
| Primary use | 1–10 GB downloads, FFmpeg remux, local cookies | Lightweight demos, probing, small-file streaming |

## HTTP Range Parallel Download State Machine

For large files (1 GB / 5 GB / 10 GB) where the upstream advertises `Accept-Ranges: bytes`, the Rust engine avoids both `aria2c` (CVE-2026-50574) and RAM buffering:

```mermaid
stateDiagram-v2
  [*] --> Queued
  Queued --> Probing: worker slot acquired
  Probing --> DirectSingle: no Range support / unknown length
  Probing --> ChunkedRange: Accept-Ranges bytes + Content-Length
  DirectSingle --> Verifying: EOF
  ChunkedRange --> Paused: pause request / shutdown
  Paused --> ChunkedRange: resume using .meta.json checkpoints
  ChunkedRange --> MergingOrFinalizing: all chunks complete
  MergingOrFinalizing --> Ready: optional FFmpeg faststart remux
  Verifying --> Ready: size/validator check OK
  Queued --> Cancelled: cancel
  ChunkedRange --> Cancelled: cancel
  Probing --> Failed: SSRF / error code
  ChunkedRange --> Failed: unrecoverable error / max retries
  Ready --> [*]
  Cancelled --> [*]
  Failed --> [*]
```

Key invariants:
- Writes target a staging `.part` file with a `.meta.json` checkpoint tracking completed byte ranges, `ETag` / `Last-Modified`, and total length.
- Resumes send `If-Range` / validate `ETag` so upstream content changes restart safely rather than corrupting the output file.
- Browser file retrieval serves `GET`/`HEAD` with `Accept-Ranges: bytes`, `206 Partial Content`, and `416 Range Not Satisfiable`.

## FFmpeg Post-Processing & Fallback Matrix

| Input Streams | Requested Output | FFmpeg Strategy |
| --- | --- | --- |
| Compatible video + audio (e.g., H.264/AAC) | MP4 (disk-staged) | Stream copy (`-c copy -movflags +faststart`) — fast, lossless, instant seek |
| Incompatible video/audio codecs for MP4 (e.g., VP9/Opus) | MP4 | First try container remux (`mkv`) or explicit transcode (`libx264`/`aac` with `-movflags +faststart`) |
| Live/non-seekable pipe output | MP4 | Fragmented MP4 (`-movflags frag_keyframe+empty_moov+default_base_moof`) |
| Audio extraction | M4A / MP3 / OPUS | Stream copy when codec matches, otherwise transcode cleanly |
| `ffmpeg` binary missing | Any merge | Degrade gracefully to progressive single-stream formats when available; return `ENGINE_UNAVAILABLE` if merge is mandatory |

## Structured Error Codes

All error responses return `{ "error": { "code", "message", "retryable", "hint?", "retry_after_secs?" } }` (defined in [error.rs](file:///home/antigravity/universal-videodownloader/backend/src/error.rs)).

### Canonical 22 Classified Media / Engine Codes

| Code | HTTP | Retryable | Meaning |
| --- | --- | --- | --- |
| `INVALID_URL` | 400 | No | Malformed URL or disallowed scheme |
| `UNSUPPORTED_URL` | 400 | No | Site/URL not supported by media engine |
| `SSRF_BLOCKED` | 403 | No | Target resolves to loopback/private/link-local/metadata IP |
| `UNAUTHORIZED` | 401 | No | Missing or invalid companion token |
| `RATE_LIMITED` | 429 | Yes | Per-IP rate limit exceeded (`Retry-After` set) |
| `COOKIES_DISABLED_IN_CLOUD` | 403 | No | Cookie usage attempted in `MODE=cloud` |
| `AUTH_REQUIRED` | 401 | No | Upstream requires sign-in |
| `MEMBERS_ONLY` | 403 | No | Content restricted to members/subscribers |
| `AGE_RESTRICTED` | 403 | No | Upstream age gate triggered |
| `GEO_BLOCKED` | 451 | No | Content unavailable in server region |
| `BOT_CHECK_REQUIRED` | 429 | No | Upstream anti-bot / CAPTCHA challenge (never bypassed) |
| `DRM_PROTECTED` | 403 | No | DRM stream (explicitly refused) |
| `VIDEO_UNAVAILABLE` | 404 | No | Removed, private, or nonexistent media |
| `LIVE_STREAM_UNSUPPORTED` | 422 | No | Active live stream rejected for finite download |
| `FORMAT_NOT_FOUND` | 404 | No | Requested `format_id` unavailable |
| `FILE_TOO_LARGE` | 413 | No | Exceeds `MAX_FILE_BYTES` |
| `INSUFFICIENT_STORAGE` | 507 | No | Insufficient free disk in `DOWNLOAD_DIR` |
| `UPSTREAM_TIMEOUT` | 504 | Yes | Upstream server timed out |
| `UPSTREAM_HTTP_ERROR` | 502 | Yes | Upstream returned unexpected HTTP error |
| `FFMPEG_FAILED` | 500 | No | FFmpeg remux/transcode exited non-zero |
| `ENGINE_UNAVAILABLE` | 503 | Yes | `yt-dlp` or `ffmpeg` missing/unavailable |
| `EXTRACTOR_FAILED` | 500 | No | Generic extraction failure |

### Additional API / Transport Codes

`INVALID_REQUEST` (400), `JOB_NOT_FOUND` (404), `JOB_CANCELLED` (409), `CONFLICT` (409), `INVALID_TICKET` (401), `PAIRING_LOCKED` (429, retryable), `RANGE_NOT_SATISFIABLE` (416), `INTERNAL_ERROR` (500).
