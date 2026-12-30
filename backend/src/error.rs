use axum::http::header::{HeaderValue, RETRY_AFTER};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};

/// Canonical 22 structured domain/media error codes shared across API responses
/// and the `yt-dlp`/downloader classifier.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    InvalidUrl,
    UnsupportedUrl,
    SsrfBlocked,
    Unauthorized,
    RateLimited,
    CookiesDisabledInCloud,
    AuthRequired,
    MembersOnly,
    AgeRestricted,
    GeoBlocked,
    BotCheckRequired,
    DrmProtected,
    VideoUnavailable,
    LiveStreamUnsupported,
    FormatNotFound,
    FileTooLarge,
    InsufficientStorage,
    UpstreamTimeout,
    UpstreamHttpError,
    FfmpegFailed,
    EngineUnavailable,
    ExtractorFailed,

    // Additional API/transport error codes
    InvalidRequest,
    NotFound,
    JobNotFound,
    JobCancelled,
    Conflict,
    InvalidTicket,
    PairingLocked,
    RangeNotSatisfiable,
    InternalError,
}

/// The exact 22 classified media/engine error codes.
pub const CLASSIFIED_ERROR_CODES: [ErrorCode; 22] = [
    ErrorCode::InvalidUrl,
    ErrorCode::UnsupportedUrl,
    ErrorCode::SsrfBlocked,
    ErrorCode::Unauthorized,
    ErrorCode::RateLimited,
    ErrorCode::CookiesDisabledInCloud,
    ErrorCode::AuthRequired,
    ErrorCode::MembersOnly,
    ErrorCode::AgeRestricted,
    ErrorCode::GeoBlocked,
    ErrorCode::BotCheckRequired,
    ErrorCode::DrmProtected,
    ErrorCode::VideoUnavailable,
    ErrorCode::LiveStreamUnsupported,
    ErrorCode::FormatNotFound,
    ErrorCode::FileTooLarge,
    ErrorCode::InsufficientStorage,
    ErrorCode::UpstreamTimeout,
    ErrorCode::UpstreamHttpError,
    ErrorCode::FfmpegFailed,
    ErrorCode::EngineUnavailable,
    ErrorCode::ExtractorFailed,
];

impl ErrorCode {
    pub fn as_str(&self) -> &'static str {
        match self {
            ErrorCode::InvalidUrl => "INVALID_URL",
            ErrorCode::UnsupportedUrl => "UNSUPPORTED_URL",
            ErrorCode::SsrfBlocked => "SSRF_BLOCKED",
            ErrorCode::Unauthorized => "UNAUTHORIZED",
            ErrorCode::RateLimited => "RATE_LIMITED",
            ErrorCode::CookiesDisabledInCloud => "COOKIES_DISABLED_IN_CLOUD",
            ErrorCode::AuthRequired => "AUTH_REQUIRED",
            ErrorCode::MembersOnly => "MEMBERS_ONLY",
            ErrorCode::AgeRestricted => "AGE_RESTRICTED",
            ErrorCode::GeoBlocked => "GEO_BLOCKED",
            ErrorCode::BotCheckRequired => "BOT_CHECK_REQUIRED",
            ErrorCode::DrmProtected => "DRM_PROTECTED",
            ErrorCode::VideoUnavailable => "VIDEO_UNAVAILABLE",
            ErrorCode::LiveStreamUnsupported => "LIVE_STREAM_UNSUPPORTED",
            ErrorCode::FormatNotFound => "FORMAT_NOT_FOUND",
            ErrorCode::FileTooLarge => "FILE_TOO_LARGE",
            ErrorCode::InsufficientStorage => "INSUFFICIENT_STORAGE",
            ErrorCode::UpstreamTimeout => "UPSTREAM_TIMEOUT",
            ErrorCode::UpstreamHttpError => "UPSTREAM_HTTP_ERROR",
            ErrorCode::FfmpegFailed => "FFMPEG_FAILED",
            ErrorCode::EngineUnavailable => "ENGINE_UNAVAILABLE",
            ErrorCode::ExtractorFailed => "EXTRACTOR_FAILED",
            ErrorCode::InvalidRequest => "INVALID_REQUEST",
            ErrorCode::NotFound => "NOT_FOUND",
            ErrorCode::JobNotFound => "JOB_NOT_FOUND",
            ErrorCode::JobCancelled => "JOB_CANCELLED",
            ErrorCode::Conflict => "CONFLICT",
            ErrorCode::InvalidTicket => "INVALID_TICKET",
            ErrorCode::PairingLocked => "PAIRING_LOCKED",
            ErrorCode::RangeNotSatisfiable => "RANGE_NOT_SATISFIABLE",
            ErrorCode::InternalError => "INTERNAL_ERROR",
        }
    }

    pub fn http_status(&self) -> StatusCode {
        match self {
            ErrorCode::InvalidUrl | ErrorCode::UnsupportedUrl | ErrorCode::InvalidRequest => {
                StatusCode::BAD_REQUEST
            }
            ErrorCode::SsrfBlocked
            | ErrorCode::CookiesDisabledInCloud
            | ErrorCode::MembersOnly
            | ErrorCode::AgeRestricted
            | ErrorCode::DrmProtected => StatusCode::FORBIDDEN,
            ErrorCode::GeoBlocked => StatusCode::UNAVAILABLE_FOR_LEGAL_REASONS,
            ErrorCode::Unauthorized | ErrorCode::InvalidTicket | ErrorCode::AuthRequired => {
                StatusCode::UNAUTHORIZED
            }
            ErrorCode::RateLimited | ErrorCode::PairingLocked | ErrorCode::BotCheckRequired => {
                StatusCode::TOO_MANY_REQUESTS
            }
            ErrorCode::VideoUnavailable
            | ErrorCode::FormatNotFound
            | ErrorCode::NotFound
            | ErrorCode::JobNotFound => StatusCode::NOT_FOUND,
            ErrorCode::LiveStreamUnsupported => StatusCode::UNPROCESSABLE_ENTITY,
            ErrorCode::FileTooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            ErrorCode::InsufficientStorage => StatusCode::INSUFFICIENT_STORAGE,
            ErrorCode::UpstreamTimeout => StatusCode::GATEWAY_TIMEOUT,
            ErrorCode::UpstreamHttpError => StatusCode::BAD_GATEWAY,
            ErrorCode::EngineUnavailable => StatusCode::SERVICE_UNAVAILABLE,
            ErrorCode::JobCancelled | ErrorCode::Conflict => StatusCode::CONFLICT,
            ErrorCode::RangeNotSatisfiable => StatusCode::RANGE_NOT_SATISFIABLE,
            ErrorCode::FfmpegFailed | ErrorCode::ExtractorFailed | ErrorCode::InternalError => {
                StatusCode::INTERNAL_SERVER_ERROR
            }
        }
    }

    pub fn retryable(&self) -> bool {
        matches!(
            self,
            ErrorCode::RateLimited
                | ErrorCode::UpstreamTimeout
                | ErrorCode::UpstreamHttpError
                | ErrorCode::EngineUnavailable
                | ErrorCode::PairingLocked
        )
    }

    pub fn default_hint(&self) -> &'static str {
        match self {
            ErrorCode::InvalidUrl => "Check the URL and ensure it starts with http:// or https://.",
            ErrorCode::UnsupportedUrl => {
                "This site or URL format is not supported by the media engine."
            }
            ErrorCode::SsrfBlocked => {
                "Private, loopback, link-local, and metadata addresses are blocked."
            }
            ErrorCode::Unauthorized => {
                "Provide a valid companion token or pair with the local backend."
            }
            ErrorCode::RateLimited => "Too many requests. Wait briefly before retrying.",
            ErrorCode::CookiesDisabledInCloud => {
                "Browser cookies are disabled in cloud mode for security."
            }
            ErrorCode::AuthRequired => {
                "This media requires sign-in. In local mode you may supply cookies."
            }
            ErrorCode::MembersOnly => {
                "This content is restricted to channel members or subscribers."
            }
            ErrorCode::AgeRestricted => {
                "This content is age-restricted and may require local cookies."
            }
            ErrorCode::GeoBlocked => "This content is not available in the server's region.",
            ErrorCode::BotCheckRequired => {
                "The upstream site triggered an anti-bot verification check."
            }
            ErrorCode::DrmProtected => "DRM-protected streams cannot be downloaded.",
            ErrorCode::VideoUnavailable => {
                "The media was removed, made private, or is unavailable."
            }
            ErrorCode::LiveStreamUnsupported => {
                "Active live streams are not supported for finite download."
            }
            ErrorCode::FormatNotFound => "The requested format_id is not available for this media.",
            ErrorCode::FileTooLarge => "The file exceeds the configured MAX_FILE_BYTES limit.",
            ErrorCode::InsufficientStorage => {
                "Not enough free disk space in the download directory."
            }
            ErrorCode::UpstreamTimeout => "The upstream server timed out. Retry later.",
            ErrorCode::UpstreamHttpError => "The upstream server returned an error response.",
            ErrorCode::FfmpegFailed => "Media remuxing or post-processing failed.",
            ErrorCode::EngineUnavailable => "The media engine binary is missing or unavailable.",
            ErrorCode::ExtractorFailed => {
                "Failed to extract media information from the target URL."
            }
            ErrorCode::InvalidRequest => "The request payload or parameters are invalid.",
            ErrorCode::NotFound => "The requested resource or endpoint was not found.",
            ErrorCode::JobNotFound => "No job exists with the specified ID.",
            ErrorCode::JobCancelled => "The job was cancelled.",
            ErrorCode::Conflict => "The requested action conflicts with the job's current state.",
            ErrorCode::InvalidTicket => "The download ticket is invalid, expired, or exhausted.",
            ErrorCode::PairingLocked => "Too many failed pairing attempts. Try again later.",
            ErrorCode::RangeNotSatisfiable => "Requested byte range is outside the file bounds.",
            ErrorCode::InternalError => "An unexpected internal error occurred.",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ErrorBody {
    pub code: ErrorCode,
    pub message: String,
    pub retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after_secs: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ErrorEnvelope {
    pub error: ErrorBody,
}

#[derive(Debug, Clone)]
pub struct AppError {
    pub code: ErrorCode,
    pub message: String,
    pub retry_after_secs: Option<u64>,
    pub hint: Option<String>,
    pub status_override: Option<StatusCode>,
}

impl AppError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            retry_after_secs: None,
            hint: Some(code.default_hint().to_string()),
            status_override: None,
        }
    }

    pub fn with_retry_after(mut self, secs: u64) -> Self {
        self.retry_after_secs = Some(secs);
        self
    }

    pub fn with_hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }

    pub fn with_status(mut self, status: StatusCode) -> Self {
        self.status_override = Some(status);
        self
    }

    pub fn status(&self) -> StatusCode {
        self.status_override
            .unwrap_or_else(|| self.code.http_status())
    }

    pub fn to_body(&self) -> ErrorBody {
        ErrorBody {
            code: self.code,
            message: self.message.clone(),
            retryable: self.code.retryable(),
            hint: self.hint.clone(),
            retry_after_secs: self.retry_after_secs,
        }
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code.as_str(), self.message)
    }
}

impl std::error::Error for AppError {}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let status = self.status();
        let retry_after = self.retry_after_secs;
        let envelope = ErrorEnvelope {
            error: self.to_body(),
        };
        let mut resp = (status, Json(envelope)).into_response();
        if let Some(secs) = retry_after {
            if let Ok(val) = HeaderValue::from_str(&secs.to_string()) {
                resp.headers_mut().insert(RETRY_AFTER, val);
            }
        }
        resp
    }
}
