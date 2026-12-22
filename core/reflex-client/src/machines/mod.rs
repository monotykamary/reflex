//! Formally verified `gdp-wired` stateful machines governing every critical
//! Reflex client invariant. Each machine executes directly at runtime and is
//! verified in `cargo test` with `proven && checked`, zero `assumes`, hygiene
//! audit, and broken-variant refutation tests.

pub mod connection_lifecycle;
pub mod feed_inbox;
pub mod keyboard_modifiers;
pub mod optimistic_echo;
pub mod remote_control;
pub mod terminal_ownership;

pub use connection_lifecycle::{ConnEvent, ConnectionLifecycle, ConnectionLifecycleInput, ConnectionLifecycleParams};
pub use feed_inbox::{
    FeedEvent, FeedOrder, FeedOrderInput, FeedPriority, FeedPriorityInput, FeedThreadLaw,
    FeedThreadLawInput, FeedThreadLawParams,
};
pub use keyboard_modifiers::{
    KeyboardModifiers, KeyboardModifiersInput, KeyboardModifiersParams, ModEvent,
};
pub use optimistic_echo::{
    EchoGate, EchoGateInput, EchoOp, OptimisticEchoLaw, OptimisticEchoLawInput,
    OptimisticEchoLawParams,
};
pub use remote_control::{
    ControlEvent, RemoteControlMode, RemoteControlModeInput, RemoteControlModeParams,
};
pub use terminal_ownership::{
    OwnershipEvent, TerminalOwnership, TerminalOwnershipInput, TerminalOwnershipParams,
};
