#!/usr/bin/env python3
"""reflexd end to end on herdr-core: the real daemon against a disposable core (never your
own), no herdr anywhere. Its API lists the core's agents, a prompt reaches one and is
answered, a session starts there (pi, with no request: nothing is sent to any model) with
the session id Reflex chose, and closing it ends it.

Needs Cargo, pi, and hc (on PATH, or REFLEX_TEST_HC=/path/to/herdr-core).
"""

import json
from datetime import datetime, timezone
import os
from pathlib import Path
import shlex
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
def build():
    if given := os.environ.get("REFLEX_TEST_BIN"):
        return given
    target = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "daemon/native/target")).resolve()
    cargo = Path.home() / ".cargo/bin/cargo"
    subprocess.run([str(cargo) if cargo.is_file() else "cargo", "build", "--locked", "--manifest-path", "daemon/native/Cargo.toml",
                    "--target-dir", str(target), "--bin", "reflexd"], cwd=ROOT, check=True)
    return str(target / "debug/reflexd")


HC = os.environ.get("REFLEX_TEST_HC") or shutil.which("hc") or shutil.which("herdr-core")
TOKEN = "rxtest-token"
R = r"""r(){ printf '\033]7501;%s\033\\' "$1"; }; """
ECHO = R + "r state=idle:app=pi; stty -echo; while read -r l; do r state=working:app=pi; echo \"got:$l\"; r state=done:app=pi; done"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def api(port, path, body=None):
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=None if body is None else json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read())


def until(what, fn, timeout=20):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        v = fn()
        if v:
            return v
        time.sleep(0.4)
    raise SystemExit(f"timed out waiting for {what}")


def seed_pi_session(agent_dir, cwd, session):
    # Pi defers persistence until a turn is recorded. This fixture never
    # submits a prompt, so give --session an actual, empty session to open.
    cwd = str(cwd.resolve())
    directory = agent_dir / "sessions" / ("--" + cwd.lstrip("/").replace("/", "-").replace(":", "-") + "--")
    directory.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    path = directory / f"{timestamp.replace(':', '-')}_{session}.jsonl"
    header = {"type": "session", "version": 3, "id": session, "timestamp": timestamp, "cwd": cwd}
    path.write_text(json.dumps(header) + "\n", encoding="utf-8")


def handoff(port, pane, path):
    # The real core supplies the PTY. Only the Mac window-open signal is faked.
    import socketserver
    import threading
    from websockets.sync.client import connect
    opened = threading.Event()
    opened.set()

    class Window(socketserver.StreamRequestHandler):
        def handle(self):
            request = json.loads(self.rfile.readline())
            reply = {"ok": True}
            if request["method"] == "window":
                reply["open"] = opened.is_set()
            self.wfile.write(json.dumps(reply).encode() + b"\n")

    with socketserver.UnixStreamServer(path, Window) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            url = f"ws://127.0.0.1:{port}/ws/term?pane={pane}&stream=v1&cols=63&rows=17"
            with connect(url, additional_headers={"Authorization": f"Bearer {TOKEN}"}) as ws:
                def wait(kind, expected_owner=None):
                    deadline = time.monotonic() + 8
                    while True:
                        raw = ws.recv(timeout=max(0, deadline - time.monotonic()))
                        if isinstance(raw, bytes):
                            ws.send(json.dumps({"type":"applied","id":int.from_bytes(raw[1:5], "little")}))
                            continue
                        msg = json.loads(raw)
                        assert msg["type"] not in ("error", "closed"), msg
                        if msg["type"] == kind:
                            return msg
                        if msg["type"] == "state":
                            # hc may restore the original grid after the active
                            # channel detaches. Ownership must stay with the Mac.
                            assert expected_owner and msg["owner"] == expected_owner, msg

                first = wait("state")
                assert first["owner"] == "other", first
                opened.clear()
                second = wait("state")
                assert second["owner"] == "phone" and second["gen"] > first["gen"], second
                for gen in (first["gen"], second["gen"]):
                    ws.send(json.dumps({"type":"resize", "cols":71, "rows":19, "gen":gen}))
                    if gen == first["gen"]:
                        ws.send('{"type":"ping"}')
                        wait("pong")
                third = wait("state")
                assert third["ptyCols"] == 71 and third["ptyRows"] == 19, third
                opened.set()
                last = wait("state")
                assert last["owner"] == "other" and last["gen"] > second["gen"], last
                ws.send(json.dumps({"type":"take", "gen":second["gen"]}))
                ws.send('{"type":"ping"}')
                wait("pong", expected_owner="other")
                print("ok   native handoff, stale resize and delayed takeover")
        finally:
            server.shutdown()


def main():
    if not HC:
        raise SystemExit("hc not found: install herdr-core or set REFLEX_TEST_HC")
    run_dir = tempfile.mkdtemp(prefix="rxd", dir="/tmp")
    work = Path(tempfile.mkdtemp(prefix="reflex-core-daemon-"))
    agent_dir = work / "pi"
    core_env = {**os.environ, "HC_SESSION": "rxdaemon", "XDG_RUNTIME_DIR": run_dir,
                "XDG_STATE_HOME": f"{work}/state", "XDG_CONFIG_HOME": f"{work}/config"}
    for k in ("HC_SOCKET", "HC_TERMINAL_ID"):
        core_env.pop(k, None)
    sock = f"{run_dir}/herdr-core/rxdaemon.sock"
    daemon = None
    port = free_port()
    try:
        reflexd = build()
        subprocess.run([HC, "run", "--bg", "--no-parent", "--name", "echo", "--", "sh", "-c", ECHO],
                       env=core_env, check=True, capture_output=True, timeout=30)
        (work / "data").mkdir()
        (work / "roots" / "proj").mkdir(parents=True)
        # launchd starts the core with its own environment. Set the isolated
        # Pi home in the shell it runs, so this also holds across restarts.
        shell = work / "zsh"
        shell_only = work / "shell-only"
        shell.write_text(
            "#!/bin/sh\n"
            f"if [ -f {shlex.quote(str(shell_only))} ]; then exec /bin/zsh -fi; fi\n"
            f"export PI_CODING_AGENT_DIR={shlex.quote(str(agent_dir))}\n"
            f"export PATH={shlex.quote(os.environ['PATH'])}\n"
            'exec /bin/zsh -f "$@"\n'
        )
        shell.chmod(0o700)
        log = open(work / "reflexd.log", "w")
        daemon = subprocess.Popen([reflexd], cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, env={
            **core_env, "REFLEX_TOKEN": TOKEN, "REFLEX_PORT": str(port), "REFLEX_BIND": "127.0.0.1",
            "REFLEX_DATA": f"{work}/data", "REFLEX_WEB": str(ROOT / "web"), "REFLEX_HELPER": os.environ.get("REFLEX_HELPER", str(ROOT / "build/reflex-helper")),
            "REFLEX_ROOTS": f"{work}/roots",
            "REFLEX_LINK_SOCKET": f"{run_dir}/link.sock",
            "REFLEX_CORE_SOCKET": sock, "REFLEX_HERDR_SOCKET": f"{work}/no-herdr.sock", "REFLEX_BACKEND": "core",
            "SHELL": str(shell)})
        until("reflexd", lambda: _try(lambda: api(port, "/api/health")))

        state = until("the core's agents", lambda: (lambda s: s if any(a["name"] == "echo" for a in s.get("agents", [])) else None)(api(port, "/api/state")))
        echo = next(a for a in state["agents"] if a["name"] == "echo")
        assert echo["kind"] == "pi" and echo["status"] == "idle" and echo["pane"].startswith("t"), echo
        assert state.get("herdr") is True, "the core answered: the backend is up"
        print(f"ok   listed: {echo['pane']} kind={echo['kind']} status={echo['status']}, herdr absent")

        api(port, "/api/send", {"pane": echo["pane"], "text": "hello from reflexd", "label": "test"})
        until("the answer", lambda: "got:hello from reflexd" in (api(port, f"/api/pane?id={echo['pane']}&lines=20").get("text") or ""))
        print("ok   a prompt reached it and it answered")

        # The terminal must receive the handoff without an agent polling its inbox.
        posted = api(port, "/api/feed/post", {"title": "Review ready", "mentions": [echo["pane"]]})
        post_id = posted["post"]["id"]
        until("filtered feed push", lambda: post_id in api(port, f"/api/pane?id={echo['pane']}&lines=40").get("text", ""))
        cli_env = {**core_env, "REFLEX_FEED_SOCKET": str(work / "data/feed.sock"), "HC_TERMINAL_ID": echo["pane"]}
        def feed(*args):
            return json.loads(subprocess.check_output(
                [os.environ.get("REFLEX_HELPER", str(ROOT / "build/reflex-helper")), "feed", *args, "--json"],
                env=cli_env, timeout=5))
        assert feed("--peek")["items"][0]["id"] == post_id
        assert feed("show", post_id)["post"]["id"] == post_id
        assert not feed("--peek")["items"]
        print("ok   an idle agent received a feed push and read the thread")

        for name in ("left", "right"):
            subprocess.run([HC, "run", "--bg", "--no-parent", "--name", name, "--", "sh", "-c", ECHO],
                           env=core_env, check=True, capture_output=True, timeout=30)
        def workers():
            return [a for a in api(port, "/api/state")["agents"] if a["name"] in ("left", "right")]
        until("two workers", lambda: len(workers()) == 2)
        helper = os.environ.get("REFLEX_HELPER", str(ROOT / "build/reflex-helper"))
        def reparent(*args):
            return subprocess.run([helper, "cli", "reparent", *args], env=cli_env, timeout=10, check=True)
        reparent("left", "right", "--under", "echo")
        until("both nested", lambda: sum(a.get("parent") == echo["pane"] for a in workers()) == 2)
        child = workers()[0]["pane"]
        assert feed("post", "Ready", "--pane", child, "--for", "parent")["post"]["parentPane"] == echo["pane"]
        def rename(target, name):
            return subprocess.run([helper, "cli", "rename", target, name, "--json"],
                                  env=cli_env, capture_output=True, text=True, timeout=10)
        def inspect_worker():
            return json.loads(subprocess.check_output([HC, "get", "--json", child], env=core_env))
        old = inspect_worker()
        other = next(a for a in workers() if a["pane"] != child)
        assert rename(child, other["name"]).returncode != 0
        feed("subscribe", "--silent", "--pane", child)
        pending = feed("post", "Check alias", "--for", old["name"])["post"]
        result = json.loads(rename(old["name"], "elmo-v2.1").stdout)
        assert result == {"ok": True, "oldName": old["name"], "name": "elmo-v2.1", "pane": child}, result
        current = inspect_worker()
        assert current["labels"]["reflex.name"] == "elmo-v2.1"
        assert {**old["labels"], "reflex.name": "elmo-v2.1"} == current["labels"]
        for key in ("address", "pid", "created_at_ms", "parent"):
            assert old.get(key) == current.get(key)
        assert feed("subscriptions", "--pane", child)["subscriptions"][0]["mode"] == "silent"
        assert pending["id"] in [p["id"] for p in feed("--peek", "--pane", child)["items"]]
        assert feed("show", pending["id"])["post"]["authorName"] == pending["authorName"]
        assert json.loads(rename("elmo-v2.1", old["name"]).stdout)["pane"] == child
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(lambda pane: rename(pane, "winner"), [child, other["pane"]]))
        assert sorted(r.returncode for r in results) == [0, 1], results
        winner = json.loads(next(r.stdout for r in results if r.returncode == 0))
        assert rename("winner", winner["oldName"]).returncode == 0
        print("ok   renamed live agent and rejected concurrent collision")
        if os.environ.get("REFLEX_TEST_REMOTE") == "1":
            # Separate hc server using the same stdin/stdout transport as SSH.
            away = dict(core_env, HC_SESSION="rxaway", XDG_STATE_HOME=f"{work}/away-state",
                        XDG_CONFIG_HOME=f"{work}/away-config")
            def hc(env, *args):
                return subprocess.check_output([HC, *args], env=env, timeout=25, text=True)
            try:
                hc(away, "run", "--bg", "--no-parent", "--name", "review", "--", "sh", "-c", ECHO)
                via = (f"env -u HC_SOCKET -u HC_TERMINAL_ID HC_SESSION=rxaway XDG_RUNTIME_DIR={run_dir} "
                       f"XDG_STATE_HOME={work}/away-state XDG_CONFIG_HOME={work}/away-config sh -c")
                hc(core_env, "machine", "add", "--name", "away", "--via", via)
                until("remote worker", lambda: any(a["name"] == "review" and a["pane"].startswith("away/")
                      for a in api(port, "/api/state")["agents"]))
                remote = json.loads(subprocess.check_output(
                    [helper, "cli", "rename", "review", "elmo-remote", "--on", "away", "--json"],
                    env=cli_env, text=True, timeout=12))
                assert remote["pane"].startswith("away/"), remote
                addr = remote["pane"].split("/")[1]
                assert json.loads(hc(away, "get", "--json", addr))["labels"]["reflex.name"] == "elmo-remote"
                assert rename(remote["pane"], "review").returncode == 0
                print("ok   renamed remote agent by qualified name and pane")
            finally:
                subprocess.run([HC, "machine", "rm", "away"], env=core_env, timeout=15, capture_output=True)
                subprocess.run([HC, "server", "stop"], env=away, timeout=15, capture_output=True)
        reparent(child, "--root")
        until("detached", lambda: any(a["pane"] == child and not a.get("parent") for a in workers()))
        for a in workers():
            api(port, "/api/close", {"pane": a["pane"]})
        print("ok   moved live workers, routed a parent post and detached one")

        if os.environ.get("REFLEX_TEST_HANDOFF") == "1":
            handoff(port, echo["pane"], f"{run_dir}/link.sock")

        before = {a["pane"] for a in api(port, "/api/state")["agents"]}
        api(port, "/api/spawn", {"cwd": f"{work}/roots/proj", "kind": "pi", "text": ""})
        new = until("the new session", lambda: next((a for a in api(port, "/api/state")["agents"] if a["pane"] not in before), None), timeout=40)
        labels = json.loads(subprocess.run([HC, "get", "--json", new["pane"]], env=core_env, capture_output=True, text=True).stdout)["labels"]
        assert new["kind"] == "pi" and len(new["session"]) == 36 and labels.get("reflex.session") == new["session"], (new, labels)
        print(f"ok   started pi in {new['pane']} with session {new['session']}")

        api(port, "/api/close", {"pane": new["pane"]})
        until("it to end", lambda: all(a["pane"] != new["pane"] for a in api(port, "/api/state")["agents"]))
        print("ok   closed it")
        seed_pi_session(agent_dir, work / "roots" / "proj", new["session"])

        # What moving an agent from herdr does once herdr has closed it: the
        # same session, resumed in the core, in the same folder.
        api(port, "/api/resume", {"cwd": f"{work}/roots/proj", "kind": "pi", "session": new["session"], "mode": "resume", "text": "", "label": "move"})
        back = until("the resumed session", lambda: next((a for a in api(port, "/api/state")["agents"] if a["session"] == new["session"]), None), timeout=40)
        got = json.loads(subprocess.run([HC, "get", "--json", back["pane"]], env=core_env, capture_output=True, text=True).stdout)
        argv = " ".join(got.get("argv") or got.get("cmd") or [])
        assert back["pane"] != new["pane"] and ":" not in back["pane"] and got["labels"].get("reflex.session") == new["session"], (back, got["labels"])
        assert f"--session {new['session']}" in argv, argv
        print(f"ok   resumed that session in {back['pane']} (pi --session …)")

        # Core versions differ in whether they replay a kept command or
        # restore only its shell. Verify automatic recovery when supported.
        def hcget(pane):
            return json.loads(subprocess.run([HC, "get", "--json", pane], env=core_env, capture_output=True, text=True).stdout)
        def running_pi(pane):
            t = hcget(pane)
            return (t["labels"].get("reflex.shell") == str(t["pid"])
                    and (t.get("status") or {}).get("app") == "pi"
                    and t["labels"].get("reflex.session") == new["session"])
        def cycle():
            for action in ("stop", "start"):
                subprocess.run([HC, "server", action], env=core_env, check=True, capture_output=True, timeout=30)
        def stopped():
            return next((x for x in api(port, "/api/stopped").get("stopped", []) if x["pane"] == back["pane"]), None)

        until("Pi running in its marked shell", lambda: running_pi(back["pane"]))
        cycle()
        # A restored shell can appear before it launches Pi. Wait for a
        # stable shell before treating it as a lost foreground process.
        def recovered_or_stopped():
            if running_pi(back["pane"]):
                return True
            if not stopped():
                return None
            time.sleep(1)
            return running_pi(back["pane"]) or stopped()
        lost = until("recovery or a stopped shell", recovered_or_stopped, timeout=30)
        if lost is True:
            print("ok   the core recovered Pi in its kept terminal")
            # Exercise loss too. On this restart the real login wrapper can
            # restore the shell, but cannot relaunch its foreground process.
            shell_only.touch()
            cycle()
            lost = until("it listed as stopped", stopped, timeout=30)
            shell_only.unlink()
        assert lost["kind"] == "pi" and lost["session"] == new["session"] and lost["why"] == "restart", lost
        # The event-driven registry must also drop the lost process.
        until("it out of the live agents", lambda: all(a["pane"] != back["pane"] for a in api(port, "/api/state")["agents"]), timeout=10)
        print(f"ok   the core lost it: {lost['pane']} stopped ({lost['why']}), session {lost['session']}")

        # Resume, as the app's Resume does: the session in a new terminal, the old one closed.
        api(port, "/api/resume", {"cwd": lost["cwd"], "kind": lost["kind"], "session": lost["session"], "mode": "resume", "text": "", "label": "stopped"})
        api(port, "/api/close", {"pane": lost["pane"]})
        again = until("it back", lambda: next((a for a in api(port, "/api/state")["agents"] if a["session"] == new["session"]), None), timeout=40)
        assert again["pane"] != back["pane"], again
        until("Pi running in its replacement terminal", lambda: running_pi(again["pane"]))
        assert all(x["pane"] != lost["pane"] for x in api(port, "/api/stopped")["stopped"]), "resumed: no longer stopped"
        print(f"ok   brought it back in {again['pane']}; the stopped one is gone")
        api(port, "/api/close", {"pane": again["pane"]})
        until("it to end", lambda: all(a["pane"] != again["pane"] for a in api(port, "/api/state")["agents"]))
        # Exercise the native helper and plugin boundaries without model calls.
        home = work / "hooks"
        lib = home / ".local/lib/reflex"
        lib.mkdir(parents=True)
        shutil.copyfile(ROOT / "integrations/turn.mjs", lib / "turn.mjs")
        for kind in ["claude", "codex", "agy", "pi", "pi-fabric", "amp", "opencode"]:
            session = "T-abc" if kind == "amp" else f"stop-{kind}"
            name = f"busy-{kind}"
            subprocess.run([HC, "run", "--bg", "--no-parent", "--name", name,
                            "--label", f"reflex.session={session}", "--label", f"reflex.kind={kind}",
                            "--", "sh", "-c", R + "r state=working:app=claude-code; sleep 120"],
                           env=core_env, check=True, capture_output=True, timeout=10)
            busy = until("working terminal", lambda: next((a for a in api(port, "/api/state")["agents"]
                         if a["name"] == name and a["status"] == "working"), None))
            pane = busy["pane"]
            cli_env.update(HC_TERMINAL_ID=pane, REFLEX_HARNESS_PROFILE=kind+"[]")
            thread = api(port, "/api/feed/post", {"pane": pane, "title": "Progress"})
            reply = api(port, "/api/feed/reply", {"id": thread["post"]["id"], "body": "Retake"})
            assert reply["queued"]
            api(port, "/api/feed/post", {"title": "Parallel recording", "mentions": [pane]})
            if kind in ("claude", "codex", "agy"):
                def stop(**extra):
                    body = {"hook_event_name": "Stop", "session_id": session}
                    if kind == "agy":
                        body = {"hookEventName":"Stop", "conversationId":session, "fullyIdle":False,
                                "terminationReason":"NO_TOOL_CALL"}
                    return subprocess.check_output(
                        [os.environ.get("REFLEX_HELPER", str(ROOT / "build/reflex-helper")), "gate", kind],
                        env=cli_env, timeout=3, text=True, input=json.dumps(dict(body, **extra)))
                assert not stop(stop_hook_active=True) and not stop(session_id="other") and not stop(agent_id="child")
                if kind == "agy":
                    pre = json.loads(subprocess.check_output(
                        [os.environ.get("REFLEX_HELPER", str(ROOT / "build/reflex-helper")), "gate", "agy"],
                        env=cli_env, timeout=3, text=True,
                        input=json.dumps({"hookEventName": "PreInvocation", "conversationId": session, "invocationNum": 1})))
                    msg = pre["injectSteps"][0]["systemMessage"]["systemMessage"]
                    assert "Retake" in msg and "Parallel recording" in msg, pre
                    # Urgent post was only hinted mid-turn, so Stop delivers it once without duplicating Retake.
                    result = json.loads(stop())
                    assert result["decision"] == "continue"
                    assert "Parallel recording" in result["reason"] and "Retake" not in result["reason"], result
                    assert not stop()
                else:
                    result = json.loads(stop())
                    assert result["decision"] == "block"
                    assert all(x in result["reason"] for x in ("Retake", "Parallel recording"))
                    assert not stop()
            else:
                subprocess.run(["bun", str(ROOT / "scripts/test-core-turn.ts"), kind, session],
                    env=dict(cli_env, HOME=str(home), XDG_DATA_HOME=str(home)), check=True, timeout=8)
            print(f"ok   {kind} delivered queued reply and urgent post once while working")
        print("reflexd on herdr-core: all checks passed")
    finally:
        if daemon:
            daemon.terminate()
            try:
                daemon.wait(timeout=5)
            except subprocess.TimeoutExpired:
                daemon.kill()
        subprocess.run([HC, "server", "stop"], env=core_env, capture_output=True, timeout=30)
        if os.environ.get("REFLEX_TEST_KEEP"):
            print("kept", work)
        else:
            shutil.rmtree(work, ignore_errors=True)
        shutil.rmtree(run_dir, ignore_errors=True)


def _try(fn):
    try:
        return fn()
    except Exception:
        return None


if __name__ == "__main__":
    main()
