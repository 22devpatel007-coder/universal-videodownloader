use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;
use std::sync::Arc;
use tower::ServiceExt;
use uvd_backend::{build_router, AppState, Config, MockMediaEngine};

const TEST_CLOUD_TOKEN: &str = "0123456789abcdef0123456789abcdef";

fn test_state(
    mode: &str,
    static_dir: Option<String>,
    payload: Vec<u8>,
) -> (AppState, tempfile::TempDir) {
    test_state_with_opts(mode, static_dir, payload, None, None)
}

fn test_state_with_opts(
    mode: &str,
    static_dir: Option<String>,
    payload: Vec<u8>,
    companion_token: Option<&str>,
    allowed_hosts: Option<&str>,
) -> (AppState, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");
    let dl_dir = dir.path().join("downloads");
    let cfg = Config::from_lookup(|k| match k {
        "MODE" => Some(mode.to_string()),
        "STATE_DIR" => Some(state_dir.to_string_lossy().into_owned()),
        "DOWNLOAD_DIR" => Some(dl_dir.to_string_lossy().into_owned()),
        "STATIC_DIR" => static_dir.clone(),
        "REQUIRE_PAIRING" => Some("true".to_string()),
        "ALLOWED_ORIGINS" => Some("https://app.example.com".to_string()),
        "COMPANION_TOKEN" => companion_token.map(ToString::to_string),
        "ALLOWED_HOSTS" => allowed_hosts.map(ToString::to_string),
        _ => None,
    })
    .unwrap();
    let engine = Arc::new(MockMediaEngine::new().with_payload(payload));
    (AppState::new(cfg, engine).unwrap(), dir)
}

async fn json_body(resp: axum::response::Response) -> Value {
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn health_and_security_headers() {
    let (state, _dir) = test_state("local", None, b"hello".to_vec());
    let app = build_router(state);

    let resp = app
        .oneshot(Request::get("/api/health").body(Body::empty()).unwrap())
        .await
        .unwrap();

    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers().get("x-content-type-options").unwrap(),
        "nosniff"
    );
    assert_eq!(
        resp.headers().get("referrer-policy").unwrap(),
        "no-referrer"
    );
    assert_eq!(resp.headers().get("x-frame-options").unwrap(), "DENY");
    assert!(resp.headers().get("x-request-id").is_some());

    let body = json_body(resp).await;
    assert_eq!(body["status"], "ok");
    assert_eq!(body["mode"], "local");
}

#[tokio::test]
async fn cors_and_pna_preflight_in_local_mode() {
    let (state, _dir) = test_state("local", None, b"hello".to_vec());
    let app = build_router(state);

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::OPTIONS)
                .uri("/api/health")
                .header(header::ORIGIN, "https://app.example.com")
                .header("access-control-request-private-network", "true")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(resp.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        resp.headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .unwrap(),
        "https://app.example.com"
    );
    assert_eq!(
        resp.headers()
            .get("access-control-allow-private-network")
            .unwrap(),
        "true"
    );

    let bad = app
        .oneshot(
            Request::builder()
                .method(Method::OPTIONS)
                .uri("/api/health")
                .header(header::ORIGIN, "https://evil.example")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn host_header_validation_returns_421() {
    let (state, _dir) = test_state_with_opts(
        "local",
        None,
        b"hello".to_vec(),
        None,
        Some("127.0.0.1,localhost"),
    );
    let app = build_router(state);

    // Allowed host passes
    let ok = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/health")
                .header(header::HOST, "localhost:8787")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ok.status(), StatusCode::OK);

    // Disallowed host returns 421 Misdirected Request
    let evil = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/health")
                .header(header::HOST, "rebind.attacker.example")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(evil.status(), StatusCode::MISDIRECTED_REQUEST);

    // Missing Host header returns 421 Misdirected Request
    let missing = app
        .clone()
        .oneshot(Request::get("/api/health").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::MISDIRECTED_REQUEST);

    // Non-UTF-8 Host header returns 421 Misdirected Request
    let bad_utf8 = app
        .oneshot(
            Request::builder()
                .uri("/api/health")
                .header(
                    header::HOST,
                    axum::http::HeaderValue::from_bytes(&[0xff, 0xfe]).unwrap(),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_utf8.status(), StatusCode::MISDIRECTED_REQUEST);
}

#[tokio::test]
async fn pair_disabled_in_cloud_ssrf_and_cloud_cookies_guard() {
    let (state, _dir) = test_state_with_opts(
        "cloud",
        None,
        b"hello".to_vec(),
        Some(TEST_CLOUD_TOKEN),
        None,
    );
    assert!(
        state.auth.current_pairing_code().is_none(),
        "cloud mode must not generate a pairing code"
    );
    assert_eq!(
        state.auth.pair_with_code("000000").unwrap_err().code,
        uvd_backend::ErrorCode::NotFound
    );
    let app = build_router(state);

    // POST /api/pair returns 404 NOT_FOUND in cloud mode (even with empty body)
    let pair_empty = app
        .clone()
        .oneshot(Request::post("/api/pair").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(pair_empty.status(), StatusCode::NOT_FOUND);
    assert_eq!(json_body(pair_empty).await["error"]["code"], "NOT_FOUND");

    let pair_resp = app
        .clone()
        .oneshot(
            Request::post("/api/pair")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "code": "123456" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pair_resp.status(), StatusCode::NOT_FOUND);
    assert_eq!(json_body(pair_resp).await["error"]["code"], "NOT_FOUND");

    let token = TEST_CLOUD_TOKEN.to_string();

    // Unauthenticated probe rejected
    let unauth = app
        .clone()
        .oneshot(
            Request::post("/api/probe")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "url": "https://example.com/v" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    // SSRF target rejected
    let ssrf = app
        .clone()
        .oneshot(
            Request::post("/api/probe")
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-companion-token", &token)
                .body(Body::from(
                    serde_json::json!({ "url": "http://169.254.169.254/latest/meta-data/" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ssrf.status(), StatusCode::FORBIDDEN);
    assert_eq!(json_body(ssrf).await["error"]["code"], "SSRF_BLOCKED");

    // Cookies rejected in cloud mode
    let cookies = app
        .oneshot(
            Request::post("/api/probe")
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::from(
                    serde_json::json!({
                        "url": "https://example.com/watch?v=1",
                        "cookies_txt": "# Netscape HTTP Cookie File\n"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cookies.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        json_body(cookies).await["error"]["code"],
        "COOKIES_DISABLED_IN_CLOUD"
    );
}

#[tokio::test]
async fn job_lifecycle_idempotency_ticket_and_range_serving() {
    let payload = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ".to_vec();
    let (state, dir) = test_state("local", None, payload.clone());
    let code = state
        .auth
        .current_pairing_code()
        .expect("local mode generates pairing code");
    let app = build_router(state);

    let pair_resp = app
        .clone()
        .oneshot(
            Request::post("/api/pair")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "code": code }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let token = json_body(pair_resp).await["token"]
        .as_str()
        .unwrap()
        .to_string();

    // Create job with Idempotency-Key
    let create1 = app
        .clone()
        .oneshot(
            Request::post("/api/jobs")
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-companion-token", &token)
                .header("idempotency-key", "idem-123")
                .body(Body::from(
                    serde_json::json!({
                        "url": "https://example.com/video",
                        "title": "Demo Clip",
                        "format_id": "18"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create1.status(), StatusCode::CREATED);
    let job_id = json_body(create1).await["id"].as_str().unwrap().to_string();

    // Duplicate Idempotency-Key returns same job ID
    let create2 = app
        .clone()
        .oneshot(
            Request::post("/api/jobs")
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-companion-token", &token)
                .header("idempotency-key", "idem-123")
                .body(Body::from(
                    serde_json::json!({ "url": "https://example.com/video" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(json_body(create2).await["id"].as_str().unwrap(), job_id);

    // Wait briefly for MockMediaEngine to finish
    let mut completed_body = None;
    for _ in 0..50 {
        let get_resp = app
            .clone()
            .oneshot(
                Request::get(format!("/api/jobs/{job_id}"))
                    .header("x-companion-token", &token)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let body = json_body(get_resp).await;
        if body["status"] == "completed" {
            completed_body = Some(body);
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let completed_body = completed_body.expect("job did not reach completed state");
    assert!(
        completed_body.get("rel_file_path").is_none(),
        "public JobRecord JSON must not expose rel_file_path"
    );

    // Confirm jobs.json persisted rel_file_path for restart reload
    let persisted = std::fs::read_to_string(dir.path().join("state/jobs.json")).unwrap();
    let persisted_val: Value = serde_json::from_str(&persisted).unwrap();
    assert!(
        persisted_val[0].get("rel_file_path").is_some(),
        "jobs.json must still persist rel_file_path"
    );

    // Master token MUST NOT work in `?token=` or `?ticket=` query param
    let master_in_query = app
        .clone()
        .oneshot(
            Request::get(format!("/api/jobs/{job_id}/file?token={token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(master_in_query.status(), StatusCode::UNAUTHORIZED);

    let master_in_ticket = app
        .clone()
        .oneshot(
            Request::get(format!("/api/jobs/{job_id}/file?ticket={token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(master_in_ticket.status(), StatusCode::UNAUTHORIZED);

    // Issue opaque short-lived ticket and verify `?ticket=` URL format
    let ticket_resp = app
        .clone()
        .oneshot(
            Request::post(format!("/api/jobs/{job_id}/download-ticket"))
                .header("x-companion-token", &token)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ticket_resp.status(), StatusCode::OK);
    let ticket_json = json_body(ticket_resp).await;
    let ticket = ticket_json["ticket"].as_str().unwrap().to_string();
    assert_eq!(
        ticket_json["url"].as_str().unwrap(),
        format!("/api/jobs/{job_id}/file?ticket={ticket}")
    );

    // 200 full download via ?ticket=
    let full = app
        .clone()
        .oneshot(
            Request::get(format!("/api/jobs/{job_id}/file?ticket={ticket}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(full.status(), StatusCode::OK);
    let full_bytes = full.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(full_bytes.as_ref(), payload.as_slice());

    // 206 partial Range download via ?ticket=
    let partial = app
        .clone()
        .oneshot(
            Request::get(format!("/api/jobs/{job_id}/file?ticket={ticket}"))
                .header(header::RANGE, "bytes=0-9")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(partial.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        partial.headers().get(header::CONTENT_RANGE).unwrap(),
        &format!("bytes 0-9/{}", payload.len())
    );
    let part_bytes = partial.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(part_bytes.as_ref(), &payload[0..10]);

    // 416 unsatisfiable Range (also verifies ?token= fallback still works for opaque tickets)
    let bad_range = app
        .clone()
        .oneshot(
            Request::get(format!("/api/jobs/{job_id}/file?token={ticket}"))
                .header(header::RANGE, "bytes=9999-")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_range.status(), StatusCode::RANGE_NOT_SATISFIABLE);

    // 4th use of ticket fails (max_uses = 3)
    let exhausted = app
        .oneshot(
            Request::get(format!("/api/jobs/{job_id}/file?ticket={ticket}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(exhausted.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn unknown_api_returns_json_404_not_found_even_with_static_dir() {
    let static_dir = tempfile::tempdir().unwrap();
    std::fs::write(static_dir.path().join("index.html"), "<html>SPA</html>").unwrap();
    let (state, _dir) = test_state(
        "local",
        Some(static_dir.path().to_string_lossy().into_owned()),
        b"hi".to_vec(),
    );
    let app = build_router(state);

    let resp = app
        .clone()
        .oneshot(
            Request::get("/api/nonexistent")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    let body = json_body(resp).await;
    assert_eq!(body["error"]["code"], "NOT_FOUND");

    let spa = app
        .oneshot(
            Request::get("/some/frontend/route")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(spa.status(), StatusCode::OK);
    let html = spa.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(html.as_ref(), b"<html>SPA</html>");
}
