use std::net::SocketAddr;
use std::sync::Arc;
use tokio::net::TcpListener;
use tracing::{error, info};
use tracing_subscriber::EnvFilter;
use uvd_backend::{build_router, AppMode, AppState, Config, SubprocessMediaEngine};

#[tokio::main]
async fn main() {
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("uvd_backend=info,tower_http=info"));
    tracing_subscriber::fmt().with_env_filter(filter).init();

    let config = match Config::from_env() {
        Ok(c) => c,
        Err(e) => {
            error!(error = %e, "configuration error");
            std::process::exit(1);
        }
    };

    let bind_addr = config.bind_addr();
    let mode = config.mode;
    let engine = Arc::new(SubprocessMediaEngine::from_config(&config));
    let state = match AppState::new(config, engine) {
        Ok(s) => s,
        Err(e) => {
            error!(error = %e, "failed to initialize application state");
            std::process::exit(1);
        }
    };

    if mode == AppMode::Local && state.auth.require_pairing() {
        if let Some(code) = state.auth.current_pairing_code() {
            info!(
                pairing_code = %code,
                state_dir = %state.config.state_dir.display(),
                "Local companion pairing enabled (use this 6-digit code with POST /api/pair)"
            );
        }
    }

    let app = build_router(state);
    let listener = match TcpListener::bind(&bind_addr).await {
        Ok(l) => l,
        Err(e) => {
            error!(addr = %bind_addr, error = %e, "failed to bind TCP listener");
            std::process::exit(1);
        }
    };

    info!(addr = %bind_addr, mode = mode.as_str(), "uvd-backend listening");

    if let Err(e) = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await
    {
        error!(error = %e, "server error");
        std::process::exit(1);
    }
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        use tokio::signal::unix::{signal, SignalKind};
        if let Ok(mut sig) = signal(SignalKind::terminate()) {
            sig.recv().await;
        } else {
            std::future::pending::<()>().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    info!("shutdown signal received; stopping gracefully");
}
