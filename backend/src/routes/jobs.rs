use crate::auth::TicketScope;
use crate::engine::ytdlp_parse::{validate_container, validate_format_id};
use crate::error::{AppError, ErrorCode};
use crate::jobs::{CreateJobParams, JobRecord};
use crate::routes::client_ip;
use crate::ssrf::validate_url;
use crate::state::AppState;
use crate::util::{content_disposition_attachment, parse_http_range, resolve_under_dir};
use axum::body::Body;
use axum::extract::{ConnectInfo, Extension, Path, Query, State};
use axum::http::header::{
    ACCEPT_RANGES, CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE,
    RANGE,
};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::Json;
use futures_util::stream;
use serde::{Deserialize, Serialize};
use std::convert::Infallible;
use std::io::SeekFrom;
use std::net::SocketAddr;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

static X_ACCEL_BUFFERING: HeaderName = HeaderName::from_static("x-accel-buffering");
static IDEMPOTENCY_KEY_HEADER: &str = "idempotency-key";

#[derive(Deserialize)]
pub struct CreateJobPayload {
    pub url: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub format_id: Option<String>,
    #[serde(default)]
    pub audio_only: bool,
    #[serde(default)]
    pub container: Option<String>,
    #[serde(default)]
    pub cookies_txt: Option<String>,
    #[serde(default)]
    pub use_direct_range: bool,
}

#[derive(Deserialize, Default)]
pub struct ResumePayload {
    #[serde(default)]
    pub cookies_txt: Option<String>,
}

#[derive(Serialize)]
pub struct JobsListResponse {
    pub jobs: Vec<JobRecord>,
}

#[derive(Serialize)]
pub struct TicketResponse {
    pub ticket: String,
    pub expires_in_secs: u64,
    pub remaining_uses: u32,
    pub url: String,
}

#[derive(Deserialize)]
pub struct FileTicketQuery {
    #[serde(default)]
    pub token: Option<String>,
    #[serde(default)]
    pub ticket: Option<String>,
}

pub async fn create_job(
    State(state): State<AppState>,
    connect_info: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(payload): Json<CreateJobPayload>,
) -> Result<(StatusCode, Json<JobRecord>), AppError> {
    state
        .rate_limiter
        .check(client_ip(connect_info.as_ref().map(|e| &e.0)))?;
    state.auth.verify_headers(&headers)?;

    let validated_url = validate_url(&payload.url, state.config.allow_local_urls)?;

    if payload.cookies_txt.is_some() && !state.config.allow_cookies {
        return Err(AppError::new(
            ErrorCode::CookiesDisabledInCloud,
            "Cookies are disabled in cloud mode",
        ));
    }

    let format_id = match payload.format_id.as_deref() {
        Some(f) if !f.trim().is_empty() => Some(validate_format_id(f.trim())?.to_string()),
        _ => None,
    };

    let container = match payload.container.as_deref() {
        Some(c) if !c.trim().is_empty() => Some(validate_container(c)?),
        _ => None,
    };

    let idempotency_key = headers
        .get(IDEMPOTENCY_KEY_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .map(ToString::to_string);

    let record = state.jobs.create_and_start(CreateJobParams {
        url: validated_url.to_string(),
        title: payload.title,
        format_id,
        audio_only: payload.audio_only,
        container,
        cookies_txt: payload.cookies_txt,
        use_direct_range: payload.use_direct_range,
        idempotency_key,
    })?;

    Ok((StatusCode::CREATED, Json(record)))
}

pub async fn list_jobs(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<JobsListResponse>, AppError> {
    state.auth.verify_headers(&headers)?;
    Ok(Json(JobsListResponse {
        jobs: state.jobs.list(),
    }))
}

pub async fn get_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<JobRecord>, AppError> {
    state.auth.verify_headers(&headers)?;
    Ok(Json(state.jobs.get(&id)?))
}

pub async fn delete_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, AppError> {
    state.auth.verify_headers(&headers)?;
    state.jobs.delete(&id)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn pause_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<JobRecord>, AppError> {
    state.auth.verify_headers(&headers)?;
    Ok(Json(state.jobs.pause(&id)?))
}

pub async fn resume_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Option<Json<ResumePayload>>,
) -> Result<Json<JobRecord>, AppError> {
    state.auth.verify_headers(&headers)?;
    let cookies_txt = body.and_then(|b| b.0.cookies_txt);
    if cookies_txt.is_some() && !state.config.allow_cookies {
        return Err(AppError::new(
            ErrorCode::CookiesDisabledInCloud,
            "Cookies are disabled in cloud mode",
        ));
    }
    Ok(Json(state.jobs.resume(&id, cookies_txt)?))
}

pub async fn cancel_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<JobRecord>, AppError> {
    state.auth.verify_headers(&headers)?;
    Ok(Json(state.jobs.cancel(&id)?))
}

pub async fn job_events(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    state.auth.verify_headers(&headers)?;
    let (initial, rx) = state.jobs.subscribe(&id)?;

    let initial_stream = stream::once(async move {
        let json = serde_json::to_string(&initial).unwrap_or_else(|_| "{}".to_string());
        Ok::<Event, Infallible>(Event::default().event("job").data(json))
    });

    let updates_stream = stream::unfold(rx, |mut rx| async move {
        loop {
            match rx.recv().await {
                Ok(record) => {
                    let json = serde_json::to_string(&record).unwrap_or_else(|_| "{}".to_string());
                    let evt = Event::default().event("job").data(json);
                    return Some((Ok::<Event, Infallible>(evt), rx));
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => return None,
            }
        }
    });

    let combined = futures_util::StreamExt::chain(initial_stream, updates_stream);

    let sse = Sse::new(combined).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("ping"),
    );

    let mut resp = sse.into_response();
    resp.headers_mut()
        .insert(X_ACCEL_BUFFERING.clone(), HeaderValue::from_static("no"));
    resp.headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    Ok(resp)
}

pub async fn issue_download_ticket(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<TicketResponse>, AppError> {
    state.auth.verify_headers(&headers)?;
    let job = state.jobs.get(&id)?;
    if job.rel_file_path.is_none() {
        return Err(AppError::new(
            ErrorCode::Conflict,
            "Job does not have a completed file ready for download",
        ));
    }

    let (ticket, ttl, uses) = state
        .tickets
        .issue(TicketScope::JobFile { job_id: id.clone() });
    let url = format!("/api/jobs/{id}/file?ticket={ticket}");
    Ok(Json(TicketResponse {
        ticket,
        expires_in_secs: ttl,
        remaining_uses: uses,
        url,
    }))
}

pub async fn head_job_file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<FileTicketQuery>,
) -> Result<Response, AppError> {
    serve_job_file_inner(state, headers, id, query, true).await
}

pub async fn get_job_file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<FileTicketQuery>,
) -> Result<Response, AppError> {
    serve_job_file_inner(state, headers, id, query, false).await
}

async fn serve_job_file_inner(
    state: AppState,
    headers: HeaderMap,
    id: String,
    query: FileTicketQuery,
    head_only: bool,
) -> Result<Response, AppError> {
    // Authenticate using short-lived ticket query param (preferred for browser downloads)
    // OR standard header auth (never accepting the master token in `?token=`).
    let provided_ticket = query.ticket.as_deref().or(query.token.as_deref());
    if let Some(ticket) = provided_ticket {
        state.tickets.consume_job_file(ticket, &id)?;
    } else {
        state.auth.verify_headers(&headers)?;
    }

    let job = state.jobs.get(&id)?;
    let rel = job.rel_file_path.as_deref().ok_or_else(|| {
        AppError::new(
            ErrorCode::Conflict,
            "Job file is not yet available for download",
        )
    })?;

    let full_path = resolve_under_dir(&state.config.download_dir, std::path::Path::new(rel))?;
    let meta = tokio::fs::metadata(&full_path).await.map_err(|_| {
        AppError::new(
            ErrorCode::JobNotFound,
            "Downloaded file no longer exists on disk",
        )
    })?;
    let total_len = meta.len();

    let filename = job
        .filename
        .clone()
        .or_else(|| {
            full_path
                .file_name()
                .and_then(|s| s.to_str())
                .map(ToString::to_string)
        })
        .unwrap_or_else(|| "download.mp4".to_string());
    let content_type = job
        .content_type
        .clone()
        .unwrap_or_else(|| "application/octet-stream".to_string());
    let disposition = content_disposition_attachment(&filename);

    let range_header = headers.get(RANGE).and_then(|v| v.to_str().ok());
    let parsed_range = match range_header {
        Some(rh) => match parse_http_range(rh, total_len) {
            Ok(opt) => opt,
            Err(_) => {
                let mut resp = StatusCode::RANGE_NOT_SATISFIABLE.into_response();
                if let Ok(v) = HeaderValue::from_str(&format!("bytes */{total_len}")) {
                    resp.headers_mut().insert(CONTENT_RANGE, v);
                }
                resp.headers_mut()
                    .insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
                return Ok(resp);
            }
        },
        None => None,
    };

    let (status, start, len, content_range) = match parsed_range {
        Some((s, e)) => (
            StatusCode::PARTIAL_CONTENT,
            s,
            e - s + 1,
            Some(format!("bytes {s}-{e}/{total_len}")),
        ),
        None => (StatusCode::OK, 0, total_len, None),
    };

    let body = if head_only {
        Body::empty()
    } else {
        let mut file = tokio::fs::File::open(&full_path).await.map_err(|e| {
            AppError::new(
                ErrorCode::InternalError,
                format!("Failed to open file: {e}"),
            )
        })?;
        if start > 0 {
            file.seek(SeekFrom::Start(start)).await.map_err(|e| {
                AppError::new(
                    ErrorCode::InternalError,
                    format!("Failed to seek file: {e}"),
                )
            })?;
        }
        let limited = file.take(len);
        Body::from_stream(ReaderStream::with_capacity(limited, 64 * 1024))
    };

    let mut resp = Response::new(body);
    *resp.status_mut() = status;
    let h = resp.headers_mut();
    h.insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    h.insert(X_ACCEL_BUFFERING.clone(), HeaderValue::from_static("no"));
    if let Ok(v) = HeaderValue::from_str(&content_type) {
        h.insert(CONTENT_TYPE, v);
    }
    if let Ok(v) = HeaderValue::from_str(&disposition) {
        h.insert(CONTENT_DISPOSITION, v);
    }
    if let Ok(v) = HeaderValue::from_str(&len.to_string()) {
        h.insert(CONTENT_LENGTH, v);
    }
    if let Some(cr) = content_range {
        if let Ok(v) = HeaderValue::from_str(&cr) {
            h.insert(CONTENT_RANGE, v);
        }
    }
    h.insert(CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    Ok(resp)
}
