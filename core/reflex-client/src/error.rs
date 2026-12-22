//! Unified error type exposed across Rust, UniFFI (Swift/Kotlin), and WASM.

use thiserror::Error;

#[derive(Debug, Clone, Error)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Error))]
pub enum ReflexClientError {
    #[error("invalid configuration: {message}")]
    InvalidConfig { message: String },
    #[error("authentication or origin rejected: {message}")]
    Unauthorized { message: String },
    #[error("network request failed: {message}")]
    Network { message: String },
    #[error("websocket error: {message}")]
    WebSocket { message: String },
    #[error("protocol decode error: {message}")]
    Protocol { message: String },
    #[error("daemon returned error: {message}")]
    Daemon { message: String },
    #[error("session is closed")]
    Closed,
}

pub type ClientResult<T> = Result<T, ReflexClientError>;
