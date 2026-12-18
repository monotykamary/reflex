# Supervised desktop access

Use `reflex cua ls` to find desktops. Use a fresh `reflex lane new NAME --desktop`
for a separate Linux GUI when the user wants an isolated lane. Select
`--on lane-NAME`, a connected machine, or `--on here` for the supervising Mac.
Keep the same `--on` and unique `--session NAME` across calls.

Start with `reflex cua --on MACHINE --session NAME request --observe` for screen
reads, or omit `--observe` for control. Local and linked Mac requests activate immediately. Check the returned state.
If pending, tell the user which desktop and access to review in Desktops and wait for active status. Request `--existing-profile`
only when authorized to use a signed-in Chromium profile. Release before
changing scope. Never approve your own request.

Use `windows`, then `snapshot --pid PID --window ID` or `snapshot --app NAME`.
For fast live window observation (ScreenCaptureKit on macOS, XDamage on Linux),
use `live` (`live select PID`, `live view [--out PATH]`, `live act VIEW ACTIONS`,
`live stop`; request `--foreground` only when visible focus/pointer delivery is authorized).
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
