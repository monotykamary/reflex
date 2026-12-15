# Machine templates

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
start from it in seconds. If current, use
`reflex machine new --template`. If missing or stale, build a fresh template as described below.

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
