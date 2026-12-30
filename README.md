# Universal Video Downloader

A secure, self-hostable media downloader combining a **Rust (`axum` + `tokio`) backend**, a **React/TypeScript PWA**, and a **Chrome MV3 Extension** — engineered to handle large **1 GB / 5 GB / 10 GB** HTTP Range downloads reliably without memory bloat, `aria2c`, or cloud egress bills.

## Architecture

```text
  ┌─────────────────────────────────┐      ┌──────────────────────────────────┐
  │  Web App / PWA (Cloudflare)     │      │  Chrome Extension (MV3)          │
  │  React 19 + Vite + SW shell     │      │  Unpacked / CWS-safe build       │
  └───────────────┬─────────────────┘      └────────────────┬─────────────────┘
                  │  HTTPS/Loopback + Pairing Token         │
                  │  (Short-lived tickets for downloads)    │
                  ▼                                         ▼
  ┌───────────────────────────────────────────────────────────────────────────┐
  │  uvd-backend (Rust: axum 0.8 + tokio + reqwest/rustls)                    │
  │  • Dual mode: MODE=local (companion) | MODE=cloud (hardened demo)         │
  │  • SSRF validator, DNS rebinding guard, rate limiter, 22+ error codes     │
  │  • Native parallel HTTP Range engine (.part + .meta.json pause/resume)    │
  │  • Direct-exec toolchain (no sh -c, ZERO aria2c):                         │
  │      yt-dlp[default,curl-cffi]  •  deno >= 2.3.0  •  ffmpeg (faststart)   │
  └───────────────────────────────────────────────────────────────────────────┘
```

See [docs/architecture.md](docs/architecture.md) for the Range state machine, FFmpeg fallback matrix, and full error-code reference.

## Key Features

- **1–10 GB reliable downloads:** Native Rust parallel HTTP Range engine with `.part` staging, `.meta.json` checkpoints, pause/resume, and `206 Partial Content` streaming (zero RAM buffering, no Blob URLs for large files).
- **Modern extraction toolchain:** Isolated `yt-dlp[default,curl-cffi]` venv + pinned **Deno `>= 2.3.0`** for `yt-dlp-ejs` + `ffmpeg` with MP4 `-movflags +faststart` (and fMP4 for non-seekable pipes).
- **Security-first by design:** Zero `aria2c` (CVE-2026-50574), no `sh -c` subprocesses, strict SSRF filtering, pairing token + short-lived download tickets, and local-only cookies.
- **Zero-cost recommended setup:** Host the static PWA free on **Cloudflare Pages** and run `uvd-backend` locally on your machine.
- **Installable PWA + MV3 Extension:** App-shell Service Worker (never caches media), Chrome LNA onboarding guidance, and unpacked extension workflow.

## Quick Start

### 1. One-Command Local Companion Setup

Install the isolated `yt-dlp[default,curl-cffi]` venv and check `ffmpeg`, `deno >= 2.3.0`, and `cargo`:

```bash
bash scripts/install-companion.sh
```

Copy `.env.example` to `.env` if you want to customize settings, then run the backend + Vite frontend together:

```bash
bash scripts/dev.sh
```

- Backend: `http://127.0.0.1:8787` (`MODE=local`, pairing enabled)
- Frontend: `http://localhost:5173`
- Auto-generated pairing token: stored in `${STATE_DIR}/pairing.token` (mode `0600`)

Keep `yt-dlp` updated anytime:

```bash
bash scripts/update-ytdlp.sh
```

### 2. Docker Setup

**Local companion (loopback-only, persistent volumes for 1–10 GB files):**

```bash
docker compose -f docker/docker-compose.yml --profile local up --build uvd-local
```

**Hardened cloud/demo mode (default service: read-only rootfs, `cap_drop: ALL`, `no-new-privileges`):**

```bash
docker compose -f docker/docker-compose.yml up --build
```

### 3. Frontend / PWA & Cloudflare Pages Deploy

```bash
cd web
npm ci
npm run build
```

Deploy `web/` directly to **Cloudflare Pages** (build command `npm ci && npm run build`, output directory `dist`). When pairing a public `https://*.pages.dev` PWA with your local companion (`http://127.0.0.1:8787`), Chrome 142+ will display a **Local Network Access (LNA)** permission prompt — click **Allow**.

Full instructions (including Render demo, Railway, and Oracle Cloud notes): [docs/deployment.md](docs/deployment.md).

### 4. Chrome Extension (MV3)

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select `extension/`.
3. Add the extension ID to `ALLOWED_EXTENSION_IDS` in your backend `.env` and restart.

> **Chrome Web Store policy note:** CWS policies prohibit extensions that download videos from YouTube. Use Developer Mode for personal companion use, and produce a **CWS-safe build** (excluding YouTube functionality/copy) before submitting to the Chrome Web Store.

## Dual Hosting Truth (Local vs Cloud)

| Setup | Cost | 1–10 GB Files | Cookies | Caveats |
| --- | --- | --- | --- | --- |
| **Cloudflare Pages + Local Companion** | Free | Yes (local disk) | Optional (local only) | Requires your PC/server running |
| **Docker on Home Server / VPS** | VPS cost / Free | Yes (volume disk) | Only if personal & auth'd | Protect with TLS + strong `COMPANION_TOKEN` |
| **Render Free (`render.yaml`)** | Free | **No** (100 MiB cap) | **No** (hard-disabled) | 512 MB RAM, 5 GB/mo egress, sleeps after 15 min |
| **Railway (`railway.json`)** | Metered ($1/mo credit after trial) | Expensive ($0.05/GB egress) | **No** (hard-disabled) | Set a hard spending limit |

## Policies & Non-Goals

- **No DRM bypass:** Widevine / FairPlay / PlayReady streams are refused (`DRM_PROTECTED`).
- **No CAPTCHA / bot-check bypass:** Upstream anti-bot challenges are reported honestly (`BOT_CHECK_REQUIRED`).
- **Local-only cookies:** `ALLOW_COOKIES` is hard-forced `false` in `MODE=cloud`. Never upload `cookies.txt` to a shared/public server.
- **No `aria2c`:** Permanently excluded due to CVE-2026-50574.

## Troubleshooting

- **Chrome blocks connection to `127.0.0.1:8787`:** Click the site info icon in Chrome's address bar and allow **Local network access** (Chrome 142/145 LNA prompt).
- **`ENGINE_UNAVAILABLE` or extraction fails on YouTube:** Run `bash scripts/update-ytdlp.sh` and confirm `deno --version` is `>= 2.3.0`.
- **`COOKIES_DISABLED_IN_CLOUD`:** Expected in `MODE=cloud`. Switch to a local companion for authenticated non-DRM streams.
- **`PAIRING_LOCKED`:** Too many failed token attempts; wait for the cooldown shown in `Retry-After`.
- **`FILE_TOO_LARGE`:** Raise `MAX_FILE_BYTES` in local mode (not recommended on free cloud tiers).

## Testing & Verification Commands

```bash
# Invariant checks (zero aria2c, no sh -c, valid JSON manifests, no tracked secrets)
bash scripts/check-invariants.sh

# Rust backend
cd backend && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test

# Web / PWA
cd web && npm ci && npx tsc --noEmit && npm run build && npm test

# Chrome Extension
node --test extension/tests/*.test.js

# Live backend smoke test
BASE_URL=http://127.0.0.1:8787 bash scripts/smoke-test.sh
```

## Documentation

- [docs/research.md](docs/research.md) — Verified Dec 2026 technical research summary
- [docs/architecture.md](docs/architecture.md) — Dual-mode architecture, Range state machine, FFmpeg matrix, error codes
- [docs/security.md](docs/security.md) — SSRF, command hardening, pairing/ticket auth, cookies & refusal policy
- [docs/deployment.md](docs/deployment.md) — Cloudflare Pages, Docker, Render/Railway/VPS, Chrome Extension guide

## License

[MIT](LICENSE) © 2026 Universal Video Downloader Contributors
