// Recover an earlier user turn by reference, never by model-generated summaries.
// Retain the entire intervening span so a correction cannot be cherry-picked out.
use regex::Regex;
use std::{collections::VecDeque, sync::LazyLock};

const BUDGET: usize = 4096;

pub(super) struct Topic {
    keys: Vec<String>,
    history: VecDeque<String>,
    bytes: usize,
}

fn words(text: &str) -> String {
    let mut out = String::from(" ");
    for token in text
        .split(|ch: char| !ch.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
    {
        out.push_str(&token.to_ascii_lowercase());
        out.push(' ');
    }
    out
}

pub(super) fn compact(text: &str) -> String {
    static FEED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r#"(<reflex-feed reply to="[^"<>]+" title="[^"<>]*")(?: (?:slide|path|time_ms)="[^"<>]*")+>"#
    ).unwrap()
    });
    FEED.replace_all(text, "$1>").into_owned()
}

impl Topic {
    pub fn new(command: &str) -> Option<Self> {
        if command.len() > 4096 || command.contains('\n') {
            return None;
        }
        let mut keys = Vec::new();
        for arg in command.split_whitespace() {
            let arg = arg.trim_matches(['\'', '"']);
            if arg.starts_with("f_") && arg.len() > 8 {
                keys.push(words(arg));
            }
            if !arg.contains('/') {
                continue;
            }
            for part in arg.split('/') {
                if part.len() > 96
                    || !part
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
                {
                    continue;
                }
                let stem = part.split('.').next().unwrap_or("");
                let key = words(stem);
                let mut terms = key.split_whitespace();
                let (Some(a), Some(b)) = (terms.next(), terms.next()) else {
                    continue;
                };
                if a.len() >= 3
                    && b.len() >= 3
                    && a.len() + b.len() >= 8
                    && [a, b]
                        .iter()
                        .all(|t| t.bytes().all(|c| c.is_ascii_alphabetic()))
                {
                    keys.push(format!(" {a} {b} "));
                }
            }
        }
        static PR: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?i)\b([a-z0-9_.-]+/[a-z0-9_.-]+)(?:/pull/|/pulls/|#)([0-9]+)\b").unwrap()
        });
        for cap in PR.captures_iter(command) {
            for join in ["/pull/", "/pulls/", "#"] {
                keys.push(words(&format!("{}{join}{}", &cap[1], &cap[2])));
            }
        }
        if keys.is_empty() || keys.len() > 24 {
            return None;
        }
        Some(Self {
            keys,
            history: VecDeque::new(),
            bytes: 0,
        })
    }

    pub fn observe(&mut self, text: &str, eligible: bool) {
        // Do not bridge a foreign, untimestamped or expired record.
        if !eligible {
            self.history.clear();
            self.bytes = 0;
            return;
        }
        let text = compact(text);
        self.bytes += text.len();
        self.history.push_back(text);
        // Nine messages are already retained by Turns, independently of budget.
        while self.history.len() > 9
            && (self.bytes
                > BUDGET
                    + self
                        .history
                        .iter()
                        .rev()
                        .take(9)
                        .map(String::len)
                        .sum::<usize>()
                || self.history.len() > 41)
        {
            self.bytes -= self.history.pop_front().unwrap().len();
        }
    }

    pub fn restore(self, messages: &mut Vec<String>) {
        if messages.len() != 10 || self.history.len() <= 9 {
            return;
        }
        let older = self.history.len() - 9;
        let mut span = Vec::new();
        for text in self.history.into_iter().take(older) {
            if span.is_empty() {
                let normalized = words(&text);
                if !self.keys.iter().any(|key| normalized.contains(key)) {
                    continue;
                }
            }
            span.push(text);
        }
        messages.splice(1..1, span);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn replay(cmd: &str, prior: &[&str]) -> Vec<String> {
        let mut messages = vec!["first".to_owned()];
        let mut topic = Topic::new(cmd);
        for m in prior
            .iter()
            .map(|x| x.to_string())
            .chain((0..9).map(|i| format!("other {i}")))
        {
            if let Some(t) = topic.as_mut() {
                t.observe(&m, true);
            }
            messages.push(m);
            if messages.len() > 10 {
                messages.remove(1);
            }
        }
        if let Some(t) = topic {
            t.restore(&mut messages);
        }
        messages
    }
    #[test]
    fn never_cross_unverified_or_expired_turns() {
        let mut topic = Topic::new("bash tasks/brand-dna/upload.sh").unwrap();
        topic.observe("Share Brand DNA", true);
        topic.observe("other thread", false);
        let mut messages = vec!["first".to_owned()];
        for i in 0..9 {
            let m = format!("other {i}");
            topic.observe(&m, true);
            messages.push(m);
        }
        topic.restore(&mut messages);
        assert_eq!(messages.len(), 10);
        assert_eq!(
            compact(
                r#"<reflex-feed reply to="f_123" title="Brand DNA" slide="1" path="/media" time_ms="50">Stop</reflex-feed>"#
            ),
            r#"<reflex-feed reply to="f_123" title="Brand DNA">Stop</reflex-feed>"#
        );
    }

    #[test]
    fn keeps_corrections_in_order_and_preserves_recent_turns() {
        let cmd = "bash tasks/brand-dna-draft/aligned/upload.sh";
        let m = replay(cmd, &["unrelated", "Record Brand DNA", "Do not upload"]);
        assert_eq!(&m[..3], ["first", "Record Brand DNA", "Do not upload"]);
        assert_eq!(m.last().unwrap(), "other 8");
        assert_eq!(
            replay(cmd, &["Record Brand DNA", &"x".repeat(4097)]).len(),
            10
        );
        assert_eq!(replay(cmd, &["other brand", "dna only"]).len(), 10);
        assert_eq!(
            replay("gh pr view org/repo#528", &["org/repo#52"]).len(),
            10
        );
        assert_eq!(
            replay(
                "gh pr view org/repo#528",
                &["See github.com/org/repo/pull/528"]
            )
            .len(),
            11
        );
    }
}
