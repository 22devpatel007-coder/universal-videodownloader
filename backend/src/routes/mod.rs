pub mod direct;
pub mod health;
pub mod jobs;
pub mod pair;
pub mod probe;

use crate::error::{AppError, ErrorCode};
use crate::middleware::security_and_cors_middleware;
use crate::state::AppState;
use axum::extract::ConnectInfo;
use axum::http::header::HeaderName;
use axum::routing::{get, post};
use axum::Router;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer};
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

pub const MAX_API_BODY_BYTES: usize = 2 * 1024 * 1024; // 2 MiB JSON limit (covers optional 1 MiB cookies)

pub fn client_ip(connect_info: Option<&ConnectInfo<SocketAddr>>) -> IpAddr {
    connect_info
        .map(|ci| ci.0.ip())
        .unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST))
}

async fn api_not_found() -> AppError {
    AppError::new(ErrorCode::NotFound, "API endpoint not found")
}

/// Builds the complete Axum 0.8 router with `/api/*` routes, JSON 404 fallback for
/// unknown API paths, and optional `STATIC_DIR` SPA fallback mounted AFTER `/api/*`.
pub fn build_router(state: AppState) -> Router {
    let api_router = Router::new()
        .route("/health", get(health::health))
        .route("/settings/capabilities", get(health::capabilities))
        .route("/pair", post(pair::pair))
        .route("/pair/status", get(pair::pair_status))
        .route("/probe", post(probe::probe))
        .route("/jobs", post(jobs::create_job).get(jobs::list_jobs))
        .route("/jobs/{id}", get(jobs::get_job).delete(jobs::delete_job))
        .route("/jobs/{id}/events", get(jobs::job_events))
        .route("/jobs/{id}/pause", post(jobs::pause_job))
        .route("/jobs/{id}/resume", post(jobs::resume_job))
        .route("/jobs/{id}/cancel", post(jobs::cancel_job))
        .route(
            "/jobs/{id}/download-ticket",
            post(jobs::issue_download_ticket),
        )
        .route(
            "/jobs/{id}/file",
            get(jobs::get_job_file).head(jobs::head_job_file),
        )
        .route("/direct/probe", post(direct::direct_probe))
        .route("/direct/ticket", post(direct::direct_ticket))
        .route("/direct/stream", get(direct::direct_stream))
        .fallback(api_not_found);

    let mut router = Router::new().nest("/api", api_router);

    if let Some(ref static_dir) = state.config.static_dir {
        if static_dir.is_dir() {
            let index = static_dir.join("index.html");
            if index.is_file() {
                router = router
                    .fallback_service(ServeDir::new(static_dir).fallback(ServeFile::new(index)));
            } else {
                router = router.fallback_service(ServeDir::new(static_dir));
            }
        }
    }

    let request_id_header = HeaderName::from_static("x-request-id");

    router
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            security_and_cors_middleware,
        ))
        .layer(RequestBodyLimitLayer::new(MAX_API_BODY_BYTES))
        .layer(PropagateRequestIdLayer::new(request_id_header.clone()))
        .layer(SetRequestIdLayer::new(request_id_header, MakeRequestUuid))
        .layer(
            TraceLayer::new_for_http().make_span_with(|req: &axum::http::Request<_>| {
                tracing::info_span!(
                    "http_request",
                    method = %req.method(),
                    path = %req.uri().path(),
                )
            }),
        )
        .with_state(state)
}
