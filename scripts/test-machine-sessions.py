"""Drive the actual CLI through hc. No live machine or process scan."""
import json
import os
import pathlib
import subprocess
import tempfile

script = pathlib.Path(__file__).resolve().with_name("reflex.sh")
with tempfile.TemporaryDirectory() as temp:
    home = pathlib.Path(temp)
    binary = home / ".local/bin/reflex-helper"
    stub = home / "fixture"
    stub.write_text("""#!/bin/sh
[ "$1" = sessions ] || exit 1
echo '{"up":800,"agents":[]}'
""")
    stub.chmod(0o700)
    hc = home / "hc"
    hc.write_text("""#!/bin/sh
set -eu
[ "$1 $2 $3" = 'exec --on test' ]
while [ "$1" != -- ]; do shift; done
shift
cd "$HOME"
"$@"
case "$3" in
  *'chmod 700 '*)
    test -x .local/bin/reflex-helper
    cmp .local/bin/reflex-helper "$REFLEX_HELPER"
    echo sent >> "$HOME/log"
    cp fixture .local/bin/reflex-helper ;;
esac
""")
    hc.chmod(0o700)
    env = dict(HOME=temp, PATH=temp + ":/usr/bin:/bin",
               REFLEX_HELPER=os.environ.get("REFLEX_HELPER", str(script.parent.parent / "build/reflex-helper")))
    for _ in range(2):
        result = subprocess.check_output([script, "machine", "sessions", "test"], env=env)
        assert json.loads(result) == {"up": 800, "agents": []}
        assert binary.is_file()
    assert (home / "log").read_text() == "sent\n"
print("Machine session probe passed")
