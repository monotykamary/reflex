"""Exercise the desktop launcher without connecting a display or starting capture."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest


LAUNCH = (Path(__file__).resolve().parents[1] / "daemon/native/src/desktop/launch.sh").read_text()


class ViewerLaunch(unittest.TestCase):
    def launch(self, state="off", resize=True, readonly=False, mode="on,1920x1080", screen_id="13"):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            stub = root / "betterdisplay"
            stub.write_text("""#!/bin/sh
[ -z "${VOXL_PASSWORD:-}" ] || exit 91
echo "$*" >> "$LOG"
case "$*" in
  *-identifier=displayID) echo "$SCREEN_ID" ;;
  *-connected) echo "$STATE" ;;
  *-resolution*) echo "$MODE" ;;
esac
""")
            stub.chmod(0o700)
            # Run only the viewer setup block, with fake host utilities and a
            # sentinel that stands in for the long-running Voxl process.
            script = LAUNCH.split('port=$1;')[1].split('vpid=$!')[0]
            script = 'port=$1;' + script.replace('/Applications/BetterDisplay.app/Contents/MacOS/BetterDisplay', str(stub))
            script = script.replace('/usr/bin/defaults read dev.reflex.app viewerScreenTag', 'echo 17')
            script = script.replace('/usr/bin/pgrep', 'true').replace('sleep "$delay"', ':')
            script = script.replace('/Library/Audio/', '/nonexistent/')
            script = 'os=Darwin; bin=echo; exec 3</dev/null\n' + script + '\nwait\n'
            log = root / "commands"
            log.touch()
            result = subprocess.run(
                ["sh", "-c", script, "test", "10000", "test", str(int(readonly)),
                 *(["--enable-resize"] if resize else [])],
                env=dict(os.environ, VOXL_PASSWORD="fixture", LOG=str(log), STATE=state,
                         MODE=mode, SCREEN_ID=screen_id),
                capture_output=True, text=True, timeout=5,
            )
            return result, log.read_text()

    def test_connect_and_release_only_owned_display(self):
        for mode in ("on,1920x1080", "1920x1080,on"):
            result, calls = self.launch(mode=mode)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("--display=13", result.stdout)
            self.assertIn("-connected=on", calls)
            self.assertIn("-connected=off", calls)
            self.assertNotIn("-resolution=", calls)

    def test_never_reconfigure_an_existing_display(self):
        result, calls = self.launch(state="on")
        self.assertIn("--display=13", result.stdout)
        self.assertNotIn("set ", calls)

    def test_never_fall_back_to_physical_display_if_connection_fails(self):
        result, calls = self.launch(screen_id="0")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("VOXL_ERR:viewer_display", result.stderr)
        self.assertIn("-connected=off", calls)
        self.assertFalse(result.stdout)

    def test_read_only_and_fixed_streams_leave_displays_alone(self):
        for options in (dict(readonly=True), dict(resize=False)):
            result, calls = self.launch(**options)
            self.assertEqual(result.returncode, 0)
            self.assertNotIn("--display=", result.stdout)
            self.assertFalse(calls)


if __name__ == "__main__":
    unittest.main()
