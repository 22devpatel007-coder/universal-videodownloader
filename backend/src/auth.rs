use crate::config::Config;
use crate::error::{AppError, ErrorCode};
use crate::util::{atomic_write, constant_time_eq, ensure_private_dir, hex_encode};
use axum::http::header::AUTHORIZATION;
use axum::http::HeaderMap;
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const HEADER_COMPANION_TOKEN: &str = "x-companion-token";
pub const PAIRING_MAX_ATTEMPTS: u32 = 5;
pub const PAIRING_LOCKOUT_SECS: u64 = 60;
pub const TICKET_TTL_SECS: u64 = 60;
pub const TICKET_MAX_USES: u32 = 3;

struct PairingState {
    code: Option<String>,
    failed_attempts: u32,
    locked_until: Option<Instant>,
}

pub struct AuthManager {
    master_token: String,
    require_pairing: bool,
    is_cloud: bool,
    pairing: Mutex<PairingState>,
}

impl AuthManager {
    pub fn init(config: &Config) -> Result<Self, AppError> {
        let master_token = match &config.companion_token {
            Some(tok) => tok.clone(),
            None => load_or_create_token(&config.state_dir)?,
        };

        let is_cloud = config.mode.is_cloud();
        let code = if is_cloud {
            None
        } else {
            Some(generate_pairing_code())
        };
        Ok(Self {
            master_token,
            require_pairing: config.require_pairing,
            is_cloud,
            pairing: Mutex::new(PairingState {
                code,
                failed_attempts: 0,
                locked_until: None,
            }),
        })
    }

    pub fn require_pairing(&self) -> bool {
        self.require_pairing
    }

    /// Returns the ephemeral 6-digit pairing code in local mode, or `None` in cloud mode.
    pub fn current_pairing_code(&self) -> Option<String> {
        let guard = self.pairing.lock().unwrap_or_else(|e| e.into_inner());
        guard.code.clone()
    }

    /// Verifies the master token strictly from `X-Companion-Token` or `Authorization: Bearer <token>`.
    /// Query-string tokens are NEVER accepted for the master token.
    pub fn verify_headers(&self, headers: &HeaderMap) -> Result<(), AppError> {
        if !self.require_pairing {
            return Ok(());
        }

        let supplied = extract_header_token(headers).ok_or_else(|| {
            AppError::new(
                ErrorCode::Unauthorized,
                "Missing companion token (provide X-Companion-Token or Authorization: Bearer <token>)",
            )
        })?;

        if constant_time_eq(supplied.as_bytes(), self.master_token.as_bytes()) {
            Ok(())
        } else {
            Err(AppError::new(
                ErrorCode::Unauthorized,
                "Invalid companion token",
            ))
        }
    }

    /// Checks whether the caller's headers present a valid master token without failing.
    pub fn is_paired_request(&self, headers: &HeaderMap) -> bool {
        if !self.require_pairing {
            return true;
        }
        match extract_header_token(headers) {
            Some(tok) => constant_time_eq(tok.as_bytes(), self.master_token.as_bytes()),
            None => false,
        }
    }

    /// Exchanges the ephemeral 6-digit pairing code for the persistent companion token.
    /// Enforces a 5-attempt lockout for 60 seconds. Disabled in cloud mode.
    pub fn pair_with_code(&self, candidate: &str) -> Result<String, AppError> {
        if self.is_cloud {
            return Err(AppError::new(
                ErrorCode::NotFound,
                "Pairing is disabled in cloud mode",
            ));
        }

        let mut guard = self.pairing.lock().unwrap_or_else(|e| e.into_inner());
        let Some(expected_code) = guard.code.clone() else {
            return Err(AppError::new(
                ErrorCode::NotFound,
                "Pairing is disabled in cloud mode",
            ));
        };
        let now = Instant::now();

        if let Some(until) = guard.locked_until {
            if now < until {
                let remaining = (until - now).as_secs().max(1);
                return Err(AppError::new(
                    ErrorCode::PairingLocked,
                    format!("Pairing temporarily locked due to too many failed attempts; retry in {remaining}s"),
                )
                .with_retry_after(remaining));
            }
            guard.locked_until = None;
            guard.failed_attempts = 0;
        }

        let cleaned = candidate.trim();
        if constant_time_eq(cleaned.as_bytes(), expected_code.as_bytes()) {
            guard.failed_attempts = 0;
            guard.locked_until = None;
            // Rotate the ephemeral pairing code after successful pairing.
            guard.code = Some(generate_pairing_code());
            Ok(self.master_token.clone())
        } else {
            guard.failed_attempts += 1;
            if guard.failed_attempts >= PAIRING_MAX_ATTEMPTS {
                guard.locked_until = Some(now + Duration::from_secs(PAIRING_LOCKOUT_SECS));
                return Err(AppError::new(
                    ErrorCode::PairingLocked,
                    "Too many failed pairing attempts; pairing locked for 60s",
                )
                .with_retry_after(PAIRING_LOCKOUT_SECS));
            }
            let remaining = PAIRING_MAX_ATTEMPTS - guard.failed_attempts;
            Err(AppError::new(
                ErrorCode::Unauthorized,
                format!("Invalid pairing code ({remaining} attempts remaining)"),
            ))
        }
    }

    pub fn is_locked(&self) -> Option<u64> {
        let guard = self.pairing.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        guard.locked_until.and_then(|until| {
            if now < until {
                Some((until - now).as_secs().max(1))
            } else {
                None
            }
        })
    }
}

fn extract_header_token(headers: &HeaderMap) -> Option<&str> {
    if let Some(val) = headers.get(HEADER_COMPANION_TOKEN) {
        if let Ok(s) = val.to_str() {
            let t = s.trim();
            if !t.is_empty() {
                return Some(t);
            }
        }
    }
    if let Some(val) = headers.get(AUTHORIZATION) {
        if let Ok(s) = val.to_str() {
            let s = s.trim();
            if let Some(rest) = s
                .strip_prefix("Bearer ")
                .or_else(|| s.strip_prefix("bearer "))
            {
                let t = rest.trim();
                if !t.is_empty() {
                    return Some(t);
                }
            }
        }
    }
    None
}

fn load_or_create_token(state_dir: &Path) -> Result<String, AppError> {
    ensure_private_dir(state_dir).map_err(|e| {
        AppError::new(
            ErrorCode::InternalError,
            format!("Failed to create STATE_DIR {}: {e}", state_dir.display()),
        )
    })?;

    let token_path = state_dir.join("pairing.token");
    if token_path.exists() {
        let existing = std::fs::read_to_string(&token_path).map_err(|e| {
            AppError::new(
                ErrorCode::InternalError,
                format!("Failed to read pairing token: {e}"),
            )
        })?;
        let trimmed = existing.trim().to_string();
        if trimmed.len() >= crate::config::MIN_COMPANION_TOKEN_LEN {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ =
                    std::fs::set_permissions(&token_path, std::fs::Permissions::from_mode(0o600));
            }
            return Ok(trimmed);
        }
    }

    let mut raw = [0u8; 32];
    rand::rng().fill_bytes(&mut raw);
    let token = hex_encode(&raw);

    atomic_write(&token_path, token.as_bytes(), true).map_err(|e| {
        AppError::new(
            ErrorCode::InternalError,
            format!("Failed to persist pairing token: {e}"),
        )
    })?;

    Ok(token)
}

fn generate_pairing_code() -> String {
    let mut bytes = [0u8; 4];
    rand::rng().fill_bytes(&mut bytes);
    let num = u32::from_be_bytes(bytes) % 1_000_000;
    format!("{num:06}")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TicketScope {
    JobFile {
        job_id: String,
    },
    DirectStream {
        url: String,
        filename: String,
        content_type: Option<String>,
    },
}

struct TicketEntry {
    scope: TicketScope,
    expires_at: Instant,
    remaining_uses: u32,
}

/// Short-lived opaque download ticket store storing only `SHA-256(ticket)`.
/// Default lifetime: 60s, max uses: 3 (supports browser Range probes / retries).
pub struct TicketStore {
    entries: Mutex<HashMap<[u8; 32], TicketEntry>>,
}

impl TicketStore {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
        }
    }

    pub fn issue(&self, scope: TicketScope) -> (String, u64, u32) {
        let mut raw = [0u8; 32];
        rand::rng().fill_bytes(&mut raw);
        let ticket = hex_encode(&raw);
        let digest = hash_ticket(&ticket);

        let now = Instant::now();
        let mut map = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|_, v| v.expires_at > now && v.remaining_uses > 0);
        map.insert(
            digest,
            TicketEntry {
                scope,
                expires_at: now + Duration::from_secs(TICKET_TTL_SECS),
                remaining_uses: TICKET_MAX_USES,
            },
        );
        (ticket, TICKET_TTL_SECS, TICKET_MAX_USES)
    }

    pub fn consume_job_file(&self, ticket: &str, job_id: &str) -> Result<(), AppError> {
        let scope = self.consume_inner(ticket)?;
        match scope {
            TicketScope::JobFile { job_id: scoped_id } if scoped_id == job_id => Ok(()),
            _ => Err(AppError::new(
                ErrorCode::InvalidTicket,
                "Download ticket is not valid for this job",
            )),
        }
    }

    pub fn consume_direct(
        &self,
        ticket: &str,
    ) -> Result<(String, String, Option<String>), AppError> {
        let scope = self.consume_inner(ticket)?;
        match scope {
            TicketScope::DirectStream {
                url,
                filename,
                content_type,
            } => Ok((url, filename, content_type)),
            _ => Err(AppError::new(
                ErrorCode::InvalidTicket,
                "Ticket is not valid for direct streaming",
            )),
        }
    }

    fn consume_inner(&self, ticket: &str) -> Result<TicketScope, AppError> {
        let trimmed = ticket.trim();
        if trimmed.len() != 64 {
            return Err(AppError::new(
                ErrorCode::InvalidTicket,
                "Malformed download ticket",
            ));
        }

        let digest = hash_ticket(trimmed);
        let now = Instant::now();
        let mut map = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|_, v| v.expires_at > now && v.remaining_uses > 0);

        let Some(entry) = map.get_mut(&digest) else {
            return Err(AppError::new(
                ErrorCode::InvalidTicket,
                "Download ticket is invalid, expired, or exhausted",
            ));
        };

        let scope = entry.scope.clone();
        entry.remaining_uses -= 1;
        if entry.remaining_uses == 0 {
            map.remove(&digest);
        }
        Ok(scope)
    }
}

impl Default for TicketStore {
    fn default() -> Self {
        Self::new()
    }
}

fn hash_ticket(ticket: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(ticket.as_bytes());
    let out = hasher.finalize();
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&out);
    arr
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairing_lockout_after_five_failures() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = Config::from_lookup(|k| match k {
            "STATE_DIR" => Some(dir.path().to_string_lossy().into_owned()),
            _ => None,
        })
        .unwrap();
        let auth = AuthManager::init(&cfg).unwrap();

        for _ in 0..4 {
            let err = auth.pair_with_code("000000").unwrap_err();
            assert_eq!(err.code, ErrorCode::Unauthorized);
        }
        let err = auth.pair_with_code("000000").unwrap_err();
        assert_eq!(err.code, ErrorCode::PairingLocked);
        assert_eq!(err.retry_after_secs, Some(PAIRING_LOCKOUT_SECS));
    }

    #[test]
    fn tickets_expire_after_max_uses() {
        let store = TicketStore::new();
        let (ticket, ttl, uses) = store.issue(TicketScope::JobFile {
            job_id: "job-1".to_string(),
        });
        assert_eq!(ttl, 60);
        assert_eq!(uses, 3);
        assert!(store.consume_job_file(&ticket, "job-1").is_ok());
        assert!(store.consume_job_file(&ticket, "job-1").is_ok());
        assert!(store.consume_job_file(&ticket, "job-1").is_ok());
        assert!(store.consume_job_file(&ticket, "job-1").is_err());
    }
}
