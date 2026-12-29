#!/usr/bin/env python3
"""macOS regression for resuming an old agy session while another agy shares the folder."""
import json
import os
from pathlib import Path
import socket
import socketserver
import sqlite3
import subprocess
import tempfile
import threading
import time
import urllib.request
import uuid


DAEMON = os.environ.get("REFLEX_TEST_BIN", "daemon/native/target/release/reflexd")


def check(root):
    first, second, subagent = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    hook_first, hook_second = str(uuid.uuid4()), str(uuid.uuid4())

    agy_dir = root / ".reflex/profiles/agy/tom/home/.gemini/antigravity-cli"
    convs = agy_dir / "conversations"
    convs.mkdir(parents=True)
    first_db = convs / f"{first}.db"
    sub_db = convs / f"{subagent}.db"
    first_db.touch()
    sub_db.touch()

    conn = sqlite3.connect(agy_dir / "conversation_summaries.db")
    conn.execute(
        "CREATE TABLE conversation_summaries ("
        "conversation_id text primary key, "
        "parent_conversation_id text not null default ''"
        ")"
    )
    conn.execute("INSERT INTO conversation_summaries VALUES (?, '')", (first,))
    conn.execute("INSERT INTO conversation_summaries VALUES (?, ?)", (subagent, first))
    conn.commit()
    conn.close()

    # Compiled stub so lsof reports command name "agy", matching the real binary.
    stub = root / "agy"
    subprocess.run(["clang", "-x", "c", "-", "-o", stub], check=True, input=b"""
        #include <fcntl.h>
        #include <unistd.h>
        int main(int argc, char **argv) {
            for (int i = 1; i < argc; i++) {
                if (open(argv[i], O_RDONLY) < 0) return 1;
            }
            write(1, "ready", 5);
            pause();
        }
    """)
    launches = []
    published = {}
    terminals_state = {}

    class Core(socketserver.StreamRequestHandler):
        def handle(self):
            line = self.rfile.readline()
            if not line:
                return
            request = json.loads(line)
            method = request["method"]
            result = {}
            if method == "terminal.list":
                result = {"terminals": list(terminals_state.values())}
            elif method == "terminal.label":
                term = request["params"]["terminal"]
                labels = request["params"]["labels"]
                published.setdefault(term, {}).update(labels)
                if term in terminals_state:
                    terminals_state[term].setdefault("labels", {}).update(labels)
                result = {}
            elif method == "terminal.run":
                launches.append(request["params"]["labels"]["reflex.session"])
                result = {"address": f"t_resumed_{len(launches)}"}
            response = {"result": result, "id": request["id"]}
            self.wfile.write((json.dumps(response) + "\n").encode())

    def api(path, body=None):
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/{path}",
            data=json.dumps(body).encode() if body else None,
            headers={"Authorization": "Bearer test", "Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=3) as response:
            return json.load(response)

    def resume(session, cwd, kind="agy", profile="tom"):
        body = {
            "kind": kind,
            "session": session,
            "cwd": cwd,
            "mode": "resume",
            "label": "test",
        }
        if profile:
            body["profile"] = profile
        dispatch = api("resume", body)
        for _ in range(80):
            time.sleep(0.05)
            for receipt in api("state")["receipts"]:
                if receipt["id"] == dispatch["id"]:
                    assert receipt["ok"], receipt["detail"]
                    return receipt["detail"]
        raise TimeoutError("resume receipt")

    sock = str(root / "core.sock")
    env = dict(
        PATH="/bin:/usr/bin",
        HOME=str(root),
        REFLEX_CORE_SOCKET=sock,
        REFLEX_DATA=str(root),
        REFLEX_PORT="0",
        REFLEX_TOKEN="test",
        REFLEX_SCAN="/usr/bin/false",
        REFLEX_BACKEND="core",
    )
    with socketserver.ThreadingUnixStreamServer(sock, Core) as server:
        # 1) agy with BOTH root + subagent DBs open in profile "tom"
        agent = subprocess.Popen([stub, first_db, sub_db], stdout=subprocess.PIPE)
        # 2) agy with NO DB open (simulates --server mode where hook reports the session)
        hook_agent = subprocess.Popen([stub], stdout=subprocess.PIPE)
        try:
            assert agent.stdout.read(5) == b"ready"
            assert hook_agent.stdout.read(5) == b"ready"
            terminals_state["t1"] = {
                "address": "t1",
                "state": "live",
                "keep": True,
                "pid": 11111,
                "created_ms": 1000,
                "cwd": "/linkme",
                "labels": {"reflex.kind": "agy", "reflex.profile": "tom"},
                "status": {"app": "antigravity", "state": "working"},
                "foreground": {"pid": agent.pid, "argv": ["agy"]},
            }
            terminals_state["t_hook"] = {
                "address": "t_hook",
                "state": "live",
                "keep": True,
                "pid": 22222,
                "created_ms": 2000,
                "cwd": "/hookproj",
                "labels": {"reflex.kind": "agy", "reflex.profile": "tom"},
                "status": {"app": "antigravity", "state": "working"},
                "foreground": {"pid": hook_agent.pid, "argv": ["agy"]},
            }
            threading.Thread(target=server.serve_forever, daemon=True).start()
            daemon = subprocess.Popen([DAEMON], env=env, stdout=subprocess.PIPE)
            try:
                port = json.loads(daemon.stdout.readline())["ready"]["port"]

                # Case 1: lsof + subagent disambiguation allows resuming an older agy
                # session in /linkme, and reuses t1 when resuming its own session.
                assert resume(second, "/linkme") == "t_resumed_1"
                assert resume(first, "/linkme") == "t1"
                assert launches == [second], launches

                # Background poll publishes reflex.session on the marked kept shell.
                deadline = time.time() + 5
                while time.time() < deadline and published.get("t1", {}).get("reflex.session") != first:
                    time.sleep(0.05)
                assert published.get("t1", {}).get("reflex.session") == first, published

                # Normal exit back to shell clears both reflex.shell and reflex.session.
                terminals_state["t1"]["status"] = {}
                terminals_state["t1"]["foreground"] = {"pid": 11111, "argv": ["-zsh"]}
                deadline = time.time() + 5
                while time.time() < deadline and published.get("t1", {}).get("reflex.session") != "":
                    time.sleep(0.05)
                assert published["t1"]["reflex.shell"] == "", published
                assert published["t1"]["reflex.session"] == "", published

                # Case 2: hook-reported root session (PreInvocation -> mid_turn) identifies
                # an agy pane even when no .db file is held open by the foreground PID.
                deadline = time.time() + 5
                while time.time() < deadline and not any(a["pane"] == "t_hook" for a in api("state")["agents"]):
                    time.sleep(0.05)
                with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
                    s.connect(str(root / "feed.sock"))
                    s.sendall((json.dumps({
                        "op": "mid_turn",
                        "pane": "t_hook",
                        "harness": "agy",
                        "session": hook_first,
                    }) + "\n").encode())
                    s.shutdown(socket.SHUT_WR)
                    s.recv(1024)
                assert resume(hook_second, "/hookproj") == "t_resumed_2"
                assert resume(hook_first, "/hookproj") == "t_hook"
                assert launches == [second, hook_second], launches

                # Case 3: every other harness with an initially unlabeled pane (e.g.
                # manually started opencode / pi / pi-fabric / amp / claude) identifies
                # via turn_end hook and lets distinct sessions in the same folder resume.
                expected_launches = [second, hook_second]
                for idx, kind in enumerate(["opencode", "pi", "pi-fabric", "amp", "claude"], start=3):
                    pane = f"t_{kind}"
                    cwd = f"/proj_{kind}"
                    live_sid = f"T-{uuid.uuid4()}" if kind == "amp" else str(uuid.uuid4())
                    old_sid = f"T-{uuid.uuid4()}" if kind == "amp" else str(uuid.uuid4())
                    terminals_state[pane] = {
                        "address": pane,
                        "state": "live",
                        "keep": True,
                        "pid": 30000 + idx,
                        "created_ms": 3000 + idx,
                        "cwd": cwd,
                        "labels": {"reflex.kind": kind},
                        "status": {"app": kind, "state": "working"},
                        "foreground": {"pid": 40000 + idx, "argv": [kind]},
                    }
                    deadline = time.time() + 5
                    while time.time() < deadline and not any(a["pane"] == pane for a in api("state")["agents"]):
                        time.sleep(0.05)
                    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
                        s.connect(str(root / "feed.sock"))
                        s.sendall((json.dumps({
                            "op": "turn_end",
                            "pane": pane,
                            "harness": kind,
                            "session": live_sid,
                        }) + "\n").encode())
                        s.shutdown(socket.SHUT_WR)
                        s.recv(1024)
                    expected_launches.append(old_sid)
                    assert resume(old_sid, cwd, kind=kind, profile="") == f"t_resumed_{len(expected_launches)}"
                    assert resume(live_sid, cwd, kind=kind, profile="") == pane
                assert launches == expected_launches, launches
                print("ok   agy + all harnesses disambiguated, published/cleared labels, and used hook fallback")
            finally:
                daemon.terminate()
                daemon.wait()
                server.shutdown()
        finally:
            agent.terminate()
            hook_agent.terminate()
            agent.wait()
            hook_agent.wait()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        check(Path(tmp).resolve())
