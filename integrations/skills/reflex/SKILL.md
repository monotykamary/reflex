---
name: reflex
description: Use Reflex to start or supervise agents, post updates, read the feed, select profiles like claude[work], request supervised desktop access, or inspect Permission Guard decisions. Use for Amp threads, Orb tasks, preview URLs and private transcript imports. Use for moving a session between Macs or sandboxes (Google Cloud, boat, instabox), fetching files from the originating Mac, building a sandbox template, or running isolated work in a lane.
---

# Working with Reflex

Use `reflex run` to start work, `reflex post` to communicate and `reflex feed`
to read and reply. For advanced commands see `reflex --help-all`.

```sh
# Parent terminal
reflex run --bg --name review "${REFLEX_HARNESS_PROFILE:-claude}" "Review the diff and post findings"
reflex feed --children                  # browse current child posts without marking them read
reflex feed                             # read updates (pop-on-read by default)
reflex feed reply POST_ID "Please add the regression test"

# Child terminal
reflex post "Review complete" --for parent --body "Two findings in the parser"
```

Use `reflex feed subscribe --lazy` to wait for turn hooks and
`reflex feed subscribe --tag handoff --eager` for immediate handoffs.
Subscribed posts stay unread until `reflex feed ack POST_ID` after handling.
See [feed delivery](references/feed.md#agent-subscriptions) for digest and silent modes.

Rename a live agent with `reflex rename review elmo-v2.1` or `reflex rename mini/t7 elmo-v2.1 --json`. Use `--on mini` to qualify a name. Reflex routes by the new alias while the pane ID and underlying hc launch name stay fixed.
Group existing agents with `reflex reparent worker-1 worker-2 --under main`. Use pane IDs or unique names on the same machine. Use `reflex reparent worker-1 --root` to move a child back to the top level. Sessions keep running. Future `--for parent` posts follow the new hierarchy.

Post findings and questions explicitly. Exits and usage stops stay quiet.
Reply on an existing thread, or send a new message to a child with
`reflex post "Check the parser" --for review`. Use the original pane if
names overlap. A single direct target can resume a finished child with a
known session. Explicitly stopped children stay stopped.
Approved permissions stay quiet. Reflex posts unresolved permissions after
the configured grace period (60 seconds by default), including human review requests.
Deferrals also reach the user. Avoid duplicate status posts. Use `--for parent`
for findings or decisions that require context. Direct posts bypass ranking.
A parent receives a short wake-up when idle and can reply in the thread.

## Choose a workflow

Read only the guides needed for the current request. Paths are relative to
this skill directory.

- **Amp** — Read [Amp workflows](references/amp.md) to launch or resume Amp,
  use an Orb or runner from another harness, get a preview, or import a transcript.
- **Desktop control** — Read [desktop access](references/desktop.md) before
  requesting a supervised Mac or Linux desktop with `reflex cua`. Respect
  pending, denied, and revoked access. Prefer the live view and action loop
  for interactive GUI work.
- **Floating HUD overlay** — The HUD stays quiet until written. Replies from
  the warm companion stream live into it once text appears. Any agent can also
  write or close a HUD card directly with `reflex hud say "..." [--ttl S]`,
  `reflex hud ask "..." --options "Allow,Cancel"`, `reflex hud status "..."`,
  or `reflex hud close` / `reflex hud clear`. Both the user (`×` / Esc) and the
  agent (`reflex hud close`) can close it.
- **Move or resume a session** — Read [migration](references/migration.md)
  to choose a destination, include required files, or fetch missing files
  from the originating Mac. Moves happen between turns. After requesting
  one, report the handoff and end the turn.
- **New machine** — Reflex selects sandbox providers in order: `gcp`
  (Google Cloud), `boat`, `instabox`. Check `reflex setup template` on the
  Mac (or add `--provider gcp|boat|instabox`). If current, use
  `reflex machine new --template`. If missing or stale, or when asked to
  build a template, read [templates](references/templates.md) first.
  Keep credentials and machine identities out of images and snapshots. Use
  `--provider boat` or `--provider instabox` on both commands when Reflex
  specifies that provider.
- **Independent work** — Read [lanes](references/lanes.md) to create an
  isolated machine and checkout, collect changes, or retire a lane.
  A lane leaves the current session in place.
- **Named accounts** — Read [profiles](references/profiles.md) when choosing
  a harness account, using a name like `claude[work]`, or managing logins.
- **Permission history** — Read [permissions](references/permissions.md)
  to inspect approved, escalated, blocked, or deferred commands.
- **Board and feed** — Read [feed](references/feed.md) for targeted posts,
  decision requests, media attachments, or ranked discoveries.

If `reflex` is missing from PATH on a Mac, use
`/Applications/Reflex.app/Contents/Resources/scripts/reflex.sh`.
