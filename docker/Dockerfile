# syntax=docker/dockerfile:1.7

# =============================================================================
# Stage 1: Build Rust backend (`uvd-backend`)
# =============================================================================
FROM rust:1-trixie AS builder

WORKDIR /build

# Copy manifests first to leverage Docker layer caching for dependencies.
COPY backend/Cargo.toml backend/Cargo.lock* ./
RUN mkdir -p src && printf 'fn main() {}\n' > src/main.rs
RUN cargo build --release --locked 2>/dev/null || cargo build --release
RUN rm -rf src

# Build the real backend binary.
COPY backend/src ./src
RUN touch src/main.rs && cargo build --release

# =============================================================================
# Stage 2: Hardened minimal runtime
# =============================================================================
FROM debian:trixie-slim AS runtime

ARG DENO_VERSION=2.3.1
ARG YTDLP_SPEC="yt-dlp[default,curl-cffi]"

# Install only required runtime packages (ZERO aria2 / aria2c!).
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      ffmpeg \
      python3 \
      python3-venv \
    && rm -rf /var/lib/apt/lists/*

# Install yt-dlp with EJS scripts and curl-cffi inside an isolated venv.
RUN python3 -m venv /opt/yt-dlp \
    && /opt/yt-dlp/bin/pip install --no-cache-dir --upgrade pip \
    && /opt/yt-dlp/bin/pip install --no-cache-dir "${YTDLP_SPEC}"

# Install pinned Deno (>= 2.3.0) for yt-dlp-ejs JS challenge solving.
RUN set -eu; \
    arch="$(dpkg --print-architecture)"; \
    case "${arch}" in \
      amd64) deno_arch="x86_64-unknown-linux-gnu" ;; \
      arm64) deno_arch="aarch64-unknown-linux-gnu" ;; \
      *) echo "Unsupported architecture: ${arch}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/denoland/deno/releases/download/v${DENO_VERSION}/deno-${deno_arch}.zip" -o /tmp/deno.zip; \
    python3 -c "import zipfile; zipfile.ZipFile('/tmp/deno.zip').extract('deno', '/usr/local/bin')"; \
    chmod 0755 /usr/local/bin/deno; \
    rm -f /tmp/deno.zip; \
    /usr/local/bin/deno --version

# Create unprivileged runtime user and writable directories.
RUN groupadd --system --gid 10001 uvd \
    && useradd --system --uid 10001 --gid uvd --home-dir /nonexistent --shell /usr/sbin/nologin uvd \
    && mkdir -p /data/downloads /data/state /tmp/uvd/downloads /tmp/uvd/state \
    && chown -R uvd:uvd /data /tmp/uvd

# Copy compiled backend binary and entrypoint.
COPY --from=builder /build/target/release/uvd-backend /usr/local/bin/uvd-backend
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/uvd-backend /usr/local/bin/entrypoint.sh

ENV PATH="/opt/yt-dlp/bin:${PATH}" \
    MODE="cloud" \
    HOST="0.0.0.0" \
    PORT="8787" \
    REQUIRE_PAIRING="false" \
    ALLOW_COOKIES="false" \
    ALLOW_LOCAL_URLS="false" \
    DOWNLOAD_DIR="/tmp/uvd/downloads" \
    STATE_DIR="/tmp/uvd/state" \
    YTDLP_BIN="/opt/yt-dlp/bin/yt-dlp" \
    FFMPEG_BIN="/usr/bin/ffmpeg" \
    DENO_BIN="/usr/local/bin/deno" \
    RUST_LOG="info"

USER 10001:10001
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" || exit 1

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
