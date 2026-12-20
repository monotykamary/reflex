"""reflex cua [--on MACHINE] [--session NAME] COMMAND

  ls | status | request [--observe | --existing-profile] [--foreground] | release | handoff | stop
  doctor | apps | windows [--app NAME] | permissions
  snapshot --app NAME [--query TEXT]   or --pid PID --window ID
  click ELEMENT_TOKEN | type TEXT | key cmd+l
  screenshot --out PATH                full desktop, or specify a window
  live [select PID | launch NAME | view [--out PATH] | act VIEW JSON|- [--out PATH] | stop]
  call TOOL [JSON|-] | run FILE|- | script FILE.js|-
  check | prove | script FILE.ts [--model TRUSTED.ts] [--host]

--host executes trusted TypeScript locally with full caller privileges.
--model executes a trusted local gdp-wired model during compilation.

After a snapshot, click/type/key use that exact window unless you specify
another one. `live` uses Cua Driver's persistent live window watcher (ScreenCaptureKit /
XDamage) with single-use views and up to 12 guarded actions per call. Pass `--foreground`
on `request` to permit focus changes and real pointer movement in live mode. Read from
stdin with - for private text. Local and linked Mac sessions start automatically. Review
pending requests in Desktops. A handoff pauses automation until the user resumes it.
"""
import argparse
import base64
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import time
import uuid

HOME = Path(re.sub(r"/\.reflex/profiles/[^/]+/[^/]+/home$", "", str(Path.home())))
DATA = Path(os.environ.get("REFLEX_DATA", HOME / "Library/Application Support/Reflex"))
SOCKET = DATA / "cua.sock"
LIMIT = 16 * 1024 * 1024


def local(req):
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(235)
        sock.connect(str(SOCKET))
        sock.sendall(json.dumps(req).encode() + b"\n")
        line = sock.makefile("rb").readline(LIMIT + 1)
        if not line or len(line) > LIMIT:
            raise ValueError("Missing or oversized Reflex response")
        return json.loads(line)


def mailbox(req):
    # The bus carries structured data, never an interpolated shell command.
    bus = HOME / ".reflex/bus"
    for name in ("out", "in", "alive"):
        (bus / name).mkdir(mode=0o700, parents=True, exist_ok=True)
    rid = uuid.uuid4().hex
    answer = bus / "in" / (rid + ".json")
    beat = bus / "alive" / rid
    out = bus / "out" / (rid + ".json")
    route = HOME / ".reflex/home"
    home = json.loads(route.read_text()).get("home", "") if route.exists() else ""
    # Only routing metadata is visible to the mesh listeners. The winner
    # reads the private payload after atomically claiming the envelope.
    payload = bus / "alive" / (rid + ".cua")
    message = dict(op="cua", id=rid, home=home, pane=req["pane"], until=int(time.time()) + 260)
    try:
        beat.touch()
        payload.write_text(json.dumps(req, separators=(",", ":")))
        temp = out.with_suffix(".tmp")
        temp.write_text(json.dumps(message, separators=(",", ":")) + "\n")
        temp.replace(out)
        for _ in range(520):
            if answer.exists():
                return json.loads(answer.read_bytes())
            beat.touch()
            time.sleep(.5)
        raise ValueError("Reflex did not answer. Check the desktop before retrying.")
    finally:
        for path in (out, beat, payload, answer):
            try:
                path.unlink()
            except FileNotFoundError:
                pass


def answer_bus(machine, rid):
    if not re.fullmatch(r"[a-f0-9]{32}", rid) or not re.fullmatch(r"[\w.-]+", machine):
        raise ValueError("Invalid bus address")
    def remote(cmd, payload=b""):
        argv = ["sh", "-c", cmd]
        if machine != ".":
            argv = ["hc", "exec", "--on", machine, "--timeout", "30", "-i", "--"] + argv
        return subprocess.run(argv, input=payload, stdout=subprocess.PIPE, check=True, timeout=35).stdout
    path = f'"$HOME/.reflex/bus/taken/{rid}.json"'
    try:
        body = f'"$HOME/.reflex/bus/alive/{rid}.cua"'
        msg = json.loads(remote("cat " + path))
        if msg["id"] != rid or msg["op"] != "cua" or msg["until"] < time.time():
            raise ValueError("Expired computer use request")
        if msg.get("home") and (HOME / ".reflex/id").read_text().strip() != msg["home"]:
            raise ValueError("Desktop request belongs to a different hub")
        req = json.loads(remote("cat " + body))
        req["origin"] = machine
        if req["machine"] == "local":
            req["machine"] = machine if machine != "." else "this-mac"
        response = local(req)
    except Exception:
        response = dict(ok=False, error="Unable to deliver desktop request")
    remote(f'cd "$HOME/.reflex/bus" && umask 077 && cat > in/{rid}.tmp && mv in/{rid}.tmp in/{rid}.json && unlink taken/{rid}.json',
           json.dumps(response, separators=(",", ":")).encode())


def read(value):
    return sys.stdin.read() if value == "-" else Path(value).read_text()


def cli(argv):
    parser = argparse.ArgumentParser(prog="reflex cua", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--on", default="local", dest="machine")
    parser.add_argument("--session", default=os.getenv("HC_TERMINAL_ID") or os.getenv("REFLEX_SESSION_ID") or str(os.getppid()))
    parser.add_argument("--pid", type=int)
    parser.add_argument("--window", type=int)
    parser.add_argument("--app")
    parser.add_argument("--query")
    parser.add_argument("--wait-for", choices=("change", "window"), help="wait for a visual or window change in live mode")
    parser.add_argument("--wait-ms", type=int, help="live wait timeout, 0–3000 ms")
    parser.add_argument("--image-only", action="store_true", help="omit accessibility rows in live mode")
    parser.add_argument("--replay", action="store_true", help="include recent preview frames before the current view")
    parser.add_argument("--out")
    parser.add_argument("--host", action="store_true", help="execute trusted code on this machine with Bun")
    parser.add_argument("--model", help="trusted local gdp-wired model module")
    parser.add_argument("--max-calls", type=int, default=100)
    parser.add_argument("--timeout-ms", type=int, default=30000)
    access = parser.add_mutually_exclusive_group()
    access.add_argument("--observe", action="store_true", help="request screen and window reads only")
    access.add_argument("--existing-profile", action="store_true", help="request signed-in Chromium profile access too")
    parser.add_argument("--foreground", action="store_true", help="allow foreground focus/pointer delivery in live mode")
    parser.add_argument("command")
    parser.add_argument("params", nargs="*")
    a = parser.parse_intermixed_args(argv)
    base = dict(machine=a.machine, owner=a.session, pane=os.getenv("HC_TERMINAL_ID", ""))
    if len(json.dumps(base)) > 512:
        parser.error("Invalid session or machine")
    def request(op, **kwargs):
        req = dict(base, op=op, **kwargs)
        if len(json.dumps(req)) > 128 * 1024:
            parser.error("Request exceeds 128 KiB")
        if sys.platform == "darwin" and not SOCKET.is_socket() and not (HOME / ".reflex/home").exists():
            raise ValueError("Start Reflex on this Mac first")
        response = local(req) if SOCKET.is_socket() else mailbox(req)
        if not response.get("ok"):
            print(json.dumps(response, ensure_ascii=False), file=sys.stderr)
            raise SystemExit(1)
        return response.get("result")
    def call(tool, args):
        return request("call", tool=tool, args=args)
    cmd, params = a.command, a.params
    if (a.wait_for or a.wait_ms is not None or a.image_only or a.replay) and not (
            cmd == "live" and params and params[0] in ("view", "act")):
        parser.error("Live observation options require live view or live act")
    if a.wait_ms is not None and not 0 <= a.wait_ms <= 3000:
        parser.error("--wait-ms must be between 0 and 3000")
    count = {"check": (1,), "prove": (1,), "call": (1, 2), "run": (1,), "script": (1,), "type": (1,), "click": (1,), "key": (1,), "live": (0, 1, 2, 3)}
    if len(params) not in count.get(cmd, (0,)):
        parser.error("Wrong number of arguments for " + cmd)
    if not 1 <= a.max_calls <= 500 or not 1 <= a.timeout_ms <= 120000:
        parser.error("Use 1–500 calls and 1–120000 milliseconds")
    typed = cmd in ("script", "check", "prove") and params[0].endswith(".ts")
    if not typed and (cmd in ("check", "prove") or a.host or a.model):
        parser.error("A TypeScript workflow (.ts) is required")
    if typed:
        here = Path(__file__).resolve()
        compiler = here.with_name("reflex-workflow.js")
        if not compiler.is_file():
            compiler = here.parents[1] / "build/reflex-workflow.js"
        bun = shutil.which("bun") or str(HOME / ".bun/bin/bun")
        if not compiler.is_file():
            raise ValueError("Missing Reflex workflow compiler. Update the Reflex CLI.")
        config = dict(base, command=cmd, file=params[0], host=a.host, model=a.model,
                      cli=str(here), python=sys.executable, maxCalls=a.max_calls)
        result = subprocess.run([bun, "--no-install", "--no-macros", "--config=/dev/null", str(compiler)], input=json.dumps(config).encode(),
                                stdout=subprocess.PIPE, timeout=30 + (a.timeout_ms / 1000 if a.host else 0))
        if result.returncode:
            raise SystemExit(result.returncode)
        compiled = json.loads(result.stdout)
        if cmd != "script" or a.host:
            return compiled
        return call("run_script", dict(compiled, max_calls=a.max_calls, timeout_ms=a.timeout_ms))
    if a.out and cmd not in ("screenshot", "live"):
        parser.error("--out is for screenshots and live views")
    if (a.existing_profile or a.observe or a.foreground) and cmd != "request":
        parser.error("Permission options require an explicit request")
    if a.observe and a.foreground:
        parser.error("--foreground requires control (cannot be combined with --observe)")
    if cmd == "request":
        return request(cmd, existingProfile=a.existing_profile, observe=a.observe, foreground=a.foreground)
    if cmd == "live":
        def save_live_image(result):
            if not a.out or not isinstance(result, dict):
                return result
            blocks = result.get("content")
            if not isinstance(blocks, list):
                return result
            # Replay frames precede the current view. Save the current frame.
            current = next((b for b in reversed(blocks) if isinstance(b, dict) and b.get("type") == "image"), None)
            saved = None
            kept = []
            for b in blocks:
                if current is not None and b is current and isinstance(b.get("data"), str):
                    raw_img = base64.b64decode(b["data"], validate=True)
                    if not (raw_img.startswith(b"\x89PNG\r\n\x1a\n") or raw_img.startswith(b"\xff\xd8\xff")):
                        raise ValueError("Expected PNG or JPEG image")
                    with open(a.out, "xb") as dest:
                        dest.write(raw_img)
                    saved = {"path": a.out, "bytes": len(raw_img), "mimeType": b.get("mimeType", "")}
                else:
                    kept.append(b)
            out = dict(result, content=kept)
            if saved is not None:
                out["image"] = saved
            return out
        sub = params[0] if params else ("select" if a.pid is not None or a.app else "apps")
        if sub == "apps" and len(params) <= 1:
            return call("apps", {})
        if sub == "select":
            if len(params) == 2:
                pid = int(params[1])
            elif len(params) <= 1 and a.pid is not None:
                pid = a.pid
            elif len(params) <= 1 and a.app:
                wins = call("list_windows", {"app": a.app})["windows"]
                pids = sorted({w["pid"] for w in wins})
                if len(pids) != 1:
                    parser.error("No unique app match. Run `reflex cua live` and pass `live select PID`.")
                pid = pids[0]
            else:
                parser.error("Usage: reflex cua live select PID  (or --app NAME)")
            return call("apps", {"select": pid})
        if sub == "launch" and len(params) == 2:
            return call("apps", {"launch": params[1]})
        options = {k: v for k, v in vars(a).items() if k in ("query", "window", "wait_for", "wait_ms", "image_only", "replay")
                   and v is not None and v is not False}
        if sub == "act" and a.window is not None:
            parser.error("Select a window separately with live view --window ID")
        if sub == "view" and len(params) == 1:
            return save_live_image(call("computer", options))
        if sub == "act" and len(params) == 3:
            actions = json.loads((sys.stdin.read() or "[]") if params[2] == "-" else params[2])
            if isinstance(actions, dict) and "actions" in actions:
                actions = actions["actions"]
            return save_live_image(call("computer", {**options, "view": int(params[1]), "actions": actions}))
        if sub == "stop" and len(params) == 1:
            return call("computer", {"stop": True})
        parser.error("Usage: reflex cua live [select PID | launch NAME | view [--out PATH] | act VIEW JSON|- [--out PATH] | stop]")
    if cmd in ("ls", "doctor", "status", "release", "handoff", "stop"):
        return request(cmd)
    if cmd == "apps":
        return call("list_apps", {})
    if cmd == "permissions":
        return call("check_permissions", {"prompt": False})
    if cmd == "windows":
        return call("list_windows", {k: v for k, v in dict(app=a.app, pid=a.pid).items() if v is not None})
    if cmd == "call":
        raw = params[1] if len(params) == 2 else ("{}" if sys.stdin.isatty() else "-")
        return call(params[0], json.loads((sys.stdin.read() or "{}") if raw == "-" else raw))
    if cmd == "run":
        data = json.loads(read(params[0]))
        return call("run_steps", {"steps": data} if isinstance(data, list) else data)
    if cmd == "script":
        return call("run_script", {"script": read(params[0]), "max_calls": a.max_calls, "timeout_ms": a.timeout_ms})
    if cmd not in ("snapshot", "click", "type", "key", "screenshot"):
        parser.error("Unknown command " + cmd)
    if a.app:
        if a.pid is not None or a.window is not None:
            parser.error("Specify --app or --pid and --window")
        result = call("list_windows", {"app": a.app})
        wins = result["windows"]
        if len(wins) != 1:
            parser.error("No unique match. Use windows, then specify --pid and --window.")
        a.pid, a.window = wins[0]["pid"], wins[0]["window_id"]
    if (a.pid is None) != (a.window is None):
        parser.error("Both --pid and --window are required")
    target = {} if a.pid is None else dict(pid=a.pid, window_id=a.window)
    if cmd == "snapshot":
        if not target:
            parser.error("Specify --app or --pid and --window")
        return call("get_window_state", dict(target, include_screenshot=False, **({"query": a.query} if a.query else {})))
    if cmd == "click":
        return call("click", dict(target, element_token=params[0]))
    if cmd == "type":
        return call("type_text", dict(target, text=sys.stdin.read() if params[0] == "-" else params[0]))
    if cmd == "key":
        keys = params[0].split("+")
        return call("hotkey", dict(target, keys=keys)) if len(keys) > 1 else call("press_key", dict(target, key=keys[0]))
    if not a.out:
        parser.error("Specify --out PATH")
    result = call("get_window_state", dict(target, include_accessibility_tree=False)) if target else call("get_desktop_state", {})
    image = base64.b64decode(result.get("screenshot_png_b64") or result.get("screenshot_b64") or result["screenshot"], validate=True)
    if not image.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("Expected PNG image")
    with open(a.out, "xb") as dest:
        dest.write(image)
    return {"path": a.out, "bytes": len(image)}


if __name__ == "__main__":
    os.umask(0o077)
    try:
        if sys.argv[1:2] == ["_bus"]:
            answer_bus(*sys.argv[2:])
        elif sys.argv[1:] == ["_peer"]:
            req = json.loads(sys.stdin.buffer.readline(131073))
            req.update(machine="this-mac", origin="peer")
            print(json.dumps(local(req), separators=(",", ":")))
        else:
            print(json.dumps(cli(sys.argv[1:]), ensure_ascii=False))
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        sys.exit(f"reflex cua: {error}")
