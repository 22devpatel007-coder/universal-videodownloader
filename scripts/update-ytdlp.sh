#!/usr/bin/env bash
set -euo pipefail

# Safely updates yt-dlp[default,curl-cffi] inside the isolated companion venv.

VENV_DIR="${UVD_VENV_DIR:-${HOME}/.local/share/uvd/venv}"
PIP_BIN="${VENV_DIR}/bin/pip"
YTDLP_BIN="${VENV_DIR}/bin/yt-dlp"

if [[ ! -x "${PIP_BIN}" ]]; then
  echo "ERROR: Companion venv not found at ${VENV_DIR}." >&2
  echo "Run scripts/install-companion.sh first." >&2
  exit 1
fi

before_ver="unknown"
if [[ -x "${YTDLP_BIN}" ]]; then
  before_ver="$("${YTDLP_BIN}" --version 2>/dev/null || echo 'unknown')"
fi

echo "==> Updating yt-dlp[default,curl-cffi] in ${VENV_DIR}..."
"${PIP_BIN}" install --upgrade --quiet "yt-dlp[default,curl-cffi]"

after_ver="$("${YTDLP_BIN}" --version)"
echo "==> yt-dlp updated: ${before_ver} -> ${after_ver}"
