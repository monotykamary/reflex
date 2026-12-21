// Archive filenames, hook IDs and Core labels must agree before dispatch.
pub fn id(raw: &str) -> &str {
    let Some(stem) = raw.strip_suffix(".jsonl") else {
        return raw;
    };
    let name = stem.rsplit('/').next().unwrap_or(stem);
    if let Some((_, tail)) = name.rsplit_once('_') {
        if !tail.is_empty() {
            return tail;
        }
    }
    if name.starts_with("rollout-") {
        if let Some(uuid) = name.get(name.len().saturating_sub(36)..) {
            if uuid.len() == 36
                && uuid.bytes().enumerate().all(|(i, b)| {
                    if matches!(i, 8 | 13 | 18 | 23) {
                        b == b'-'
                    } else {
                        b.is_ascii_hexdigit()
                    }
                })
            {
                return uuid;
            }
        }
    }
    name
}

pub fn same(a: &str, b: &str) -> bool {
    !id(a).is_empty() && id(a) == id(b)
}

pub fn profile(raw: &str) -> &str {
    raw.strip_suffix(']')
        .and_then(|v| v.split_once('['))
        .map_or(raw, |(_, p)| p)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn archive_and_label_share_identity() {
        let uuid = "019b318e-5ee3-74c7-aaa5-707a1a26ad6c";
        assert!(same(
            &format!("rollout-2026-01-02T03-04-05-{uuid}.jsonl"),
            uuid
        ));
        assert!(same("/tmp/time_abc.jsonl", "abc"));
        assert!(!same("T-abc", "abc"));
        assert!(!same("", ""));
        assert_eq!(profile("amp[work]"), "work");
    }
}
