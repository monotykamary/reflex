#!/usr/bin/env python3
"""macOS regression for two Codex sessions sharing a folder. No live core or model."""
import json
import os
from pathlib import Path
import socketserver
import subprocess
import tempfile
import threading
import time
import urllib.request
import uuid


DAEMON = os.environ.get("REFLEX_TEST_BIN", "daemon/native/target/release/reflexd")


def check(root):
    first, second = str(uuid.uuid4()), str(uuid.uuid4())
    sessions = root / ".codex/sessions/2026/12/24"
    sessions.mkdir(parents=True)
    rollout = sessions / f"rollout-time-{first}.jsonl"
    rollout.touch()

    # Exercise the same process/file evidence as the Mac daemon. A script
    # would report the interpreter's name to lsof instead of "codex".
    stub = root / "codex"
    subprocess.run(["clang", "-x", "c", "-", "-o", stub], check=True, input=b"""
        #include <fcntl.h>
        #include <unistd.h>
        int main(int argc, char **argv) {
            if (open(argv[1], O_RDONLY) < 0) return 1;
            write(1, "ready", 5);
            pause();
        }
    """)
    launches = []

    class Core(socketserver.StreamRequestHandler):
        def handle(self):
            line = self.rfile.readline()
            if not line:
                return
            request = json.loads(line)
            result = {}
            if request["method"] == "terminal.list":
                result = {"terminals": [{
                    "address": "t1", "state": "live", "cwd": "/reflex",
                    "labels": {"reflex.kind": "codex"},
                    "status": {"app": "codex-cli", "state": "working"},
                    "foreground": {"pid": agent.pid, "argv": ["codex"]},
                }]}
            elif request["method"] == "terminal.run":
                launches.append(request["params"]["labels"]["reflex.session"])
                result = {"address": "t2"}
            response = {"result": result, "id": request["id"]}
            self.wfile.write((json.dumps(response) + "\n").encode())

    def api(path, body=None):
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/{path}",
            data=json.dumps(body).encode() if body else None,
            headers={"Authorization": "Bearer test", "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=3) as response:
            return json.load(response)

    def resume(session):
        dispatch = api("resume", {"kind": "codex", "session": session, "cwd": "/reflex",
                                  "mode": "resume", "label": "test"})
        for _ in range(60):
            time.sleep(0.05)
            for receipt in api("state")["receipts"]:
                if receipt["id"] == dispatch["id"]:
                    assert receipt["ok"], receipt["detail"]
                    return receipt["detail"]
        raise TimeoutError("resume receipt")

    sock = str(root / "core.sock")
    env = dict(PATH="/bin:/usr/bin", HOME=str(root), REFLEX_CORE_SOCKET=sock,
               REFLEX_DATA=str(root), REFLEX_PORT="0", REFLEX_TOKEN="test",
               REFLEX_SCAN="/usr/bin/false", REFLEX_BACKEND="core")
    with socketserver.ThreadingUnixStreamServer(sock, Core) as server:
        agent = subprocess.Popen([stub, rollout], stdout=subprocess.PIPE)
        try:
            assert agent.stdout.read(5) == b"ready"
            threading.Thread(target=server.serve_forever, daemon=True).start()
            daemon = subprocess.Popen([DAEMON], env=env, stdout=subprocess.PIPE)
            try:
                port = json.loads(daemon.stdout.readline())["ready"]["port"]
                assert resume(second) == "t2"
                assert resume(first) == "t1"
                assert launches == [second], launches
                print("ok   resumed a different session and reused the original writer")
            finally:
                daemon.terminate()
                daemon.wait()
                server.shutdown()
        finally:
            agent.terminate()
            agent.wait()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        check(Path(tmp).resolve())
