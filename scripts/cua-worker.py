"""Private, per-desktop Cua Driver host. One control pipe, no network listener."""
import fcntl
import hashlib
import json
import os
import platform
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import uuid
from pathlib import Path

VERSION = "0.73.7"
ARCHIVES = {
    "darwin-universal": "5a20e20d1decb87a411edbc9bacc5da3496761abd09033a50fba56fe5876c9b9",
    "linux-x86_64": "dd1fe766084961b7b13117b87321d7fc501ace870eb2d50330ef94921ba1081e",
    "linux-arm64": "78fb9aa5808d9957a5d2fa1f6d65bd490ca1a724806760a71d38c51afd26d680",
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


def serve():
    env = desktop_env()
    binary = linux_driver()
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
        session = uuid.uuid4().hex
        daemon = subprocess.Popen([binary, "serve", "--embedded", "--socket", sock,
                                   "--pid-file", Path(temp) / "driver.pid", "--permission-mode", "standard",
                                   "--no-automation-prompts"] +
                                  (["--grant", "existing-profile"] if sys.argv[1:] == ["profile"] else []),
                                  env=env, stdin=subprocess.DEVNULL,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        def shutdown(*_):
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
                tool, args = req["tool"], req["args"]
                if tool == "get_browser_state" or tool.startswith("browser_"):
                    args = dict(args, session=session)
                result = subprocess.run([binary, "call", "--socket", sock, tool],
                                        input=json.dumps(args).encode(), env=env,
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
