"""Private, per-desktop Cua Driver host. One control pipe, no network listener."""
import fcntl
import hashlib
import json
import os
import platform
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from pathlib import Path

VERSION = "0.81.1"
ARCHIVES = {
    "darwin-universal": "34c931d2bc803cdc64ecc989844c1ee2775ab1591d4636aa69697b39211ffe67",
    "linux-x86_64": "8df5b60b3f552e0f9800d606a029deb08e33cd2ac6d5e05b39f6cc791fd38707",
    "linux-arm64": "b0b95ecdee17120b6446a167ac2c54f236549cc8b799bb617f5e7ab545b1a039",
}


def install(target, dest):
    digest = ARCHIVES[target]
    dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    url = (f"https://github.com/trycua/cua/releases/download/cua-driver-rs-v{VERSION}/"
           f"cua-driver-rs-{VERSION}-{target}-binary.tar.gz")
    with tempfile.TemporaryDirectory(dir=dest.parent) as temp:
        archive = Path(temp) / "release.tgz"
        subprocess.run(["curl", "-q", "--proto", "=https", "--proto-redir", "=https",
                        "-fsSL", "--max-time", "90", url, "-o", archive], check=True)
        if hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
            raise ValueError("Cua Driver archive checksum mismatch")
        with tarfile.open(archive, "r:gz") as tar:
            member = next(m for m in tar if m.name in ("cua-driver", "./cua-driver") and m.isfile())
            binary = Path(temp) / "driver"
            with tar.extractfile(member) as source, binary.open("wb") as output:
                shutil.copyfileobj(source, output)
            binary.chmod(0o755)
            binary.replace(dest)


def linux_driver():
    if sys.platform != "linux":
        raise RuntimeError("Use the signed Reflex app on macOS")
    arch = {"aarch64": "arm64", "x86_64": "x86_64", "arm64": "arm64"}[platform.machine()]
    binary = Path.home() / ".local/share/reflex/cua" / VERSION / "cua-driver"
    if not binary.is_file():
        install("linux-" + arch, binary)
    return binary


def desktop_env():
    # Do not pass reflexd's authentication or provider credentials to the driver.
    allowed = "HOME PATH USER LOGNAME LANG TMPDIR DISPLAY XAUTHORITY XDG_RUNTIME_DIR XDG_SESSION_TYPE WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS"
    env = {k: os.environ[k] for k in allowed.split() if k in os.environ}
    env.update(CUA_DRIVER_EMBEDDED="1", CUA_DRIVER_HOST_BUNDLE_ID="dev.reflex.app",
               CUA_DRIVER_PERMISSION_MODE="standard", DO_NOT_TRACK="1")
    if sys.platform == "linux":
        env.setdefault("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
        bus = Path(env["XDG_RUNTIME_DIR"]) / "bus"
        if bus.is_socket():
            env.setdefault("DBUS_SESSION_BUS_ADDRESS", "unix:path=" + str(bus))
        if not env.get("DISPLAY"):
            displays = [s for s in Path("/tmp/.X11-unix").glob("X*") if s.is_socket() and s.name[1:].isdigit()]
            if len(displays) != 1:
                raise RuntimeError("Select an X11 DISPLAY on the desktop first")
            env["DISPLAY"] = ":" + displays[0].name[1:]
    return env


LIVE_TOOLS = {"apps", "computer"}


class PackedLiveClient:
    """Persistent packed_mcp_stream connection so XDamage watches live between turns."""

    def __init__(self, sock_path, foreground=False):
        self.sock_path = str(sock_path)
        self.foreground = bool(foreground)
        self.sock = None
        self.stream = None
        self.next_id = 1

    def _send(self, obj):
        self.stream.write((json.dumps(obj, separators=(",", ":")) + "\n").encode())
        self.stream.flush()

    def _recv(self):
        line = self.stream.readline(16 * 1024 * 1024 + 1)
        if not line or len(line) > 16 * 1024 * 1024:
            raise RuntimeError("Live driver stream closed or oversized")
        return json.loads(line)

    def _connect(self):
        if self.sock is not None:
            return
        s = socket.socket(socket.AF_UNIX)
        s.settimeout(130)
        s.connect(self.sock_path)
        self.sock = s
        self.stream = s.makefile("rwb", buffering=0)
        self._send({"method": "packed_mcp_stream", "args": {"foreground": self.foreground}})
        ack = self._recv()
        if not ack.get("ok"):
            self.close()
            raise RuntimeError(ack.get("error") or "packed_mcp_stream unavailable")
        init_id = self._alloc_id()
        self._send({
            "jsonrpc": "2.0",
            "id": init_id,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "reflex", "version": VERSION},
            },
        })
        init = self._recv()
        while init.get("id") != init_id:
            init = self._recv()
        if "error" in init:
            self.close()
            raise RuntimeError(init["error"].get("message") or "Live MCP initialize failed")
        self._send({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def _alloc_id(self):
        rid = self.next_id
        self.next_id += 1
        return rid

    def call(self, tool, args):
        self._connect()
        rid = self._alloc_id()
        self._send({"jsonrpc": "2.0", "id": rid, "method": "tools/call", "params": {"name": tool, "arguments": args}})
        while True:
            msg = self._recv()
            if msg.get("id") != rid:
                continue
            if "error" in msg:
                return {"ok": False, "error": "Driver refused or failed the call", "detail": msg["error"]}
            result = msg.get("result")
            if isinstance(result, dict) and result.get("isError"):
                return {"ok": False, "error": "Driver refused or failed the call", "detail": result}
            return {"ok": True, "result": result}

    def close(self):
        try:
            if self.stream is not None:
                self.stream.close()
        except OSError:
            pass
        try:
            if self.sock is not None:
                self.sock.close()
        except OSError:
            pass
        self.stream = None
        self.sock = None


def serve():
    env = desktop_env()
    binary = linux_driver()
    flags = set(sys.argv[1:])
    profile = "profile" in flags
    foreground = "foreground" in flags
    lock = (binary.parent.parent / "desktop.lock").open("a")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise RuntimeError("Another Reflex controller holds this desktop")
    if not binary.is_file():
        raise RuntimeError("Reflex is missing its embedded Cua Driver")
    with tempfile.TemporaryDirectory(prefix="rxcu-", dir="/tmp") as temp:
        env["CUA_DRIVER_RS_HOME"] = temp
        sock = Path(temp) / "driver.sock"
        daemon = subprocess.Popen([binary, "serve", "--embedded", "--socket", sock,
                                   "--pid-file", Path(temp) / "driver.pid", "--permission-mode", "standard",
                                   "--no-automation-prompts"] +
                                  (["--grant", "existing-profile"] if profile else []),
                                  env=env, stdin=subprocess.DEVNULL,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        live = PackedLiveClient(sock, foreground=foreground)
        def shutdown(*_):
            live.close()
            if daemon.poll() is None:
                daemon.terminate()
            raise SystemExit(0)
        signal.signal(signal.SIGTERM, shutdown)
        signal.signal(signal.SIGHUP, shutdown)
        try:
            for _ in range(200):
                if daemon.poll() is not None:
                    raise RuntimeError("Cua Driver exited during startup")
                if sock.is_socket():
                    break
                time.sleep(.05)
            else:
                raise RuntimeError("Cua Driver startup timed out")
            # Watch EOF even during a long action. Closing the SSH connection
            # or quitting Reflex must terminate the executing daemon too.
            def watch():
                for line in sys.stdin.buffer:
                    requests.put(line)
                os.kill(os.getpid(), signal.SIGTERM)
            import queue
            requests = queue.Queue(maxsize=2)
            threading.Thread(target=watch, daemon=True).start()
            while True:
                raw = requests.get()
                req = json.loads(raw)
                if daemon.poll() is not None:
                    raise RuntimeError("Cua Driver disconnected")
                if req["tool"] in LIVE_TOOLS:
                    try:
                        reply = live.call(req["tool"], req["args"])
                    except Exception as exc:
                        live.close()
                        reply = {"ok": False, "error": str(exc)[:240]}
                    print(json.dumps(reply, separators=(",", ":")), flush=True)
                    continue
                result = subprocess.run([binary, "call", "--socket", sock, req["tool"]],
                                        input=json.dumps(req["args"]).encode(), env=env,
                                        capture_output=True, timeout=130)
                try:
                    data = json.loads(result.stdout)
                except ValueError:
                    data = None
                if result.returncode or data is None or (isinstance(data, dict) and data.get("isError")):
                    reply = {"ok": False, "error": "Driver refused or failed the call",
                             "detail": data if data is not None else result.stderr.decode(errors="replace")[:1024]}
                else:
                    reply = {"ok": True, "result": data}
                print(json.dumps(reply, separators=(",", ":")), flush=True)
        finally:
            live.close()
            if daemon.poll() is None:
                daemon.terminate()
                try:
                    daemon.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    daemon.kill()
                    daemon.wait()


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1:2] == ["bundle"]:
        install("darwin-universal", Path(sys.argv[2]))
    elif sys.argv[1:] == ["provision"]:
        print(linux_driver())
    else:
        try:
            serve()
        except Exception as exc:
            print(json.dumps({"ok": False, "error": str(exc)[:240]}), flush=True)
            sys.exit(1)
