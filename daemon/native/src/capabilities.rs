//! Harness capabilities exposed to the CLI, the daemon and generated clients.
//! A feed can open a session that cannot be moved between terminal windows.
pub const HARNESSES: &[&str] = &[
    "claude",
    "codex",
    "agy",
    "pi",
    "pi-fabric",
    "opencode",
    "amp",
    "grok",
];
pub const FEED_RESUME: &[&str] = HARNESSES;
pub const MOVE: &[&str] = &[
    "claude",
    "pi",
    "pi-fabric",
    "codex",
    "agy",
    "opencode",
    "amp",
];
pub const CROSS_MACHINE: &[&str] = &["claude", "pi", "pi-fabric", "codex"];
pub const BARE: &[&str] = &["pi", "pi-fabric", "opencode", "amp"];
pub const ONBOARDING: &[&str] = &[
    "claude",
    "codex",
    "pi",
    "pi-fabric",
    "grok",
    "opencode",
    "amp",
    "agy",
];
