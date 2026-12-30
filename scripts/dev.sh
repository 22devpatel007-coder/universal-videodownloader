#!/usr/bin/env bash
set -euo pipefail

# Starts the Rust backend in MODE=local and the Vite web dev server together,
# with clean signal trapping so both processes shut down on Ctrl+C / exit.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENV_YTDLP="${UVD_VENV_DIR:-${HOME}/.local/share/uvd/venv}/bin/yt-dlp"

if [[ -z "${YTDLP_BIN:-}" && -x "${VENV_YTDLP}" ]]; then
  export YTDLP_BIN="${VENV_YTDLP}"
fi

export MODE="${MODE:-local}"
export HOST="${HOST:-127.0.0.1}"
export PORT="${PORT:-8787}"
export REQUIRE_PAIRING="${REQUIRE_PAIRING:-true}"
export ALLOW_COOKIES="${ALLOW_COOKIES:-true}"
export ALLOW_LOCAL_URLS="${ALLOW_LOCAL_URLS:-false}"
export DOWNLOAD_DIR="${DOWNLOAD_DIR:-${ROOT_DIR}/data/downloads}"
export STATE_DIR="${STATE_DIR:-${ROOT_DIR}/data/state}"
export ALLOWED_ORIGINS="${ALLOWED_ORIGINS:-http://localhost:5173,http://127.0.0.1:5173}"
export RUST_LOG="${RUST_LOG:-info,uvd_backend=debug}"

mkdir -p "${DOWNLOAD_DIR}" "${STATE_DIR}"

backend_pid=""
web_pid=""

cleanup() {
  local exit_code=$?
  trap - INT TERM EXIT
  echo ""
  echo "==> Shutting down dev services..."
  if [[ -n "${web_pid}" ]] && kill -0 "${web_pid}" 2>/dev/null; then
    kill "${web_pid}" 2>/dev/null || true
  fi
  if [[ -n "${backend_pid}" ]] && kill -0 "${backend_pid}" 2>/dev/null; then
    kill "${backend_pid}" 2>/dev/null || true
  fi
  wait "${web_pid}" "${backend_pid}" 2>/dev/null || true
  exit "${exit_code}"
}
trap cleanup INT TERM EXIT

echo "==> Starting Rust backend (MODE=${MODE}, http://${HOST}:${PORT})..."
(
  cd "${ROOT_DIR}/backend"
  exec cargo run
) &
backend_pid=$!

echo "==> Starting Vite web dev server (http://localhost:5173)..."
(
  cd "${ROOT_DIR}/web"
  exec npm run dev
) &
web_pid=$!

echo "==> Dev stack running. Press Ctrl+C to stop both services."

# Wait until either child exits unexpectedly.
wait -n "${backend_pid}" "${web_pid}"
