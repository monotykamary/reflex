#!/usr/bin/env python3
"""Amp adapter for Reflex. No uploads without an explicit session and destination."""
import argparse
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile

here = Path(__file__).resolve().parent
home = Path.home()
config = Path(os.getenv("XDG_CONFIG_HOME") or home / ".config") / "amp"


def install():
    lib = home / ".local/lib/reflex/amp"
    plugin = config / "plugins/reflex.ts"
    for directory in (lib, plugin.parent):
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if plugin.exists() and not plugin.read_text().startswith("// Amp system plugin. Only track"):
        sys.exit("Refusing to replace an unrelated plugin: " + str(plugin))
    files = [(here / "reflex-gate.sh", lib / "reflex-gate.sh")]
    files.append((here.parent / "integrations/amp/reflex.ts", plugin))
    for src, dst in files:
        if src == dst:
            continue
        with tempfile.NamedTemporaryFile(dir=dst.parent, delete=False) as tmp:
            with src.open("rb") as source:
                shutil.copyfileobj(source, tmp)
        os.chmod(tmp.name, 0o600 if dst == plugin else 0o700)
        os.replace(tmp.name, dst)
    print(plugin)


def run(args):
    env = os.environ.copy()
    if not env.get("REFLEX_HARNESS_PROFILE", "").startswith("amp["):
        env["REFLEX_HARNESS_PROFILE"] = "amp[]"
    if any(a in args for a in ("-x", "-ox", "--execute")):
        if "--no-archive-after-execute" not in args:
            args = ["--no-archive-after-execute", *args]
        if "--plugin-ready-timeout" not in args:
            args = ["--plugin-ready-timeout", "10", *args]
    # Amp accepts interactive initial messages on stdin, including resume.
    if len(args) >= 2 and args[-2] == "--reflex-prompt":
        with tempfile.TemporaryFile() as f:
            f.write(args[-1].encode())
            f.seek(0)
            os.dup2(f.fileno(), 0)
        args = args[:-2]
    os.execvpe("amp", ["amp", *args], env)


def transfer(args):
    parser = argparse.ArgumentParser(prog="reflex amp import", allow_abbrev=False)
    parser.add_argument("source", help="codex[tom], claude[tom], pi[tom] or agy")
    parser.add_argument("session")
    parser.add_argument("--upload-to", metavar="AMP_EMAIL", help="upload privately (default dry run)")
    opts = parser.parse_args(args)
    source = re.fullmatch(r"(claude|codex|pi|agy|opencode)(?:\[([a-z0-9_-][a-z0-9._-]*)\])?", opts.source)
    if not source or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", opts.session):
        parser.error("specify one supported source and one session ID")
    kind, profile = source.groups()
    cmd = ["amp", "threads", "import", "antigravity" if kind == "agy" else kind,
           opts.session, "--visibility", "private"]
    if profile:
        root = home / ".reflex/profiles" / kind / profile
        path = root / {"agy": "home/.gemini/antigravity-cli/brain", "claude": "claude", "codex": "codex/sessions", "pi": "pi/sessions",
                       "opencode": "home/.local/share/opencode"}[kind]
        if not path.is_dir():
            parser.error("profile data missing: " + str(path))
        if kind == "agy":
            # Amp finds agy via HOME only. Keep Amp's own account in its
            # original XDG directories rather than copying credentials.
            for key, folder in (("DATA", ".local/share"), ("CONFIG", ".config"), ("CACHE", ".cache")):
                os.environ.setdefault("XDG_" + key + "_HOME", str(home / folder))
            os.environ["HOME"] = str(root / "home")
        else:
            cmd.extend(["--" + kind + "-dir", str(path)])
    if opts.upload_to:
        if not re.fullmatch(r"[^@\s-][^@\s]*@[^@\s]+", opts.upload_to):
            parser.error("provide the destination Amp email")
        cmd.extend(["--expect-user-email", opts.upload_to])
    else:
        cmd.append("--dry-run")
    os.execvp("amp", cmd)


if __name__ == "__main__":
    action, *rest = sys.argv[1:] or ["help"]
    if action == "install":
        install()
    elif action == "run":
        run(rest)
    elif action == "import":
        transfer(rest)
    elif action in ("orb", "follow") and len(rest) == 2 and all(a and not a.startswith("-") for a in rest):
        if action == "follow" and not re.fullmatch(r"T-[a-fA-F0-9-]+", rest[0]):
            sys.exit("Expected one Amp thread ID")
        target = ["threads", "continue", rest[0]] if action == "follow" else ["--visibility", "private", "--project", rest[0]]
        with open(os.devnull, "rb") as empty:
            os.dup2(empty.fileno(), 0)
        os.execvp("amp", ["amp", *target, "--no-archive-after-execute", "-ox", rest[1]])
    else:
        sys.exit("reflex amp run [AMP_ARGS...] | orb PROJECT PROMPT | follow THREAD PROMPT | import SPEC ID [--upload-to EMAIL]")
