//! Zero-server-dependency wire contracts and cross-platform DTOs for Reflex.
//!
//! Shared by `daemon/native` (`reflexd`), `core/reflex-client` (Swift XCFramework,
//! Kotlin Android via UniFFI, and optional WebAssembly), and `scripts/contracts.sh`.

#![allow(non_snake_case)]

#[cfg(feature = "uniffi")]
uniffi::setup_scaffolding!();

pub mod protocol;
pub use protocol::*;

macro_rules! wire {
    ($($name:ident { $($field:ident : $ty:ty $(=> $key:literal)?,)* })*) => {$(
        #[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
        #[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
        pub struct $name {
            $($(#[serde(rename = $key)])? pub $field: $ty,)*
        }
    )*}
}

include!("wire_defs.rs");

impl StateInfo {
    pub fn empty() -> Self {
        Self {
            now: 0,
            undo: 2000,
            herdr: false,
            folders: 0,
            agents: Vec::new(),
            inbox: Vec::new(),
            pending: Vec::new(),
            receipts: Vec::new(),
            feed: None,
            version: None,
        }
    }

    /// Compares semantic content while ignoring the advancing `now` server timestamp.
    pub fn same_content(&self, other: &Self) -> bool {
        self.undo == other.undo
            && self.herdr == other.herdr
            && self.folders == other.folders
            && self.agents == other.agents
            && self.inbox == other.inbox
            && self.pending == other.pending
            && self.receipts == other.receipts
            && self.feed == other.feed
    }
}

impl FeedSnapshotResponse {
    pub fn empty() -> Self {
        Self {
            ok: true,
            rev: 0,
            open: 0,
            urgent: 0,
            projects: Vec::new(),
            prefs: None,
            posts: Vec::new(),
            overflow: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_state_info_and_aliased_gate_fields() {
        let state = StateInfo::empty();
        let json = serde_json::to_string(&state).unwrap();
        let parsed: StateInfo = serde_json::from_str(&json).unwrap();
        assert_eq!(state, parsed);
        assert!(state.same_content(&StateInfo {
            now: 999999,
            ..state.clone()
        }));

        let counts_json = r#"{"total":10,"activeSession":4,"approve":6,"defer":2,"reject_hard":1,"ask":1}"#;
        let counts: GateLogCounts = serde_json::from_str(counts_json).unwrap();
        assert_eq!(counts.deferCount, 2);
        assert_eq!(counts.rejectHard, 1);

        let action_json = r#"{"type":"keys","pane":"t1","key":"enter"}"#;
        let action: ActionInfo = serde_json::from_str(action_json).unwrap();
        assert_eq!(action.r#type, "keys");
        assert_eq!(action.pane.as_deref(), Some("t1"));
    }

    #[test]
    fn term_packet_header_roundtrip() {
        let hdr = TermPacketHeader {
            compressed: true,
            kind: 2,
            serial: 0x12345678,
            base: 0x0000abcd,
        };
        let encoded = hdr.encode();
        assert_eq!(encoded[0], 130);
        assert_eq!(TermPacketHeader::parse(&encoded), Some(hdr));
        assert_eq!(TermPacketHeader::parse(&encoded[..8]), None);
    }
}
