use crate::auth::{AuthManager, TicketStore};
use crate::config::Config;
use crate::engine::MediaEngine;
use crate::error::AppError;
use crate::jobs::JobManager;
use crate::ratelimit::RateLimiter;
use crate::ssrf::build_safe_client;
use reqwest::Client;
use std::sync::Arc;
use std::time::Duration;

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<Config>,
    pub auth: Arc<AuthManager>,
    pub tickets: Arc<TicketStore>,
    pub rate_limiter: Arc<RateLimiter>,
    pub engine: Arc<dyn MediaEngine>,
    pub jobs: Arc<JobManager>,
    pub http_client: Client,
}

impl AppState {
    pub fn new(config: Config, engine: Arc<dyn MediaEngine>) -> Result<Self, AppError> {
        let config = Arc::new(config);
        let auth = Arc::new(AuthManager::init(&config)?);
        let tickets = Arc::new(TicketStore::new());
        let rate_limiter = Arc::new(RateLimiter::new(config.rate_limit_per_min));
        let jobs = Arc::new(JobManager::new(Arc::clone(&config), Arc::clone(&engine))?);
        let http_client = build_safe_client(config.allow_local_urls, Some(Duration::from_secs(30)));

        Ok(Self {
            config,
            auth,
            tickets,
            rate_limiter,
            engine,
            jobs,
            http_client,
        })
    }
}
