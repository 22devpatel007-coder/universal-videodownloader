use crate::error::{AppError, ErrorCode};
use crate::routes::client_ip;
use crate::state::AppState;
use axum::body::Bytes;
use axum::extract::{ConnectInfo, State};
use axum::http::HeaderMap;
use axum::Json;
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;

#[derive(Deserialize)]
pub struct PairRequest {
    pub code: String,
}

#[derive(Serialize)]
pub struct PairResponse {
    pub token: String,
    pub mode: &'static str,
}

#[derive(Serialize)]
pub struct PairStatusResponse {
    pub require_pairing: bool,
    pub paired: bool,
    pub locked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after_secs: Option<u64>,
    pub mode: &'static str,
}

pub async fn pair(
    State(state): State<AppState>,
    connect_info: Option<axum::extract::Extension<ConnectInfo<SocketAddr>>>,
    body: Bytes,
) -> Result<Json<PairResponse>, AppError> {
    if state.config.mode.is_cloud() {
        return Err(AppError::new(
            ErrorCode::NotFound,
            "Pairing endpoint is not available in cloud mode",
        ));
    }
    state
        .rate_limiter
        .check(client_ip(connect_info.as_ref().map(|e| &e.0)))?;
    let payload: PairRequest = serde_json::from_slice(&body).map_err(|e| {
        AppError::new(
            ErrorCode::InvalidRequest,
            format!("Invalid pairing request body: {e}"),
        )
    })?;
    let token = state.auth.pair_with_code(&payload.code)?;
    Ok(Json(PairResponse {
        token,
        mode: state.config.mode.as_str(),
    }))
}

pub async fn pair_status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Json<PairStatusResponse> {
    let locked_secs = state.auth.is_locked();
    Json(PairStatusResponse {
        require_pairing: state.auth.require_pairing(),
        paired: state.auth.is_paired_request(&headers),
        locked: locked_secs.is_some(),
        retry_after_secs: locked_secs,
        mode: state.config.mode.as_str(),
    })
}
