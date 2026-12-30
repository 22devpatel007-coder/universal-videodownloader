use crate::error::{AppError, ErrorCode};
use crate::state::AppState;
use axum::extract::{Request, State};
use axum::http::header::{
    HeaderName, HeaderValue, ACCESS_CONTROL_ALLOW_CREDENTIALS, ACCESS_CONTROL_ALLOW_HEADERS,
    ACCESS_CONTROL_ALLOW_METHODS, ACCESS_CONTROL_ALLOW_ORIGIN, ACCESS_CONTROL_EXPOSE_HEADERS, HOST,
    ORIGIN, REFERRER_POLICY, VARY, X_CONTENT_TYPE_OPTIONS, X_FRAME_OPTIONS,
};
use axum::http::{Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

static ACCESS_CONTROL_REQUEST_PRIVATE_NETWORK: HeaderName =
    HeaderName::from_static("access-control-request-private-network");
static ACCESS_CONTROL_ALLOW_PRIVATE_NETWORK: HeaderName =
    HeaderName::from_static("access-control-allow-private-network");

/// Applies strict security headers, Host header validation (DNS rebinding protection),
/// and exact-origin CORS with Chrome PNA preflight support in local mode.
pub async fn security_and_cors_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    // DNS rebinding protection via ALLOWED_HOSTS
    if !state.config.allowed_hosts.is_empty() {
        let host_check = req
            .headers()
            .get(HOST)
            .and_then(|v| v.to_str().ok())
            .map(|h| (h, state.config.is_host_allowed(h)));
        match host_check {
            Some((_, true)) => {}
            Some((host_str, false)) => {
                let mut resp = AppError::new(
                    ErrorCode::SsrfBlocked,
                    format!("Host '{host_str}' is not in ALLOWED_HOSTS"),
                )
                .with_status(StatusCode::MISDIRECTED_REQUEST)
                .into_response();
                apply_security_headers(resp.headers_mut());
                return resp;
            }
            None => {
                let mut resp =
                    AppError::new(ErrorCode::SsrfBlocked, "Missing or invalid Host header")
                        .with_status(StatusCode::MISDIRECTED_REQUEST)
                        .into_response();
                apply_security_headers(resp.headers_mut());
                return resp;
            }
        }
    }

    let req_origin = req
        .headers()
        .get(ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let allowed_origin = req_origin
        .as_deref()
        .filter(|o| state.config.is_origin_allowed(o))
        .map(|s| s.to_string());

    let is_pna_preflight = req
        .headers()
        .get(&ACCESS_CONTROL_REQUEST_PRIVATE_NETWORK)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);

    // Handle CORS preflight OPTIONS directly.
    if req.method() == Method::OPTIONS {
        if req_origin.is_some() && allowed_origin.is_none() {
            let mut resp = StatusCode::FORBIDDEN.into_response();
            apply_security_headers(resp.headers_mut());
            resp.headers_mut()
                .insert(VARY, HeaderValue::from_static("Origin"));
            return resp;
        }
        let mut resp = StatusCode::NO_CONTENT.into_response();
        apply_security_headers(resp.headers_mut());
        if let Some(origin) = allowed_origin {
            apply_cors_headers(
                resp.headers_mut(),
                &origin,
                !state.config.mode.is_cloud() && is_pna_preflight,
            );
        }
        return resp;
    }

    let mut resp = next.run(req).await;
    apply_security_headers(resp.headers_mut());
    if let Some(origin) = allowed_origin {
        apply_cors_headers(resp.headers_mut(), &origin, false);
    } else {
        // Always include Vary: Origin to prevent cache poisoning across origins.
        append_vary_origin(resp.headers_mut());
    }
    resp
}

pub fn apply_security_headers(headers: &mut axum::http::HeaderMap) {
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
}

fn apply_cors_headers(headers: &mut axum::http::HeaderMap, origin: &str, allow_pna: bool) {
    if let Ok(val) = HeaderValue::from_str(origin) {
        headers.insert(ACCESS_CONTROL_ALLOW_ORIGIN, val);
    }
    append_vary_origin(headers);
    headers.insert(
        ACCESS_CONTROL_ALLOW_CREDENTIALS,
        HeaderValue::from_static("true"),
    );
    headers.insert(
        ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, PUT, DELETE, HEAD, OPTIONS"),
    );
    headers.insert(
        ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static(
            "Content-Type, Authorization, X-Companion-Token, Idempotency-Key, Range, Accept",
        ),
    );
    headers.insert(
        ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static(
            "Content-Range, Accept-Ranges, Content-Length, Content-Disposition, Retry-After, X-Request-Id",
        ),
    );
    if allow_pna {
        headers.insert(
            ACCESS_CONTROL_ALLOW_PRIVATE_NETWORK.clone(),
            HeaderValue::from_static("true"),
        );
    }
}

fn append_vary_origin(headers: &mut axum::http::HeaderMap) {
    match headers.get(VARY) {
        None => {
            headers.insert(VARY, HeaderValue::from_static("Origin"));
        }
        Some(existing) => {
            if let Ok(s) = existing.to_str() {
                if !s
                    .split(',')
                    .any(|part| part.trim().eq_ignore_ascii_case("origin"))
                {
                    if let Ok(new_val) = HeaderValue::from_str(&format!("{s}, Origin")) {
                        headers.insert(VARY, new_val);
                    }
                }
            }
        }
    }
}
