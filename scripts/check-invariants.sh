#!/usr/bin/env bash
set -euo pipefail

# Enforces repository security and hygiene invariants:
#   1. No aria2 / aria2c references in executable code or runtime configs (CVE-2026-50574).
#   2. No shell invocation (`sh -c` / `bash -c`) inside backend/src.
#   3. Valid JSON for extension manifest.json and web manifest.webmanifest (when present).
#   4. No committed .env or pairing.token files.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

failures=0

fail() {
  echo "FAIL: $1" >&2
  failures=$((failures + 1))
}

pass() {
  echo "PASS: $1"
}

# 1. Zero aria2 / aria2c in executable code and configs
scan_dirs=()
for d in backend/src docker web/src extension; do
  if [[ -d "${d}" ]]; then
    scan_dirs+=("${d}")
  fi
done

if [[ "${#scan_dirs[@]}" -gt 0 ]]; then
  aria_hits=""
  if command -v rg >/dev/null 2>&1; then
    aria_hits="$(rg -in --glob '!*.md' 'aria2' "${scan_dirs[@]}" || true)"
  else
    aria_hits="$(grep -rEin --exclude='*.md' 'aria2' "${scan_dirs[@]}" || true)"
  fi

  # Allow explicit policy comments explaining why aria2c is absent (lines containing "ZERO aria2" or "NO aria2" or "CVE-2026-50574").
  filtered_hits="$(printf '%s\n' "${aria_hits}" | sed '/^$/d' | grep -viE '(ZERO aria2|NO aria2|no aria2|CVE-2026-50574|does NOT install|never use aria2)' || true)"

  if [[ -n "${filtered_hits}" ]]; then
    fail "Disallowed aria2/aria2c reference found in executable code or configs:"
    printf '%s\n' "${filtered_hits}" >&2
  else
    pass "No executable aria2/aria2c usage in ${scan_dirs[*]}"
  fi
else
  echo "SKIP: No executable source directories present yet for aria2 scan"
fi

# 2. No `sh -c` or `bash -c` inside backend/src (command-injection hardening)
if [[ -d backend/src ]]; then
  sh_hits="$(grep -rEn '(\b(sh|bash)\b["'\'']?[[:space:]]*,?[[:space:]]*["'\'']-c["'\'']|Command::new\(["'\''](sh|bash|/bin/sh|/bin/bash)["'\''])' backend/src || true)"
  if [[ -n "${sh_hits}" ]]; then
    fail "Disallowed shell execution ('sh -c' / 'bash -c') found in backend/src:"
    printf '%s\n' "${sh_hits}" >&2
  else
    pass "No shell invocation ('sh -c' / 'bash -c') in backend/src"
  fi
else
  echo "SKIP: backend/src not present yet"
fi

# 3. Validate JSON manifests (extension/manifest.json & web/**/manifest.webmanifest)
manifest_checked=0
for mf in extension/manifest.json web/public/manifest.webmanifest web/dist/manifest.webmanifest; do
  if [[ -f "${mf}" ]]; then
    manifest_checked=$((manifest_checked + 1))
    if python3 -c "import json, sys; json.load(open(sys.argv[1], encoding='utf-8'))" "${mf}"; then
      pass "Valid JSON: ${mf}"
    else
      fail "Invalid JSON: ${mf}"
    fi
  fi
done
if [[ "${manifest_checked}" -eq 0 ]]; then
  echo "SKIP: No manifest.json / manifest.webmanifest files found yet"
fi

# 4. Ensure no committed secrets (.env, pairing.token, cookies*.txt)
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  tracked_secrets="$(git ls-files | grep -E '(^|/)\.env$|(^|/)\.env\.|(^|/)pairing\.token$|(^|/)cookies[^/]*\.txt$' | grep -vE '(^|/)\.env\.example$' || true)"
  if [[ -n "${tracked_secrets}" ]]; then
    fail "Sensitive files are tracked in git:"
    printf '%s\n' "${tracked_secrets}" >&2
  else
    pass "No tracked .env, pairing.token, or cookies*.txt files"
  fi
fi

# Also flag untracked stray .env / pairing.token inside repo root for awareness only (do not fail local dev)
if [[ -f .env || -f pairing.token ]]; then
  echo "WARN: Local .env or pairing.token exists on disk (ensure it stays gitignored)."
fi

if [[ "${failures}" -ne 0 ]]; then
  echo ""
  echo "Invariant checks FAILED (${failures} issue(s))." >&2
  exit 1
fi

echo ""
echo "All invariant checks PASSED."
