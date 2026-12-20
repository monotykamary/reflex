# Profiles: which account an agent runs in

For Amp account selection, adoption and credential sync, see [Amp profiles](amp.md#accounts).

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

On a Mac, `codex app [PATH]` through the Reflex shell wrapper follows the
machine default (or the current Codex profile inside an agent). Use
`reflex run 'codex[work]' app .` to choose a profile explicitly. Named
profiles use separate Codex homes and desktop data directories, so they can
run side by side. Launching Codex from Finder bypasses the Reflex wrapper.
