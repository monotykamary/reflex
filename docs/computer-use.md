# Supervised computer use

Reflex lets an agent operate the logged-in desktop on a Mac or an X11 desktop on an Instabox machine. A desktop lane gives a task its own Linux computer. Choose a fresh lane for untrusted content or concurrent work. A Mac session shares the human's desktop and signed-in apps.

## Start with a screen read

Run these commands in the same terminal. Set a stable, unique session name when your harness starts a fresh shell for each call.

```sh
reflex cua ls
reflex cua --on workbench --session review request --observe
reflex cua --on workbench --session review status
reflex cua --on workbench --session review windows
reflex cua --on workbench --session review screenshot --out desktop.png
reflex cua --on workbench --session review release
```

Screenshots are written on the caller's machine. Use a new filename each time. Observation permits app and window lists, window state, display captures and permission checks. It can expose sensitive screen contents.

## Give a task its own desktop

```sh
reflex lane new checkout --desktop --repo .
reflex cua --on lane-checkout --session checkout request
reflex cua --on lane-checkout --session checkout windows
reflex cua --on lane-checkout --session checkout snapshot --app Chromium
reflex cua --on lane-checkout --session checkout handoff
# After the human has finished and selected Resume, take a new snapshot.
reflex cua --on lane-checkout --session checkout release
```

The lane uses a fresh Instabox default image with an X11 desktop, skips source-machine forks and saved templates, and copies the repository through the existing lane workflow. It provisions the pinned driver and builds voxl if missing. The first build may take several minutes. Normal provider charges, lane idle handling, repository sync and credential provisioning apply. Use `reflex lane fetch checkout` and `reflex lane rm checkout` when finished. A failed setup can leave a lane to inspect or remove.

## Control and supervision

- Reflex starts control immediately for local clients and linked Mac peers. A sandbox can use its own desktop. A request relayed from a sandbox to a different desktop still goes to Feed and Desktops for review. Pending requests expire after two minutes. Reflex never replays a pending action.
- The first driver call without a session starts full control by default. Request `--observe` first for read-only access. Each desktop allows one controller and one operation at a time. Active and paused sessions expire after five minutes of inactivity. Status checks do not extend them.
- The Mac menu-bar indicator opens Desktops. The phone and Mac show the current or last operation. **Take over** pauses the controller and opens the stream. **Resume** permits fresh calls. **Stop** ends access and blocks the stopped controller from immediately reconnecting. The CLI can surrender control with `handoff` or `release`. Stopping a stream alone does not end automation. Starting a read-only stream revokes full control.
- Full control permits actions across apps, including typing, launching apps and running driver scripts. Treat it as access to everything reachable from the desktop. The optional `request --existing-profile` enables signed-in Chromium access on trusted routes without a second prompt, visibly marked in Desktops, and permits `browser_prepare` with `strategy: {"kind": "existing_profile"}`. Ordinary control can still interact with visible browser windows or prepare an isolated profile. Release before changing permissions.
- Switching controllers, takeover and permission vetoes invalidate the active worker. Actions already delivered can take effect. After a disconnect or interruption, inspect the desktop before retrying. A remote interruption depends on the transport reaching the worker.
- Use one session per agent. By default the CLI uses HC_TERMINAL_ID, REFLEX_SESSION_ID or the parent process ID. Labels and pane IDs coordinate agents sharing an OS account. They do not isolate mutually untrusted processes on that account. Only give trusted users the authenticated Reflex dashboard or access to a machine's local account.

## CLI reference

Run `reflex cua --help` for syntax. All commands accept `--on MACHINE` and `--session NAME`. Successful calls print JSON. Errors have a nonzero exit code.

| Command | Use |
| --- | --- |
| `ls`, `status`, `permissions` | Discover desktops, check the current session, or inspect driver permissions during a session. |
| `apps`, `windows [--app NAME]` | Find a target. An app substring must match one window for a snapshot. |
| `snapshot --pid PID --window ID [--query TEXT]` | Read a window and remember that exact target. Accessibility coverage varies, especially on Linux without AT-SPI. |
| `click TOKEN`, `type -`, `key cmd+l` | Use a fresh element token, read text from stdin, or send a shortcut. Use `ctrl+l` on Linux. |
| `screenshot --out PATH` | Save a private PNG. Add a window target to limit the capture. |
| `live [select PID \| launch NAME \| view \| act VIEW JSON \| stop]` | Use Cua Driver's live window watcher (`ScreenCaptureKit` / `XDamage`) with single-use views and up to 12 guarded actions per call. Pass `--out PATH` on `view`/`act` to save the returned image. |
| `call TOOL JSON`, `run FILE`, `script FILE` | Call an allowed driver operation (`apps`, `computer`, or legacy tools), execute JSON action steps or run a driver JavaScript function body. Use `-` for stdin. |

For example, with control active, run `printf '%s' 'return (await cua.listWindows()).length' | reflex cua script -`. Use a batch for known actions and a script for branching. Keep private input out of shell history, terminal logs and command arguments. The broker limits requests to 128 KiB and replies to 16 MiB.

## Deployment and privacy

Use `reflex cua live view --query "Save|Cancel"` to narrow the returned controls.
Use `--image-only` for a screenshot without accessibility rows, or `--replay` to include recent previews.
With replay, `--out` saves the current view. Select a window separately with `live view --window ID`.
After an action, wait for a visual change with `--wait-for change` or a new window with
`--wait-for window`. Use `--wait-ms` to set a timeout from 0 to 3000 ms.
For example, in a control session, replace 7 with the current single-use view number.

```sh
reflex cua live act 7 '[{"click":{"name":"Next"}}]' --wait-for change --wait-ms 1500
```

The signed Mac app bundles Cua Driver 0.91.1. The build downloads the universal archive and verifies its SHA-256 checksum. The app launches the server directly on demand, with a private socket, standard permissions and telemetry disabled. Live mode (`reflex cua live`, or `apps` / `computer` calls) connects a persistent `cua-driver mcp --socket` session over that same private socket (`session_begin` lanes with shared-memory frames) so native ScreenCaptureKit on macOS and XDamage on Linux keep watching the selected app between turns without extra permission prompts. Pass `request --foreground` when authorized for window focus activation (`--allow-foreground`) in live mode. No standalone driver installation, MCP configuration or new public listener is needed. Grant **Reflex** Accessibility and Screen Recording in macOS Privacy & Security, then relaunch Reflex if grants changed. The embedded driver suppresses automatic permission prompts. The app's grants are separate from any standalone driver grants.

Local CLI requests use a user-only Unix socket. On a moved session the Reflex mailbox routes through its supervising Mac. The default target is the calling machine. Use `--on here` for that supervising Mac. A remote Mac needs the updated app in /Applications and macOS Accessibility and Screen Recording permissions. Update the CLI on existing sandboxes with `reflex skill install --on NAME`. Instabox uses the existing SSH route and a private worker. First use fetches a checksum-verified Linux binary into ~/.local/share/reflex/cua. Install the matching Rust helper with the CLI. The driver download requires curl.

The broker logs machine and tool names to Permission Guard. It omits arguments, screens and typed text. Mailbox requests and responses can briefly exist in private files on the calling machine. The CLI, terminal, model provider, remote host, desktop apps and any saved screenshots remain part of your trust boundary. Running an agent on a hosted box still uses that provider's infrastructure. Reflex adds no hosted desktop service.

## TypeScript workflows

Bun is required on the calling machine. Reflex ships the type checker, ES libraries, [API declarations](../workflow/api.d.ts) and gdp-wired with the CLI. Build from source with the regular app build, or install the locked dependencies in daemon and workflow and run `bun build.ts` from workflow. The signed Mac app also contains these examples under Contents/Resources/workflow.

```sh
reflex cua doctor
reflex cua check workflow/examples/windows.ts
reflex cua prove workflow/examples/review.ts --model workflow/examples/guard.ts
reflex cua --on workbench script workflow/examples/review.ts --model workflow/examples/guard.ts
reflex cua --on workbench script --host workflow/examples/host.ts
```

- The default runtime is the driver's QuickJS sandbox. Write an async function body with `cua` in scope or a module that exports a default function accepting `cua: Cua`. Static imports are bundled on the caller. Use pure JS dependencies that fit the 64 KiB script limit and 32 MiB heap. Return JSON. The driver limits actions to 100 calls in 30 seconds by default. Set `--max-calls` up to 500 and `--timeout-ms` up to 120000.
- For trusted orchestration, `--host` runs the module in Bun on the caller. Its `HostCua` client provides `call(tool, args, machine?)`, `status(machine?)` and `handoff(machine?)`. Each desktop has a separate session. The budget counts client calls. The host process allowance includes 30 seconds for compilation. Host code has the full privileges of the caller and can act outside this client. Only use trusted workflows and dependencies.
- Both `check` and `prove` typecheck and bundle without running the workflow. They return the bundle hash and kernel-checked laws. Without a model these cover only Reflex's approval, observation, profile and budget decision. No proof is claimed for arbitrary TypeScript, the behavior of applications, or the correspondence of observed inputs to the real world.
- **A model runs locally even during checking.** Explicitly supply a trusted model with `--model`. Its default factory receives the bundled gdp-wired API. Return `{decision, laws}` for a fun or `{rule, laws, stepLaws}` for a state machine. The workflow imports `decide` or `init` and `step` from `reflex:policy`. Reflex refuses an absent import, missing proofs, unchecked laws or proofs requiring reachability assumptions. The generated implementation of that model is included in the bundle. Review how the workflow uses it. Merely importing a policy cannot enforce a call site.
- `script` repeats the checks before dispatch. A workflow with its own model must supply the same model path again. The permission broker independently enforces active sessions and vetoes. Use `doctor` locally on each Mac or `--on workbench doctor` to run a fixed permission check and arithmetic probe on an idle desktop.
