#!/usr/bin/env bash
set -euo pipefail

# Validate MODE early so misconfigured deployments fail fast.
MODE="${MODE:-cloud}"
case "${MODE}" in
  local|cloud) ;;
  *)
    echo "ERROR: invalid MODE='${MODE}' (expected 'local' or 'cloud')" >&2
    exit 1
    ;;
esac

# Enforce safe defaults if cloud mode is used without explicit overrides.
if [[ "${MODE}" == "cloud" ]]; then
  if [[ "${ALLOW_COOKIES:-false}" == "true" ]]; then
    echo "WARNING: ALLOW_COOKIES=true in cloud mode is strongly discouraged; cookies should only be used in local mode." >&2
  fi
  if [[ "${ALLOW_LOCAL_URLS:-false}" == "true" ]]; then
    echo "ERROR: ALLOW_LOCAL_URLS=true is not permitted in cloud mode." >&2
    exit 1
  fi
fi

# Ensure runtime directories exist and are writable (compatible with tmpfs/volumes).
DOWNLOAD_DIR="${DOWNLOAD_DIR:-/tmp/uvd/downloads}"
STATE_DIR="${STATE_DIR:-/tmp/uvd/state}"
mkdir -p "${DOWNLOAD_DIR}" "${STATE_DIR}"

# Print safe startup diagnostics — NEVER print tokens, secrets, or cookie data.
YTDLP_BIN="${YTDLP_BIN:-yt-dlp}"
FFMPEG_BIN="${FFMPEG_BIN:-ffmpeg}"
DENO_BIN="${DENO_BIN:-deno}"

ytdlp_ver="$("${YTDLP_BIN}" --version 2>/dev/null || echo 'unavailable')"
ffmpeg_ver="$("${FFMPEG_BIN}" -version 2>/dev/null | head -n 1 | awk '{print $1" "$2" "$3}' || echo 'unavailable')"
deno_ver="$("${DENO_BIN}" --version 2>/dev/null | head -n 1 || echo 'unavailable')"

echo "universal-videodownloader starting"
echo "  mode:            ${MODE}"
echo "  bind:            ${HOST:-0.0.0.0}:${PORT:-8787}"
echo "  require_pairing: ${REQUIRE_PAIRING:-false}"
echo "  allow_cookies:   ${ALLOW_COOKIES:-false}"
echo "  allow_local:     ${ALLOW_LOCAL_URLS:-false}"
echo "  yt-dlp:          ${ytdlp_ver}"
echo "  ffmpeg:          ${ffmpeg_ver}"
echo "  deno:            ${deno_ver}"
echo "  pairing_token:   $( [[ -n "${COMPANION_TOKEN:-}" ]] && echo '[configured]' || echo '[auto/unset]' )"

exec /usr/local/bin/uvd-backend "$@"
