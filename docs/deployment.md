# Deployment & Free Hosting Guide

`universal-videodownloader` is designed to run cleanly with **zero monthly cost** by pairing a free static frontend (Cloudflare Pages) with a local companion backend running on your own machine or home server.

> **Reality check on free cloud backends:** Free-tier cloud containers have tight RAM, ephemeral disks, and strict egress quotas (for example, Render's free tier gives 512 MB RAM and 5 GB/month Hobby egress). Do **not** expect a free cloud server to proxy 1–10 GB downloads or run heavy FFmpeg transcodes.

---

## Option A (Recommended): Cloudflare Pages + Local Companion

### 1. Deploy the Web App / PWA to Cloudflare Pages
1. Push your fork to GitHub.
2. In the **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**, select the repository.
3. Configure the build:
   - **Root directory:** `web`
   - **Build command:** `npm ci && npm run build`
   - **Build output directory:** `dist`
   - **Environment variables:**
     - `NODE_VERSION`: `22`
     - `VITE_API_BASE_URL`: `http://127.0.0.1:8787` (or leave blank and enter the companion URL in the Settings UI)
4. Deploy and copy your exact origin URL (e.g., `https://uvd-app.pages.dev`).

### 2. Run the Local Companion Backend
Using Docker Compose (loopback-only with persistent volumes):
```bash
ALLOWED_ORIGINS="https://uvd-app.pages.dev" \
  docker compose -f docker/docker-compose.yml --profile local up --build uvd-local
```

Or natively (without Docker):
```bash
bash scripts/install-companion.sh
cp .env.example .env
# Edit .env: set ALLOWED_ORIGINS=https://uvd-app.pages.dev and YTDLP_BIN=~/.local/share/uvd/venv/bin/yt-dlp
cd backend && cargo run --release
```

### 3. Pair the PWA with Your Local Companion
1. Read the generated pairing token on your machine (stored with mode `0600` in `${STATE_DIR}/pairing.token`, or set `COMPANION_TOKEN` in `.env`).
2. Open your Cloudflare Pages URL in Chrome, open **Settings → Local Companion**, enter `http://127.0.0.1:8787`, and paste the pairing token.
3. **Chrome Local Network Access (LNA) prompt:** Starting in Chrome 142+ (split into granular permissions in Chrome 145), Chrome will ask permission for your HTTPS PWA to talk to your local device/loopback. Click **Allow**. If previously denied, re-enable it under the site lock/settings icon → **Local network access**.

---

## Option B: Lightweight Cloud Demo (Render / Railway)

Use these **only** for lightweight demos, URL probing, and small files.

### Render (`render.yaml`)
- Includes a Blueprint configured for `plan: free` with **strict demo limits**:
  - `MODE=cloud`, `ALLOW_COOKIES=false`, `ALLOW_LOCAL_URLS=false`
  - `MAX_FILE_BYTES=104857600` (100 MiB)
  - `MAX_CONCURRENT_JOBS=1`
- Set `ALLOWED_ORIGINS` in the Render dashboard to your Cloudflare Pages URL.
- **Limitations (Dec 2026):** 512 MB RAM, 0.1 CPU, 5 GB/month Hobby egress ($0.15/GB overage), no persistent disk, spins down after 15 minutes idle (~60s cold start).

### Railway (`railway.json`)
- Uses `docker/Dockerfile` and `/api/health`.
- Configure `MODE=cloud`, `ALLOW_COOKIES=false`, `ALLOW_LOCAL_URLS=false`, `ALLOWED_ORIGINS`, and conservative `MAX_FILE_BYTES` / `MAX_CONCURRENT_JOBS` matching your budget (Railway egress is billed at $0.05/GB after trial/monthly credits).
- Always enable a **hard spending limit** in Railway project settings.

---

## Option C: Self-Hosted VPS (e.g., Oracle Cloud Always Free ARM)

The Dockerfile supports both `amd64` and `arm64` (including pinned Deno downloads). On a personal VPS:
1. Run `docker/docker-compose.yml` behind a TLS reverse proxy (Caddy or Cloudflare Tunnel).
2. Bind `uvd-local` or `uvd-cloud` to `127.0.0.1:8787` on the host so only your TLS proxy exposes it.
3. Enable `REQUIRE_PAIRING=true` with a strong random `COMPANION_TOKEN` (`openssl rand -hex 32`).
4. Keep `ALLOW_LOCAL_URLS=false` and **keep `ALLOW_COOKIES=false` on any shared server**.

---

## Chrome Extension (MV3)

### Unpacked Developer Mode (Personal Use)
1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `extension/` directory.
4. Click the extension icon, open its settings, and set your companion URL (default `http://127.0.0.1:8787`) and pairing token.
5. Add your extension ID (shown on `chrome://extensions`) to `ALLOWED_EXTENSION_IDS` in the backend `.env` and restart the companion.

### Chrome Web Store (CWS) Policy Note
Chrome Web Store Program Policies prohibit extensions that download videos from YouTube. Before packaging for CWS submission:
- Produce a **CWS-safe build** that omits YouTube host rules, extraction triggers, and YouTube-specific UI/copy.
- Restrict permissions to the minimum required set (`activeTab`, `storage`, and optional host grants requested on interaction).
- Ensure store listing screenshots and descriptions reflect only non-prohibited, user-authorized media workflows.
- Validate `extension/manifest.json` and run `node --test extension/tests/*.test.js` before zipping.

---

## Keeping `yt-dlp` Up to Date

Extractors break frequently when sites change player scripts. Update safely with:

- **Native companion:** `bash scripts/update-ytdlp.sh` (then restart the backend).
- **Docker:** rebuild with `--no-cache` or pull the latest image built by `.github/workflows/docker.yml` (which also runs on a weekly Monday schedule).
