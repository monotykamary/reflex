//! Reflex Option A — Formally Verified Thick Rust Client Core.
//!
//! Powered by zero-solver-trust `gdp-wired` formal proofs (`machines`), pure-Rust
//! `vt100` screen snapshots + unified `OptimisticEchoEngine`, Nimvo-inspired virtual
//! keyboard & gesture/posture controllers, canonical Meniscus design tokens,
//! pure-Rust TLS networking (`reqwest` + `tokio-tungstenite`), and cross-platform
//! UniFFI (Swift XCFramework + Kotlin Android) & optional WebAssembly bindings.

#[cfg(feature = "uniffi")]
uniffi::setup_scaffolding!();

pub use reflex_wire as wire;

pub mod design;
pub mod echo;
pub mod error;
pub mod feed;
pub mod keyboard;
pub mod machines;
pub mod remote_control;
pub mod terminal;

#[cfg(feature = "native-net")]
pub mod client;

#[cfg(feature = "uniffi")]
pub mod uniffi_api;

#[cfg(feature = "wasm")]
pub mod wasm_api;
