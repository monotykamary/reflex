# Amp in Reflex

Use the current [Amp CLI](https://ampcode.com/docs/cli). For a new account,
run `reflex profile login 'amp[linkme]'` on the owner Mac. To move an existing
active home login instead, use `reflex profile adopt 'amp[linkme]' EMAIL`.
Adoption verifies the destination with Amp before detaching the source.
Other accounts stay in the home directory.

Run `reflex keys seed 'amp[linkme]'` once on the owner and set
`reflex profile default 'amp[linkme]'` on the machines that should use it.
Check `reflex keys status` and `reflex amp run account list`. The owner keeps
the refresh token. A receiver marked `placeholder` has the short-lived access
session only. A bare upstream `amp` uses its own home account.

Run `reflex amp install` to install the system plugin. From a checkout use
`scripts/reflex.sh amp install`. You can also install the plugin
in Settings → Permission Guard → Harness hooks. Restart existing Amp sessions
after changing plugins.

## Choose where work runs

```sh
reflex run amp "Review the current diff"
reflex run --executor orb amp "Run the integration tests"
reflex run --executor runner:studio amp "Check the build"
reflex run --on workbench --bg amp "Review the checkout on workbench"
reflex run amp threads continue T-...
```

The first command runs locally. The Orb uses the Amp project matching the Git
remote. Local uncommitted edits don't automatically travel to an Orb.
`--on` selects a Reflex machine. `--executor` selects where Amp executes.
An Amp runner must already be connected. Amp's `--profile` denotes a browser
profile, whereas `amp[name]` selects a Reflex account.

## Use an Orb from Codex, Claude or agy

```sh
reflex amp orb team/project "Run the browser tests and report failures"
reflex amp follow T-... "Recheck the failing route"
reflex amp run threads markdown T-...
```

The adapter starts a private thread and prints its URL. Use the ID from that
URL for follow-ups. The command returns before the work finishes. For a
stream of events, use `reflex amp run --visibility private --project team/project -ox "..." --stream-json --no-archive-after-execute`.
Only include data intended for the selected Amp account. For a preview, ask
the agent to start a project service and return its authenticated Portal URL.
See [Orb services and Portals](https://ampcode.com/docs/orbs/portals).

## Import a single conversation

```sh
reflex amp import 'codex[tom]' SESSION_ID
reflex amp import 'codex[tom]' SESSION_ID --upload-to me@example.com
```

The first command uses Amp's dry run. Review the original session for private
content before uploading. The second requests private visibility and requires
the active Amp email to match. Amp imports the conversation as a read-only
thread. The adapter never shares it, enables multiplayer, or runs a background
sync. Use a native Amp thread for live collaboration. Other sources include
`claude`, `agy` (CLI only), `pi` and `opencode`. Specify the source profile
explicitly. A bare source uses Amp's native import paths.

## Permission and feed boundaries

The plugin acts inside a Reflex Amp terminal. It sends local tool calls to
the same Guard socket or remote bridge as the other harnesses. Guard can
allow or reject. An unresolved decision requires human confirmation. A
dismissed or failed confirmation rejects the call. The plugin never enables
global auto-approval. Amp may still apply its own restrictions.
[Plugin events](https://ampcode.com/docs/plugin-api) run on the executor.
A local plugin does not guard a separate Orb, a separate runner or tools
hosted on Amp's servers. Do not treat local Guard as a sandbox for those.

The plugin labels the terminal with the current thread ID and stores a
short prompt title and the latest completed answer under
`~/.reflex/profiles/amp/NAME/home/.local/share/amp/reflex/` in the active profile. Passive feed extraction
requires a recent answer matching the pane, profile and thread. For a managed
workbench, the owning Mac reads the plugin record from that machine. A
thread switch during the read discards the result.
It ignores tool output, thinking blocks and the terminal screen. Remote
executors without the plugin can still be followed through Amp's thread URL.
`reflex gate uninstall amp` removes the plugin, including feed capture.

## Regression checks

Run `scripts/test-amp.sh`, `scripts/test-gate-hooks.sh`,
`scripts/test-feed-titles.sh`, `scripts/test-profiles-choices.sh` and
`scripts/test-agy-sessions.sh`. The adapter tests use synthetic inputs
without network access. Build the frontend before running the daemon tests
and laws. The resume tests use a fake terminal service and concurrent callers.
