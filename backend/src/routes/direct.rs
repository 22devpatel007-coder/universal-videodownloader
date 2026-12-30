use crate::auth::TicketScope;
use crate::engine::content_type_for_filename;
use crate::error::{AppError, ErrorCode};
use crate::range_dl::{probe_url, ProbeInfo};
use crate::routes::client_ip;
use crate::ssrf::{fetch_with_safe_redirects, validate_url};
use crate::state::AppState;
use crate::util::{content_disposition_attachment, sanitize_filename};
use axum::body::Body;
use axum::extract::{ConnectInfo, Extension, Query, State};
use axum::http::header::{
    ACCEPT_ENCODING, ACCEPT_RANGES, CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_ENCODING,
    CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, RANGE,
};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::Response;
use axum::Json;
use futures_util::{stream, StreamExt};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;

static X_ACCEL_BUFFERING: HeaderName = HeaderName::from_static("x-accel-buffering");

#[derive(Deserialize)]
pub struct DirectProbePayload {
    pub url: String,
}

#[derive(Deserialize)]
pub struct DirectTicketPayload {
    pub url: String,
    #[serde(default)]
    pub filename: Option<String>,
    #[serde(default)]
    pub content_type: Option<String>,
}

#[derive(Serialize)]
pub struct DirectTicketResponse {
    pub ticket: String,
    pub expires_in_secs: u64,
    pub remaining_uses: u32,
    pub stream_url: String,
    pub filename: String,
}

#[derive(Deserialize)]
pub struct DirectStreamQuery {
    pub ticket: String,
}

pub async fn direct_probe(
    State(state): State<AppState>,
    connect_info: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(payload): Json<DirectProbePayload>,
) -> Result<Json<ProbeInfo>, AppError> {
    state
        .rate_limiter
        .check(client_ip(connect_info.as_ref().map(|e| &e.0)))?;
    state.auth.verify_headers(&headers)?;

    let validated = validate_url(&payload.url, state.config.allow_local_urls)?;
    let info = probe_url(
        &state.http_client,
        validated.as_str(),
        state.config.allow_local_urls,
    )
    .await?;
    Ok(Json(info))
}

pub async fn direct_ticket(
    State(state): State<AppState>,
    connect_info: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(payload): Json<DirectTicketPayload>,
) -> Result<Json<DirectTicketResponse>, AppError> {
    state
        .rate_limiter
        .check(client_ip(connect_info.as_ref().map(|e| &e.0)))?;
    state.auth.verify_headers(&headers)?;

    let validated = validate_url(&payload.url, state.config.allow_local_urls)?;
    let raw_name = payload.filename.as_deref().unwrap_or_else(|| {
        validated
            .path_segments()
            .and_then(|mut s| s.rfind(|p| !p.is_empty()))
            .unwrap_or("download.mp4")
    });
    let safe_name = sanitize_filename(raw_name, "download", None);
    let ctype = payload
        .content_type
        .clone()
        .or_else(|| Some(content_type_for_filename(&safe_name).to_string()));

    let (ticket, ttl, uses) = state.tickets.issue(TicketScope::DirectStream {
        url: validated.to_string(),
        filename: safe_name.clone(),
        content_type: ctype,
    });

    Ok(Json(DirectTicketResponse {
        stream_url: format!("/api/direct/stream?ticket={ticket}"),
        ticket,
        expires_in_secs: ttl,
        remaining_uses: uses,
        filename: safe_name,
    }))
}

pub async fn direct_stream(
    State(state): State<AppState>,
    connect_info: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Query(query): Query<DirectStreamQuery>,
) -> Result<Response, AppError> {
    state
        .rate_limiter
        .check(client_ip(connect_info.as_ref().map(|e| &e.0)))?;
    let (target_url, filename, fallback_ctype) = state.tickets.consume_direct(&query.ticket)?;
    validate_url(&target_url, state.config.allow_local_urls)?;

    let mut req_headers = HeaderMap::new();
    req_headers.insert(ACCEPT_ENCODING, HeaderValue::from_static("identity"));
    if let Some(range) = headers.get(RANGE) {
        req_headers.insert(RANGE, range.clone());
    }

    let (_, upstream) = fetch_with_safe_redirects(
        &state.http_client,
        Method::GET,
        &target_url,
        req_headers,
        state.config.allow_local_urls,
    )
    .await?;

    let status = upstream.status();
    if status != StatusCode::OK
        && status != StatusCode::PARTIAL_CONTENT
        && status != StatusCode::RANGE_NOT_SATISFIABLE
    {
        return Err(AppError::new(
            ErrorCode::UpstreamHttpError,
            format!("Upstream returned HTTP {}", status.as_u16()),
        ));
    }

    if let Some(cl) = upstream
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok())
    {
        if cl > state.config.max_file_bytes {
            return Err(AppError::new(
                ErrorCode::FileTooLarge,
                format!("Upstream content length {cl} exceeds MAX_FILE_BYTES"),
            ));
        }
    }

    let upstream_headers = upstream.headers().clone();
    let max_bytes = state.config.max_file_bytes;
    let limited_stream = stream::try_unfold(
        (upstream.bytes_stream(), 0u64),
        move |(mut inner, mut sent)| async move {
            match inner.next().await {
                Some(Ok(chunk)) => {
                    let next_sent = sent.saturating_add(chunk.len() as u64);
                    if next_sent > max_bytes {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::InvalidData,
                            format!("Upstream stream exceeded MAX_FILE_BYTES ({max_bytes})"),
                        ));
                    }
                    sent = next_sent;
                    Ok(Some((chunk, (inner, sent))))
                }
                Some(Err(e)) => Err(std::io::Error::other(e)),
                None => Ok(None),
            }
        },
    );
    let mut resp = Response::new(Body::from_stream(limited_stream));
    *resp.status_mut() = status;

    let h = resp.headers_mut();
    h.insert(X_ACCEL_BUFFERING.clone(), HeaderValue::from_static("no"));
    h.insert(CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    if let Ok(v) = HeaderValue::from_str(&content_disposition_attachment(&filename)) {
        h.insert(CONTENT_DISPOSITION, v);
    }

    if let Some(ct) = upstream_headers.get(CONTENT_TYPE) {
        h.insert(CONTENT_TYPE, ct.clone());
    } else if let Some(ct) = fallback_ctype {
        if let Ok(v) = HeaderValue::from_str(&ct) {
            h.insert(CONTENT_TYPE, v);
        }
    }
    if let Some(ce) = upstream_headers.get(CONTENT_ENCODING) {
        if let Ok(s) = ce.to_str() {
            let trimmed = s.trim().to_ascii_lowercase();
            if !trimmed.is_empty() && trimmed != "identity" {
                h.insert(CONTENT_ENCODING, ce.clone());
            }
        }
    }
    if let Some(ar) = upstream_headers.get(ACCEPT_RANGES) {
        h.insert(ACCEPT_RANGES, ar.clone());
    }
    if let Some(cr) = upstream_headers.get(CONTENT_RANGE) {
        h.insert(CONTENT_RANGE, cr.clone());
    }
    if let Some(cl) = upstream_headers.get(CONTENT_LENGTH) {
        h.insert(CONTENT_LENGTH, cl.clone());
    }

    Ok(resp)
}
