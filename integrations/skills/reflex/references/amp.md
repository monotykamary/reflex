# Amp in Reflex

Use a native Amp pane for interactive work. To keep the current Codex,
Claude or agy conversation open, use the [standalone adapter](#adapter).
Sending a task sends the prompt to Amp. It does not import the conversation.

## Accounts

Check the destination on the machine that will launch Amp.

```sh
reflex profile ls
reflex amp run account list
reflex amp run plugins list
```

The starred email is the active account for the adapter. If it differs from
the intended account, stop before sending project data. The adapter uses
the machine’s default Amp profile. A direct `amp` invocation can use a
different home login. To check a named account, use
`reflex run 'amp[work]' account list`. Replace `work` with the actual profile.

For initial setup, install the current Amp CLI and run `reflex amp install`
on each machine running Amp. Restart existing panes after installing the plugin.
Use `reflex profile login 'amp[work]'` on the owner Mac. If the user wants to
move the active home login instead, use
`reflex profile adopt 'amp[work]' you@example.com` with the confirmed email.
Adoption detaches that account from the home login after verification.

Set the intended default with `reflex profile default 'amp[work]'` on each
machine. On the owner, seed once with `reflex keys seed 'amp[work]'`.
Check `reflex keys status` for the holder and current peers. Only the holder
keeps the refresh token. A receiver marked `placeholder` can use the short-lived
session. Keep the holder online. Never copy or print credentials.

## Execution

Choose one launch path. Quote profile names in shells that expand brackets.

```sh
reflex run --bg 'amp[work]' "Review the current diff"
reflex run 'amp[work]' threads continue T-THREAD_ID
reflex run --on workbench --bg 'amp[work]' "Run the tests"
reflex run --executor orb 'amp[work]' "Run the tests"
reflex run --executor runner:studio 'amp[work]' "Check the build"
```

Use the original profile and exact thread ID to resume. Check for a live
pane first. Use `--on` to select a Reflex machine and `--executor` to select
where Amp runs the task. A named runner must already be connected.
Check the project with `reflex amp run projects status` in the checkout.
Local edits do not automatically reach an Orb. Confirm the required revision
is available before relying on remote results.

## Adapter

Use `reflex amp` directly in a shell or from another harness. No additional
binary or MCP server is needed. Replace the project and thread ID below.

```sh
reflex amp orb team/project "Run the browser tests and report failures"
reflex amp follow T-THREAD_ID "Recheck the failing route"
reflex amp run threads markdown T-THREAD_ID
```

The first command starts a private thread and returns a URL before the task
finishes. Reuse its ID for follow-ups. Inspect the result before reporting
success. For a preview, ask the agent to start the service and return its
authenticated Portal URL. Verify the URL and keep its access restrictions.

## Guard

In a Reflex Amp pane the plugin forwards local tool calls to Permission
Guard. An unresolved decision requires human confirmation. Dismissal or
failure rejects the request. Do not automate approval keystrokes. Local
Guard cannot enforce rules on separate Orbs, runners or hosted tools.
See [permission history](permissions.md) to inspect decisions.

## Feed

The plugin records the completed assistant Markdown for the active pane.
Reflex checks the profile, pane, thread and freshness before considering a
card. Routine answers may stay in the pane. The owning Mac reads a managed
workbench’s plugin record remotely. For missing cards, check the plugin on
the executing machine and confirm the thread is still selected. Never use
raw terminal output as a substitute. Reply on the existing [feed](feed.md)
thread. Use the Amp URL for hosted work without a local plugin.

## Private transcript imports

Preview one session using the source harness and its actual profile.

```sh
reflex amp import 'codex[work]' SESSION_ID
```

This is a dry run. Other sources include Claude, agy CLI, pi and opencode.
Check the source for sensitive material and confirm the destination account.
Only upload with explicit permission for that conversation and destination.

```sh
reflex amp import 'codex[work]' SESSION_ID --upload-to you@example.com
```

The email must match the active Amp account. The import creates a private,
read-only thread. It does not enable sharing, live sync or multiplayer.
