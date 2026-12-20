# Permissions & deferred actions

For Amp tool approvals and the limits of local Guard on hosted tasks, see [Amp permissions](amp.md#guard).

Reflex's Permission Guard logs every evaluated command (approved, escalated,
deferred while away, or blocked) to a persisted local log (`gate-log.jsonl`).
Entries belonging to any **currently running session** persist across daemon
restarts without age decay; once a session ends, deferred/blocked entries stay
for **7 days**, escalations for **48 hours**, and routine approvals for
**24 hours**.

Inspect the permissions list from any Mac or remote box (read-only, no token
needed):

```sh
reflex permissions deferred                   # everything deferred or blocked
reflex permissions deferred --mine                   # deferred/blocked actions in this terminal
reflex permissions deferred --pane t14m --json       # machine-readable JSON for a specific child/sibling pane
reflex permissions --active                      # all permission events for currently running sessions
reflex permissions --cwd ~/VCS/app --since 12h   # filter by workspace folder and time window
reflex permissions state                             # current Permission Guard mode, away status, and log counts
```

Use `--json` when summarizing overnight runs or checking whether a child agent
had an action deferred for review.
