//! Feed & Inbox engine backed directly by `FeedPriority`, `FeedOrder`, and `FeedThreadLaw`.

use crate::machines::{
    FeedEvent, FeedOrder, FeedOrderInput, FeedPriority, FeedPriorityInput, FeedThreadLaw,
    FeedThreadLawInput,
};
use reflex_wire::{FeedPostInfo, FeedReplyInfo, FeedSnapshotResponse};
use std::cmp::Ordering;
use std::collections::HashMap;

struct TrackedThread {
    post: FeedPostInfo,
    law: FeedThreadLaw,
}

/// Manages local feed/inbox state, priority sorting, snooze/dismiss idempotency,
/// and monotonic thread reply ordering using proven `gdp-wired` state machines.
#[derive(Default)]
pub struct FeedInboxEngine {
    rev: i64,
    threads: HashMap<String, TrackedThread>,
}

impl FeedInboxEngine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn rev(&self) -> i64 {
        self.rev
    }

    pub fn apply_snapshot(&mut self, snapshot: FeedSnapshotResponse, now_ms: u64) {
        if snapshot.rev < self.rev {
            return;
        }
        self.rev = snapshot.rev;
        let mut next_threads = HashMap::with_capacity(snapshot.posts.len());
        for post in snapshot.posts {
            let mut law = self
                .threads
                .remove(&post.id)
                .map(|t| t.law)
                .unwrap_or_else(FeedThreadLaw::fresh);

            let actionable = is_post_actionable(&post);
            let _ = law.step(FeedThreadLawInput {
                event: FeedEvent::ReceivePost,
                now_ms,
                snooze_until_ms: 0,
                reply_at_ms: 0,
                reply_from_user: false,
                actionable,
            });
            if post.read == Some(true) {
                let _ = law.step(FeedThreadLawInput {
                    event: FeedEvent::MarkRead,
                    now_ms,
                    snooze_until_ms: 0,
                    reply_at_ms: 0,
                    reply_from_user: true,
                    actionable,
                });
            }
            if post.status == "resolved" {
                let _ = law.step(FeedThreadLawInput {
                    event: FeedEvent::Resolve,
                    now_ms,
                    snooze_until_ms: 0,
                    reply_at_ms: 0,
                    reply_from_user: true,
                    actionable: false,
                });
            } else if post.status == "dismissed" {
                let _ = law.step(FeedThreadLawInput {
                    event: FeedEvent::Dismiss,
                    now_ms,
                    snooze_until_ms: 0,
                    reply_at_ms: 0,
                    reply_from_user: true,
                    actionable: false,
                });
            }
            for r in &post.replies {
                let _ = law.step(FeedThreadLawInput {
                    event: FeedEvent::AppendReply,
                    now_ms,
                    snooze_until_ms: 0,
                    reply_at_ms: r.at.max(0) as u64,
                    reply_from_user: r.author == "user",
                    actionable,
                });
            }
            next_threads.insert(post.id.clone(), TrackedThread { post, law });
        }
        self.threads = next_threads;
    }

    pub fn mark_read(&mut self, post_id: &str, now_ms: u64) -> bool {
        let Some(t) = self.threads.get_mut(post_id) else {
            return false;
        };
        let _ = t.law.step(FeedThreadLawInput {
            event: FeedEvent::MarkRead,
            now_ms,
            snooze_until_ms: 0,
            reply_at_ms: 0,
            reply_from_user: true,
            actionable: is_post_actionable(&t.post),
        });
        t.post.read = Some(true);
        true
    }

    pub fn snooze(&mut self, post_id: &str, until_ms: u64, now_ms: u64) -> bool {
        let Some(t) = self.threads.get_mut(post_id) else {
            return false;
        };
        let _ = t.law.step(FeedThreadLawInput {
            event: FeedEvent::Snooze,
            now_ms,
            snooze_until_ms: until_ms,
            reply_at_ms: 0,
            reply_from_user: true,
            actionable: is_post_actionable(&t.post),
        });
        t.law.state().snoozed_until > now_ms
    }

    pub fn dismiss(&mut self, post_id: &str, now_ms: u64) -> bool {
        let Some(t) = self.threads.get_mut(post_id) else {
            return false;
        };
        let _ = t.law.step(FeedThreadLawInput {
            event: FeedEvent::Dismiss,
            now_ms,
            snooze_until_ms: 0,
            reply_at_ms: 0,
            reply_from_user: true,
            actionable: false,
        });
        t.post.status = "dismissed".to_string();
        t.post.priority = Some(false);
        t.post.needsAnswer = Some(false);
        t.law.state().dismissed
    }

    /// Appends a reply only if its timestamp satisfies the proven monotonic thread ordering invariant.
    pub fn append_reply(&mut self, post_id: &str, reply: FeedReplyInfo, now_ms: u64) -> bool {
        let Some(t) = self.threads.get_mut(post_id) else {
            return false;
        };
        let _ = t.law.step(FeedThreadLawInput {
            event: FeedEvent::AppendReply,
            now_ms,
            snooze_until_ms: 0,
            reply_at_ms: reply.at.max(0) as u64,
            reply_from_user: reply.author == "user",
            actionable: is_post_actionable(&t.post),
        });
        if !t.law.state().reply_accepted {
            return false;
        }
        t.post.updatedAt = t.post.updatedAt.max(reply.at);
        t.post.read = Some(t.law.state().read);
        t.post.replies.push(reply);
        true
    }

    /// Returns visible threads ordered strictly by proven `FeedPriority` + `FeedOrder`.
    pub fn sorted_posts(&self, now_ms: u64) -> Vec<FeedPostInfo> {
        let mut annotated: Vec<(FeedPostInfo, bool, bool)> = self
            .threads
            .values()
            .filter_map(|t| {
                let st = t.law.state();
                let snoozed = st.snoozed_until > now_ms;
                let p = FeedPriority::run(&FeedPriorityInput {
                    open: st.open,
                    read: st.read,
                    snoozed,
                    dismissed: st.dismissed,
                    actionable: st.actionable_flag,
                    urgent: t.post.userUrgency == "high" || t.post.userUrgency == "urgent",
                });
                if !p.visible {
                    return None;
                }
                let mut post = t.post.clone();
                post.read = Some(st.read);
                post.priority = Some(p.high_priority);
                post.needsAnswer = Some(p.needs_answer);
                Some((post, p.needs_answer, p.high_priority))
            })
            .collect();

        annotated.sort_by(|(a_post, a_act, a_pri), (b_post, b_act, b_pri)| {
            let ord = FeedOrder::run(&FeedOrderInput {
                a_actionable: *a_act,
                b_actionable: *b_act,
                a_priority: *a_pri,
                b_priority: *b_pri,
                a_newer: a_post.updatedAt > b_post.updatedAt,
                a_older: a_post.updatedAt < b_post.updatedAt,
            });
            if ord.before {
                Ordering::Less
            } else if ord.after {
                Ordering::Greater
            } else {
                a_post.id.cmp(&b_post.id)
            }
        });

        annotated.into_iter().map(|(p, _, _)| p).collect()
    }

    pub fn unread_count(&self, now_ms: u64) -> u32 {
        self.threads
            .values()
            .filter(|t| {
                let st = t.law.state();
                let p = FeedPriority::run(&FeedPriorityInput {
                    open: st.open,
                    read: st.read,
                    snoozed: st.snoozed_until > now_ms,
                    dismissed: st.dismissed,
                    actionable: st.actionable_flag,
                    urgent: t.post.userUrgency == "high" || t.post.userUrgency == "urgent",
                });
                p.visible && !st.read
            })
            .count() as u32
    }

    pub fn actionable_count(&self, now_ms: u64) -> u32 {
        self.threads
            .values()
            .filter(|t| {
                let st = t.law.state();
                let p = FeedPriority::run(&FeedPriorityInput {
                    open: st.open,
                    read: st.read,
                    snoozed: st.snoozed_until > now_ms,
                    dismissed: st.dismissed,
                    actionable: st.actionable_flag,
                    urgent: t.post.userUrgency == "high" || t.post.userUrgency == "urgent",
                });
                p.visible && p.needs_answer
            })
            .count() as u32
    }
}

fn is_post_actionable(post: &FeedPostInfo) -> bool {
    !post.options.is_empty()
        || matches!(post.kind.as_str(), "decision" | "question" | "blocker")
        || post.needsAnswer == Some(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_post(id: &str, kind: &str, updated_at: i64, read: bool) -> FeedPostInfo {
        FeedPostInfo {
            id: id.to_string(),
            seq: 1,
            at: updated_at,
            updatedAt: updated_at,
            source: "agent".to_string(),
            kind: kind.to_string(),
            status: "open".to_string(),
            authorPane: "t1".to_string(),
            authorName: "claude".to_string(),
            authorKind: "claude".to_string(),
            authorProfile: None,
            authorSession: None,
            cwd: "/tmp".to_string(),
            project: "reflex".to_string(),
            machine: "local".to_string(),
            title: id.to_string(),
            body: "body".to_string(),
            media: vec![],
            options: vec![],
            mentions: vec![],
            tags: vec![],
            threadId: None,
            supersedes: None,
            supersededBy: None,
            replies: vec![],
            userScore: 0,
            userUrgency: "normal".to_string(),
            userReason: String::new(),
            read: Some(read),
            priority: None,
            needsAnswer: None,
        }
    }

    #[test]
    fn feed_prioritizes_actionable_handles_idempotent_snooze_dismiss_and_orders_replies() {
        let mut inbox = FeedInboxEngine::new();
        inbox.apply_snapshot(
            FeedSnapshotResponse {
                ok: true,
                rev: 1,
                open: 2,
                urgent: 1,
                projects: vec!["reflex".into()],
                prefs: None,
                posts: vec![
                    sample_post("p-note", "update", 2000, true),
                    sample_post("p-ask", "question", 1000, false),
                ],
                overflow: None,
            },
            3000,
        );
        let sorted = inbox.sorted_posts(3000);
        assert_eq!(sorted[0].id, "p-ask");
        assert_eq!(sorted[1].id, "p-note");

        // Monotonic reply ordering: accept 3100, reject 3050.
        let r1 = FeedReplyInfo {
            id: "r1".into(),
            at: 3100,
            author: "agent".into(),
            authorLabel: "claude".into(),
            body: "first".into(),
            choiceKey: None,
            images: None,
            mediaPath: None,
            mediaDisplayPath: None,
            mediaIndex: None,
            mediaCount: None,
            mediaTimeMs: None,
            via: "cli".into(),
        };
        assert!(inbox.append_reply("p-ask", r1.clone(), 3100));
        let mut stale = r1;
        stale.id = "r0".into();
        stale.at = 3050;
        assert!(!inbox.append_reply("p-ask", stale, 3150));

        // Snooze hides until deadline, dismiss is idempotent.
        assert!(inbox.snooze("p-note", 9000, 3200));
        assert_eq!(inbox.sorted_posts(3200).len(), 1);
        assert_eq!(inbox.sorted_posts(9001).len(), 2);

        assert!(inbox.dismiss("p-note", 9100));
        assert!(inbox.dismiss("p-note", 9200));
        assert_eq!(inbox.sorted_posts(9300).len(), 1);
    }
}
