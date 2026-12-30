#!/usr/bin/env bash
set -euo pipefail

# Installs the local companion Python venv with yt-dlp[default,curl-cffi]
# and checks required system tools (ffmpeg, deno >= 2.3.0, cargo).
# Intentionally does NOT install or use aria2 / aria2c (CVE-2026-50574 policy).

VENV_DIR="${UVD_VENV_DIR:-${HOME}/.local/share/uvd/venv}"
PYTHON_BIN="${PYTHON_BIN:-python3}"

echo "==> universal-videodownloader local companion setup"
echo "    venv path: ${VENV_DIR}"

if ! command -v "${PYTHON_BIN}" >/dev/null 2>&1; then
  echo "ERROR: ${PYTHON_BIN} not found. Install Python 3.10+ with venv support first." >&2
  exit 1
fi

mkdir -p "$(dirname "${VENV_DIR}")"
if [[ ! -x "${VENV_DIR}/bin/python" ]]; then
  echo "==> Creating isolated Python virtualenv..."
  "${PYTHON_BIN}" -m venv "${VENV_DIR}"
fi

echo "==> Installing/upgrading yt-dlp[default,curl-cffi] (includes EJS scripts)..."
"${VENV_DIR}/bin/pip" install --upgrade pip >/dev/null
"${VENV_DIR}/bin/pip" install --upgrade "yt-dlp[default,curl-cffi]"

ytdlp_ver="$("${VENV_DIR}/bin/yt-dlp" --version)"
echo "    yt-dlp installed: ${ytdlp_ver}"

missing=0

echo "==> Checking external tools..."
if command -v ffmpeg >/dev/null 2>&1; then
  ffmpeg_ver="$(ffmpeg -version 2>/dev/null | head -n 1 | awk '{print $1" "$2" "$3}')"
  echo "    [ok] ffmpeg: ${ffmpeg_ver}"
else
  echo "    [missing] ffmpeg — needed for remuxing/merging/transcoding."
  echo "              Install: sudo apt-get install -y ffmpeg  (or: brew install ffmpeg)"
  missing=1
fi

if command -v deno >/dev/null 2>&1; then
  deno_ver="$(deno --version | head -n 1 | awk '{print $2}')"
  if "${PYTHON_BIN}" -c "import sys; p=tuple(int(x) for x in sys.argv[1].split('.')[:2]); sys.exit(0 if p >= (2,3) else 1)" "${deno_ver}" 2>/dev/null; then
    echo "    [ok] deno: ${deno_ver} (>= 2.3.0)"
  else
    echo "    [warn] deno ${deno_ver} is older than 2.3.0; yt-dlp-ejs requires Deno >= 2.3.0."
    echo "           Upgrade: deno upgrade"
    missing=1
  fi
else
  echo "    [missing] deno (>= 2.3.0) — recommended JS runtime for yt-dlp-ejs."
  echo "              Install: curl -fsSL https://deno.land/install.sh | sh"
  missing=1
fi

if command -v cargo >/dev/null 2>&1; then
  echo "    [ok] cargo: $(cargo --version)"
else
  echo "    [missing] cargo (Rust >= 1.82) — needed to build backend/."
  echo "              Install: curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"
  missing=1
fi

echo ""
echo "==> Done! Export this path or put it in .env:"
echo "    YTDLP_BIN=${VENV_DIR}/bin/yt-dlp"
echo "    (Run scripts/update-ytdlp.sh periodically to keep extractors current.)"

if [[ "${missing}" -ne 0 ]]; then
  echo ""
  echo "Note: One or more optional/recommended tools are missing (see hints above)."
fi
