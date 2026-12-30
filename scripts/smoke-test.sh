#!/usr/bin/env bash
set -euo pipefail

# Smoke-tests a running universal-videodownloader backend via curl:
#   1. GET /api/health returns 200
#   2. GET /api/settings/capabilities returns 200 JSON
#   3. POST /api/probe rejects invalid / SSRF loopback & metadata URLs (4xx)
#
# Usage:
#   BASE_URL=http://127.0.0.1:8787 [COMPANION_TOKEN=...] ./scripts/smoke-test.sh

BASE_URL="${BASE_URL:-http://127.0.0.1:8787}"
BASE_URL="${BASE_URL%/}"

auth_args=()
if [[ -n "${COMPANION_TOKEN:-}" ]]; then
  auth_args=(-H "Authorization: Bearer ${COMPANION_TOKEN}")
fi

failures=0

check_status() {
  local label="$1"
  local expected_re="$2"
  shift 2
  local code
  code="$(curl -sS -o /tmp/uvd_smoke_body.$$ -w '%{http_code}' --max-time 10 "$@" || echo '000')"
  if [[ "${code}" =~ ${expected_re} ]]; then
    echo "PASS: ${label} (HTTP ${code})"
  else
    echo "FAIL: ${label} (expected /${expected_re}/, got HTTP ${code})" >&2
    head -c 300 /tmp/uvd_smoke_body.$$ >&2 || true
    echo "" >&2
    failures=$((failures + 1))
  fi
  rm -f /tmp/uvd_smoke_body.$$
}

echo "==> Running smoke tests against ${BASE_URL}"

check_status "GET /api/health" "^200$" \
  "${BASE_URL}/api/health"

check_status "GET /api/settings/capabilities" "^200$" \
  "${auth_args[@]}" "${BASE_URL}/api/settings/capabilities"

# Probe rejection tests (invalid scheme, loopback, cloud metadata SSRF).
# Accepts 400/401/403/404/422 so paired instances without a token still fail safely.
check_status "Reject file:// URL" "^4(00|01|03|22)$" \
  -X POST -H "Content-Type: application/json" "${auth_args[@]}" \
  -d '{"url":"file:///etc/passwd"}' \
  "${BASE_URL}/api/probe"

check_status "Reject loopback URL (SSRF)" "^4(00|01|03|22)$" \
  -X POST -H "Content-Type: application/json" "${auth_args[@]}" \
  -d '{"url":"http://127.0.0.1:8787/api/health"}' \
  "${BASE_URL}/api/probe"

check_status "Reject AWS metadata IP (SSRF)" "^4(00|01|03|22)$" \
  -X POST -H "Content-Type: application/json" "${auth_args[@]}" \
  -d '{"url":"http://169.254.169.254/latest/meta-data/"}' \
  "${BASE_URL}/api/probe"

check_status "Reject malformed URL" "^4(00|01|03|22)$" \
  -X POST -H "Content-Type: application/json" "${auth_args[@]}" \
  -d '{"url":"not-a-valid-url"}' \
  "${BASE_URL}/api/probe"

if [[ "${failures}" -ne 0 ]]; then
  echo "Smoke tests FAILED (${failures} failure(s))." >&2
  exit 1
fi

echo "All smoke tests PASSED."
