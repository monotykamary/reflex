"""Exercise the Linux probe against a synthetic proc tree, including cold recovery."""
import contextlib
import io
import json
import pathlib
import tempfile

script = pathlib.Path(__file__).with_name("reflex.sh").read_text()
probe = script.split("SESSIONS_PROBE='", 1)[1].split("'\nmachine_sessions()", 1)[0]
with tempfile.TemporaryDirectory() as temp:
    root = pathlib.Path(temp)
    cli = root / ".local/bin/hc"
    cli.parent.mkdir(parents=True)
    cli.write_text("""#!/bin/sh
[ "$1" = get ] && [ "$2" = t1 ] || exit 1
echo '{"labels":{"reflex.kind":"amp","reflex.session":"T-abc"}}'
""")
    cli.chmod(0o700)

    for pid, command in enumerate([
        ["amp", "threads", "continue", "T-123"],
        ["amp", "threads", "continue", "T-234"],
        ["codex", "--no-alt-screen", "resume", "codex1"],
        ["codex", "resume", "--last"],
    ], start=11):
        d = root / str(pid)
        (d / "fd").mkdir(parents=True)
        (d / "fd/0").symlink_to("/dev/null")
        (d / "fd/1").symlink_to("/dev/pts/7")
        (d / "cmdline").write_bytes("\0".join(command).encode())
        (d / "stat").write_text("X (test) S 1")
        (d / "cwd").symlink_to(root)
        (d / "environ").write_bytes(("HC_TERMINAL_ID=t%d\0REFLEX_HARNESS_PROFILE=%s[tom]" % (pid-10, command[0])).encode())
    (root / "uptime").write_text("800 900")
    output = io.StringIO()
    with contextlib.redirect_stdout(output):
        exec(probe.replace("/proc", temp).replace('os.path.expanduser("~")', repr(temp)).replace('os.environ.get("PATH", "")', '""'), {})
    rows = json.loads(output.getvalue())["agents"]
    assert sorted((r["kind"], r["session"], r["profile"]) for r in rows) == [
        ("amp", "T-234", "tom"), ("amp", "T-abc", "tom"), ("codex", "codex1", "tom")
    ], rows
print("Machine session probe passed")
