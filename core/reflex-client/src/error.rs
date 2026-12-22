//! Unified error type exposed across Rust, UniFFI (Swift/Kotlin), and WASM.

use thiserror::Error;

#[derive(Debug, Clone, Error)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Error))]
pub enum ReflexClientError {
    #[error("invalid configuration: {detail}")]
    InvalidConfig { detail: String },
    #[error("authentication or origin rejected: {detail}")]
    Unauthorized { detail: String },
    #[error("network request failed: {detail}")]
    Network { detail: String },
    #[error("websocket error: {detail}")]
    WebSocket { detail: String },
    #[error("protocol decode error: {detail}")]
    Protocol { detail: String },
    #[error("daemon returned error: {detail}")]
    Daemon { detail: String },
    #[error("session is closed")]
    Closed,
}

pub type ClientResult<T> = Result<T, ReflexClientError>;
