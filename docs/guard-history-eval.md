# Evaluating Permission Guard with historical logs

Guard can retrieve the parent request for a direct, local Codex child in intent
mode. Both transcripts must identify the same relationship, and the parent must
record a start. Completion ends the link. A resumed child also needs a fresh
parent interaction followed within 30 seconds by an active child turn that
names the same parent turn. Only metadata comes from the child. Guard checks
for changes to the parent file and, on resumption, the child file before acting
on the model response.

The assignment is the last eligible parent user turn before the start or verified resumption,
plus subsequent user turns. The limit is 2 KiB. Up to nine preceding messages
from the normal Guard window can supply restrictions only, capped at 4 KiB.
When the link is missing, the parent file exceeds 256 MiB, or the context
exceeds either budget, Guard falls back to its ordinary unlinked assessment.
There is no approval cache. The delegated flag in the decision log indicates
that the lookup supplied context.

## Interleaved tasks

For local Codex commands in intent mode, an earlier reference to a named path,
repository pull request or feed ID can extend the normal first-plus-last-nine
window. Guard restores the matching message and every intervening eligible turn
in chronological order. It keeps the original window intact and limits recovery
to 32 additional messages, 4 KiB and six hours. It removes slide metadata from
older feed replies while preserving the title, ID and text. A match supplies
context only. The model still assesses the target and any later cancellation.

A narrowly matched process listing with optional grep and cut filters gets an
explanation of the local read. Additional commands, redirections and uploads
stay on the general scoring path. A clipped Codex redraw without a session ID
can reuse a recent matching manual review on the same pane. It cannot authorize
a command or press a key.

## Reading the results

Use a common cutoff on each machine. Retention favors reviews and caps active
sessions, so rerunning with the same cutoff can lose older rows. A terminal
follow-up within 15 seconds of one compatible hook is a possible duplicate.
It does not establish that a second prompt appeared.

The ten-minute exposure calculation treats every scored review as a hypothetical
grant within the same machine, profile, harness, pane, session and working
directory. It counts each later action once. Matching truncated prefixes remain
ambiguous. An execution exit code cannot establish consent.

The optional replay compares four user text inputs while holding the other
inputs fixed. They are empty, latest turn, linked assignment with corrections,
and first plus last nine turns. This isolates evidence selection. The live
scorer additionally receives earlier context for restrictions and checks for
changes during scoring. A completed execution is used only to match the
historical event, never as an input to the model.

## Reproduction

Choose an end time and optional comparison boundary in Unix milliseconds.
Run the first command on each Mac with local data. Neither of these commands
uses a model.

```sh
python3 scripts/guard-history.py --until-ms END_MS --split-ms START_MS --outcomes
python3 scripts/test-guard-history.py
```

The optional replay sends historical user text and matched commands to the
configured Guard provider through its evaluation socket. It does not execute
the commands. Replace CHILD_UUID with a direct child thread on that Mac.

```sh
python3 scripts/replay-delegated-guard.py CHILD_UUID --historical-only --until-ms END_MS
```
