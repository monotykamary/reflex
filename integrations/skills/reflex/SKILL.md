---
name: reflex
description: Request supervised desktop access with reflex cua on Macs and Linux lanes. Move this agent session between machines (this Mac, the user's other Macs, an instabox box) with Reflex, keeping the conversation, fetch files from the Mac that moved it, and inspect Reflex Permission Guard logs (including deferred or blocked commands). Use when the user asks to move, send or continue this session on instabox, a sandbox, a VM or another machine, when Reflex asks you to move or to build the user's instabox template, when a file or folder you need is on the Mac this session came from, when some work would be better on a box of its own (a lane), when checking what Reflex Permission Guard approved, escalated, blocked, or deferred (`reflex permissions deferred` / `reflex permissions`), when starting or supervising agents (reflex run, post, feed, lanes), or whenever the user names a harness profile like claude[work].
---

# Working with Reflex

Use `reflex run` to start work, `reflex post` to communicate and `reflex feed`
to read and reply. For advanced commands see `reflex --help-all`.

```sh
# Parent terminal
reflex run --bg --name review "${REFLEX_HARNESS_PROFILE:-claude}" "Review the diff and post findings"
reflex feed --children                  # browse current child posts without marking them read
reflex feed                             # consume unread updates
reflex feed reply POST_ID "Please add the regression test"

# Child terminal
reflex post "Review complete" --for parent --body "Two findings in the parser"
```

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

## Supervised desktop access

Use `reflex cua ls` to find desktops. Use a fresh `reflex lane new NAME --desktop`
for a separate Linux GUI when the user wants an isolated lane. Select
`--on lane-NAME`, a connected machine, or `--on here` for the supervising Mac.
Keep the same `--on` and unique `--session NAME` across calls.

Start with `reflex cua --on MACHINE --session NAME request --observe` for screen
reads, or omit `--observe` for control. Tell the user which desktop and access
to review in Desktops. Wait for active status. Request `--existing-profile`
only when authorized to use a signed-in Chromium profile. Release before
changing scope. Never approve your own request.

Use `windows`, then `snapshot --pid PID --window ID` or `snapshot --app NAME`.
Use fresh tokens for `click TOKEN`, stdin for `type -`, and `key ctrl+l` for
a shortcut. Use `screenshot --out PATH` only when needed. Batch known actions
with `run steps.json`, or use `script flow.js` for branching. A pending or
interrupted call needs a fresh state check before retrying. Use `handoff`
when a human needs to intervene, wait for Resume, then snapshot again.
Finish with `release`. See `reflex cua --help` for syntax.

For TypeScript, use `reflex cua check flow.ts` and `reflex cua script flow.ts`.
Write an async function body with the typed `cua` global or a default export
accepting `cua: Cua`. Use `prove flow.ts --model rules.ts` and pass the same
model to `script` to ship checked decisions imported from `reflex:policy`.
Proofs cover the listed laws only. Both `--model` and `--host` execute local
code with your account privileges. Only use trusted files explicitly authorized
for local execution. `reflex cua doctor` checks the driver without screen reads.

## Moving a session with Reflex

Reflex (the Mac app that runs your terminal, on this Mac or the one that
moved you here) moves a session between turns: it closes you where you are
and resumes the same conversation on the other machine, in the same project
at the same `~` path. You can't move yourself mid-turn, so you say where and
what the work needs, and end your turn. The user approves every move in
Reflex unless they set auto-approve in Settings. From another machine,
`reflex files` reaches that Reflex over herdr-core's line.

Everything goes through the `reflex` command (`reflex --help`). If it isn't on
PATH, it's at `/Applications/Reflex.app/Contents/Resources/scripts/reflex.sh`.
Run commands on the machine with `reflex exec NAME -- '...'` (exit codes
come back). Use `reflex files push NAME PATH` for existing files or projects.
Use `hc file write --on NAME PATH` when streaming stdin into a new file.

## 1. Is there a template?

```sh
reflex setup template        # exit 0 current, 1 stale (lists what changed here), 2 none
```

Reflex makes machines on instabox, from the user's instabox template. (It
can still make boat.dev sandboxes, each service with its own template, but
only when Reflex names boat: then add `--provider boat` to `reflex setup template`
and `reflex machine new` in every step below.)

The template is a saved snapshot in the user's own account, private to
them: this machine's tools and configuration, set up once, so later moves
start from it in seconds. **Current:** skip to step 4 and use
`reflex machine new --template`. **None or stale:** build it (steps 2 and 3).
A stale one is rebuilt from scratch in the same way.

## 2. Build the template

```sh
NAME=$(reflex machine new --no-link)    # clean template builder
```

For Link over Tailscale, install the official Tailscale package on the clean Linux
template and check that user systemd works. Keep tailscaled stopped and disabled
during template creation. Do not sign in, pair Link or include enrollment keys,
machine identities, routes or grants in the snapshot. If the builder already
has an identity, start from a new clean image. Never log out a working machine
to make a template.

After saving the template, use ordinary `reflex machine new --template` for
work. If the Mac has a configured `~/.reflex/link/enroll` executable, Reflex
requests a fresh one-time Tailscale key, installs the Linux helper, pairs this
Mac and probes Link. Otherwise use provider access until the user authorizes
sign-in. For an already enrolled sandbox, use `reflex machine link NAME`.
Reuse the same machine and pins on resume or transfer. Do not enroll again.
A successful hc command alone can mean provider fallback. Check the negotiated
version with `reflex setup link probe instabox-ID` or `reflex setup link probe boat-ID`
and report any fallback. Stop on a pin mismatch. Pair additional Macs only
with authorization. A disk fork can copy the parent's identity before it boots,
so use a clean machine and project sync for signed-in sources.

Make the new machine work like this one for the user's agents. **Read here,
change only there.** Work out what to do from what is on this Mac, and keep a
list of every file you read to decide (the manifest's `inputs`).

- **Harnesses.** claude, pi and codex are preinstalled there. Match versions
  where this Mac's are newer (`npm i -g ...`).
- **pi.** `~/.pi/agent/settings.json`'s `packages`. Each package that is a
  local path here (`../../VCS/.../pi-foo`) becomes its published package
  there: read its `package.json` (`name`, `repository`). Then use
  `pi install npm:NAME` when `npm view NAME version` answers, or
  `pi install git:URL` for a public repo. Only if neither exists, copy the
  folder to the same `~` path there (`reflex files push NAME FOLDER`) and keep the
  path. Copy the loose files from `~/.pi/agent/extensions/` and the
  non-secret settings too (theme, models, `APPEND_SYSTEM.md`, `AGENTS.md`,
  skills). Leave out `extensions/reflex-shells.ts`: Reflex installs it where
  it's needed. Then `pi list` there shows them. The sandbox comes with pi
  packages of its own (an mcp extension, say): remove the ones this Mac
  doesn't use, so pi starts there without extension warnings.
- **Claude and Codex.** The user's instructions (`~/.claude/CLAUDE.md`,
  `~/.codex/AGENTS.md`), skills, `settings.json` (hooks that point at local
  paths need those tools there too), and Codex's `config.toml`.
- **mcporter.** `~/.mcporter/mcporter.json` names its servers' commands
  (`bunx`, `uvx`, a local path). Install what they need there (bun, uv, a tool
  at the same `~` path). Don't copy the file itself or `credentials.json`:
  `reflex creds` copies both on every move, with `~` mapped.
- **supercomputer.** If `supercomputer` is on PATH here, install it there
  (it needs bun): `git clone https://github.com/monotykamary/supercomputer
  ~/.local/share/supercomputer/src && ~/.local/share/supercomputer/src/install.sh`.
  It runs on instabox with the box's own instabox login, so it has no
  settings or keys of its own to copy; a repo's `supercomputer.toml` says
  what its boxes need. Check it there with `supercomputer --help` (no batch:
  it would make boxes).
- **cswap** (claude-swap): leave it out of the template. `reflex creds`
  installs it on each machine Reflex makes, imports the accounts and
  activates the one active here.
- **The CLIs the user's instructions rely on** (`gh`, `bun`, `uv`, a linter):
  install those that are missing.
- `reflex setup skill --on $NAME`, so the agent there has this skill too.

**No secrets in the template.** It is a snapshot the user may share one day.
Never copy a token, key or login into it. Before copying a config file, look
for keys (`key`, `token`, `secret`, `Bearer`, `sk-`). If a file is needed and
holds one (an extension's API key file, say), don't copy it: list it under
`secrets` in the manifest, and `reflex creds` copies it on each move. Don't run
`reflex creds` on this machine before the snapshot: `reflex setup snapshot` refuses a
machine that has logins on it.

When something can't be reproduced (a Mac-only app, a private repo), leave it
out and say so in `notes`. Don't stop for it.

## 3. Check it, then save it

Verify on the machine, and put each check in the manifest:
`claude --version`, `pi --version` and `pi list` (and `pi -p ok` printing no
extension warnings), `codex --version`, every
mcporter server's command found (`command -v`), `supercomputer --help`.

Write the manifest here, in a temp file:

```json
{
  "installed": ["pi packages: npm:pi-tps, npm:pi-retry, ...", "bun, supercomputer"],
  "checks": ["pi list: 24 packages", "claude 2.x", "..."],
  "inputs": ["~/.pi/agent/settings.json", "~/.mcporter/mcporter.json", "~/.claude/settings.json"],
  "secrets": ["~/.pi/agent/extensions/fireworks.json"],
  "notes": "what was left out, and why"
}
```

`inputs` are the files on this Mac the setup came from. Reflex rehashes them to
tell when the template goes stale, so list every one that would change it.

```sh
reflex setup snapshot $NAME --manifest /path/to/manifest.json
```

## 4. Move

Wherever you are (this Mac, another Mac, an instabox box), Reflex does the
copying, through the Mac it runs on: you say where to and what the work
needs. The machine is one Reflex named when it asked you to move, `here`
(the Mac Reflex runs on), one from `reflex machine available`, or a new instabox
box from the template (`reflex machine new --template`, on a Mac with
Reflex, when you have no machine yet).

### Say everything the work needs

The session should carry on there as if nothing moved. Only you know what
this work stands on, so before asking, go back over the conversation and
list every path it used: what you read, wrote, ran or were given.

- **Every other repository** you worked in (this project goes anyway). A
  worktree needs its repository too (the history lives there).
- **Files the user gave you**: a document in `~/Downloads`, a screenshot on
  the Desktop, a spec in `~/Documents`, a data set.
- **Work in progress outside git**: notes, handoff files, drafts, scratch
  folders (in `/tmp` too), generated data the next step reads, a local
  config the project needs.
- **Gitignored files the work needs** (a handoff note in `private/`, a
  `.env` the tests read): name each, since the project goes as git sees it.

Leave out what can be rebuilt there (`node_modules`, build output, caches),
and say what's too big to copy rather than waiting an hour. Then ask:

```sh
reflex move --to NAME ~/code/other-repo ~/Downloads/spec.pdf private/handoff.md
```

Reflex answers at once (or says it doesn't know NAME). It copies this
project as git sees it (tracked and untracked files and `.git`), each path
you named (a repository as git sees it, anything else as it is), your
logins to a machine Reflex made, and this conversation (its subagents'
transcripts and Claude's memory for the project too), each to the same
path there: `~/x` is `~/x`, `/tmp/x` is `/tmp/x`, and worktrees' `.git`
files point at the copies. Tell the user in a line or two where you're
going, what you named and what you left behind, and **end your turn**: it
closes you once you're idle and resumes this conversation there. If the
user pressed the move button, the move is approved already; otherwise
they approve it in Reflex. Commit nothing just for the move.

## After a move

On the other machine `$HOME` may differ (`/data/home` on instabox), but what was
copied is at the same `~` path and the conversation is the one you had.
Paths in earlier messages that start with the old home are now under the
new one. A tool that's missing: install it there.

Keep a box light: it has 4 vCPUs unless the user chose a bigger size, and
its line home shares them. Send heavy work (builds, test suites, browsers,
benchmarks) through supercomputer rather than running it on the box; a box
kept busy answers slowly, and the user's windows on it
go blank while requests to their Mac stall.

A box's lifetime is Reflex's to keep: it renews it while you work or type in a
terminal, and pauses it after 15 idle minutes (10 minutes for lanes), even if
you are waiting on a user answer or an idle window is open: its memory and
programs are kept, waiting prompts stay in Reflex's inbox/rail, and answering a
prompt or opening the terminal resumes the box automatically. Don't change its
idle pause (`instabox auto-suspend`) or pause it yourself, and don't ask the
user to.

### Something missing? Ask the Reflex that moved you

The Mac that moved this session is still there, a line away, and through
it every machine it reaches (`reflex machine available`; `reflex exec NAME …` asks
about one of them):

```sh
reflex files ls home ~/Downloads             # what's in a folder where you came from
reflex files fetch home ~/Downloads/spec.pdf ~/code/notes   # copy them here, same ~ path
reflex machine available                   # the machines that Reflex reaches
reflex exec home 'brew list | grep foo' # a command there: its output and exit code come back
reflex exec home --cwd ~/code/app --timeout 300 'git log --oneline -5'
reflex files fetch mini ~/notes/plan.md   # any machine that Reflex reaches, by name
reflex exec here 'sw_vers'           # "here": the Mac that Reflex runs on
```

The user allows each (or Settings allows them; commands from a box
ask unless the user chose Always allow, so ask for what you need in one
command rather than many);
`fetch` waits until the files are here, then prints where they went, and
`run` exits with the command's exit code. Prefer `fetch` for files and
reading them here. Don't move back on your own.

## Lanes: a box for work of its own (optional)

Most work needs no machine of its own: a worktree where you are is enough.
When some doesn't fit here (several agents at once that would fight over
this machine's CPUs or memory, a long build or test loop, something you
want kept apart), you can give it a lane: an instabox box of its own. It's
your call; nothing makes one for you.

```sh
reflex lane new alg-a --repo ~/VCS/gdp-wired                # worktree ~/VCS/gdp-wired-alg-a on lane/alg-a
reflex lane new alg-b --repo ~/VCS/gdp-wired-alg-b          # that worktree itself, on its own branch
reflex lane new perf --repo ~/VCS/gdp-wired --branch fix/x --base origin/main --size 16x32
```

It prints the machine (`lane-NAME`) and the worktree's path there. A clean
Instabox source can fork with repositories and dependencies in place.
For signed-in or unverifiable sources, Macs and Boat, Reflex creates a new
box and copies the repository. Check any dependencies outside the repository. From a box with no instabox login, the Reflex
that moved you makes it, with its own. At most 10 lanes are up at once.

A lane is a machine, not one worktree: start a few agents there, each in a
checkout of its own, and they show up in Reflex like any machine's. Prefer
`ovnfs` (see `~/.agents/skills/ovnfs/SKILL.md`) over `git worktree add` for
extra checkouts on the lane, and land (`ovnfs land`) or push each checkout's
commits back into the lane repo before `reflex lane fetch`:

```sh
WT2=$(reflex exec lane-alg-a -- 'ovnfs new ~/VCS/gdp-wired --name alg-a2 --rev HEAD')
reflex run --bg --on lane-alg-a --cwd ~/VCS/gdp-wired-alg-a --name alg-a "${REFLEX_HARNESS_PROFILE:-claude}" "$(cat brief-a.md)"
reflex run --bg --on lane-alg-a --cwd "$WT2" --name alg-a2 "${REFLEX_HARNESS_PROFILE:-claude}" "$(cat brief-a2.md)"
reflex feed --children                # inspect updates from both workers
```

(If `ovnfs` isn't installed on the lane, fall back to
`reflex exec lane-alg-a -- 'git -C ~/VCS/gdp-wired worktree add ~/VCS/gdp-wired-alg-a2 -b lane/alg-a2'`.)

When the work is done:

```sh
reflex lane fetch alg-a     # every branch the lane made or moved, back into the repository here
reflex lane rm alg-a        # refused while anything there isn't fetched, pushed or committed
reflex lane ls
```

A branch checked out here comes back as `lane-NAME/BRANCH`, to merge like a
remote's. An idle lane pauses itself after 10 minutes (only its disk costs)
and comes back in seconds; `reflex machine pause lane-NAME` pauses it now.
Heavy runs still go through `supercomputer`, from the lane like from
anywhere. Remove the lanes you made once their work is back; ask before
`reflex lane rm NAME --force`, which drops what's left.

## Profiles: which account an agent runs in

The user may have more than one account per harness, each a profile named
like `claude[work]` or `codex[personal]` (bare `claude` with no profile is
their own login in their home folder). A profile has its own login and its
own sessions; settings, skills, repositories, ssh and gh are shared. Reflex
keeps every profile signed in on every machine. You can see which one you
run in:

```sh
echo "$REFLEX_HARNESS_PROFILE"   # claude[work], or claude[] for the user's own login; empty if Reflex didn't start you
reflex profile ls                # the profiles on this machine, and which one is its default
```

Use `reflex run SPEC` in the current terminal or `reflex run --bg SPEC` for a child.
Put launch flags before SPEC and harness arguments after it. Calling
`hc run` directly leaves hc's permission notifications enabled.

```sh
# Same account as you (the usual choice for helpers on the same work):
reflex run --bg --cwd ~/VCS/app --name helper "${REFLEX_HARNESS_PROFILE:-claude}" "$(cat brief.md)"
# An account the user named:
reflex run --bg --cwd ~/VCS/app --name review 'codex[work]' "$(cat brief.md)"
# On another machine (the profiles are there too):
reflex run --bg --on mini --cwd ~/VCS/app --name build 'claude[work]' "$(cat brief.md)"
```

`reflex run claude` with no brackets uses that machine's default
profile (the user picks it in Reflex's Settings › Profiles); `claude[]` is
their own login, or, where a profile adopted their own sessions
(`reflex profile adopt`), that profile. On such a machine plain `claude`,
`codex` and `agy` in a shell also start through `reflex run`. Bringing a session back with no brackets
(`reflex run claude --resume ID`, `codex resume ID`) starts it in the
profile that holds that session, wherever it was saved. Quote a profile's name (`'claude[work]'`): zsh reads
the brackets as a file pattern otherwise. `${REFLEX_HARNESS_PROFILE:-claude}` falls back to
the machine's default Claude when Reflex didn't start you; use another
harness's name there (`codex`, `agy`) when that is the one you want.

Rules:
- Stay in your profile's account for the work you were given. Use another
  profile only when the user names it.
- You can read anything on the machine, your profile or not: the user's own
  sessions and project memory (`~/.claude/projects/...`), other profiles'
  sessions under `~/.reflex/profiles/`. Read what helps the work. Write only
  to your own profile's folders: don't write into another profile's or move
  sessions between them. When work needs to continue in another profile,
  write a brief in the project and start that agent there with it.
- Never copy, print or move logins or tokens (`auth.json`, `.credentials.json`,
  Keychain items). Reflex keeps them current everywhere; `reflex keys status`
  shows who keeps each and where it is current.
- Never sign a profile in or out, or make or remove one, unless the user
  asks (`reflex profile login`, `reflex profile rm`).

## Permissions & deferred actions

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

## Shared Board & "For You" Feed (`reflex post` / `reflex feed`)

When working alongside other agents (or needing a non-blocking decision or
visual review from the user), post structured items to Reflex's shared board
instead of dumping walls of text into a coordinator's terminal prompt. Reflex's
active System 1 decision model ranks discovery posts across live
agents (across sessions, projects, and machines) and the user's own **For You**
Inbox — routing each update only where it matters, with automatic inline image
and video previews for any file paths you mention or attach.

```sh
# Ask the user for a non-blocking decision (with quick choices and media previews):
reflex post "SKYX flaw pass: 1 of 16 flawless" \
  --kind decision --for user \
  --body "10 videos have minor flaws. Compare qa/18_A_master_vs_v2_13.25-17.0.mp4 and decide." \
  --option "Accept minor flaws and ship top 10" \
  --option "Fix closest 4 minors first" \
  --media qa/18_A_master_vs_v2_13.25-17.0.mp4

# Share a cross-agent discovery, blocker, or handoff (decision model routes to relevant agents):
reflex post "Auth schema updated to v3" --kind discovery --body "Renamed token_hash -> digest in api/auth.ts"

# Read your personalized For You feed (pop-on-read; --peek previews without clearing):
reflex feed
reflex feed --peek
reflex feed --all                               # browse recent posts across all projects/machines
reflex feed show f_0012                         # full post, media paths, and thread replies
reflex feed reply f_0012 "Fixed 24 and 14 v2"   # reply on a thread
reflex feed resolve f_0012                      # close an item you resolved
reflex feed profile "Working on SKYX audio sync and video 18 fan blades"
```

Posting works identically from this Mac, other Macs, and remote sandboxes. When
you mention local or relative image/video paths (`.png`, `.jpg`, `.webp`, `.gif`,
`.mp4`, `.mov`, `.webm`) in `--body` or `--media`, Reflex automatically turns
them into inline visual previews in the user's Inbox on both Mac and phone.

## When it fails

Nothing is lost: the session stays here until Reflex resumes it there. On a
failure, say what failed. If the machine is no use, ask before removing it with
`reflex machine rm NAME` (the user may want to look at it). Never remove a
machine Reflex didn't make.
