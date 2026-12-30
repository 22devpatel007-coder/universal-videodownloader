use crate::engine::{ProbeRequest, ProbeResult};
use crate::error::{AppError, ErrorCode};
use crate::routes::client_ip;
use crate::ssrf::validate_url;
use crate::state::AppState;
use axum::extract::{ConnectInfo, Extension, State};
use axum::http::HeaderMap;
use axum::Json;
use serde::Deserialize;
use std::net::SocketAddr;

#[derive(Deserialize)]
pub struct ProbePayload {
    pub url: String,
    #[serde(default)]
    pub cookies_txt: Option<String>,
    #[serde(default)]
    pub allow_playlist: bool,
}

pub async fn probe(
    State(state): State<AppState>,
    connect_info: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(payload): Json<ProbePayload>,
) -> Result<Json<ProbeResult>, AppError> {
    state
        .rate_limiter
        .check(client_ip(connect_info.as_ref().map(|e| &e.0)))?;
    state.auth.verify_headers(&headers)?;

    let validated = validate_url(&payload.url, state.config.allow_local_urls)?;

    if payload.cookies_txt.is_some() && !state.config.allow_cookies {
        return Err(AppError::new(
            ErrorCode::CookiesDisabledInCloud,
            "Cookies are disabled in cloud mode",
        ));
    }

    let result = state
        .engine
        .probe(ProbeRequest {
            url: validated.to_string(),
            cookies_txt: payload.cookies_txt,
            allow_playlist: payload.allow_playlist,
        })
        .await?;

    Ok(Json(result))
}
