use crate::state::AppState;
use crate::util::{free_disk_bytes, rfc3339_now};
use axum::extract::State;
use axum::Json;
use serde::Serialize;

#[derive(Serialize)]
pub struct HealthResponse {
    pub status: &'static str,
    pub mode: &'static str,
    pub version: &'static str,
    pub timestamp: String,
}

#[derive(Serialize)]
pub struct CapabilitiesResponse {
    pub mode: &'static str,
    pub require_pairing: bool,
    pub allow_cookies: bool,
    pub allow_local_urls: bool,
    pub max_file_bytes: u64,
    pub max_concurrent_jobs: usize,
    pub rate_limit_per_min: u32,
    pub parallel_range_enabled: bool,
    pub free_disk_bytes: Option<u64>,
    pub engine: crate::engine::EngineCapabilities,
}

pub async fn health(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        mode: state.config.mode.as_str(),
        version: env!("CARGO_PKG_VERSION"),
        timestamp: rfc3339_now(),
    })
}

pub async fn capabilities(State(state): State<AppState>) -> Json<CapabilitiesResponse> {
    let free = free_disk_bytes(&state.config.download_dir).ok();
    Json(CapabilitiesResponse {
        mode: state.config.mode.as_str(),
        require_pairing: state.config.require_pairing,
        allow_cookies: state.config.allow_cookies,
        allow_local_urls: state.config.allow_local_urls,
        max_file_bytes: state.config.max_file_bytes,
        max_concurrent_jobs: state.config.max_concurrent_jobs,
        rate_limit_per_min: state.config.rate_limit_per_min,
        parallel_range_enabled: true,
        free_disk_bytes: free,
        engine: state.engine.capabilities(),
    })
}
