"""Exercise the desktop launcher without connecting a display or starting capture."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


LAUNCH = (Path(__file__).resolve().parents[1] / "daemon/native/src/desktop/launch.sh").read_text()


class ViewerLaunch(unittest.TestCase):
    def launch(self, state="off", resize=True, readonly=False, mode="on,1920x1080", screen_id="13",
               tag="17", helper="fail", display=None, mirror="1", hidpi=""):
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
            lease = root / "lease"
            lease.write_text("""#!/bin/sh
[ -z "${VOXL_PASSWORD:-}" ] || exit 91
[ "$2" = "$PPID" ] && [ "$4" = 120 ] || exit 92
if [ "$1" = "--hidpi" ]; then
  [ -n "$HIDPI" ] || exit 1
  HELPER=$HIDPI
  echo "hidpi $3" >> "$LOG"
else
  [ "$1" = "--hold" ] || exit 93
  echo "hold $3" >> "$LOG"
fi
[ "$HELPER" != fail ] || exit 1
trap 'echo released >> "$LOG"; exit 0' TERM
echo "$HELPER"
while :; do sleep 0.05; done
""")
            lease.chmod(0o700)
            # Run only the viewer setup block, with fake host utilities and a
            # sentinel that stands in for the long-running Voxl process.
            script = LAUNCH.split('port=$1;')[1].split('vpid=$!')[0]
            script = 'port=$1;' + script.replace('/Applications/BetterDisplay.app/Contents/MacOS/BetterDisplay', str(stub))
            script = script.replace('/usr/bin/defaults read dev.reflex.app viewerScreenTag', 'echo "$TAG"')
            script = script.replace('/usr/bin/defaults read dev.reflex.app viewerMirror', 'echo "$MIRROR"')
            script = script.replace('/usr/bin/pgrep', 'true').replace('sleep "$delay"', ':')
            script = script.replace('/Library/Audio/', '/nonexistent/')
            script = 'os=Darwin; bin=echo; exec 3</dev/null\n' + script + '\nwait "$!"\n'
            log = root / "commands"
            log.touch()
            result = subprocess.run(
                ["sh", "-c", script, "test", "10000", "test", str(int(readonly)),
                 *(["--enable-resize", "--framerate=120"] if resize else []),
                 *([f"--display={display}"] if display else [])],
                env=dict(os.environ, VOXL_PASSWORD="fixture", LOG=str(log), STATE=state,
                         MODE=mode, SCREEN_ID=screen_id, TAG=tag, MIRROR=mirror,
                         REFLEX_VIEWER_HELPER=str(lease), HELPER=helper, HIDPI=hidpi),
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

    def test_app_only_hidpi_on_existing_selected_and_physical_displays(self):
        result, calls = self.launch(state="on", hidpi="13")
        self.assertIn("--display=13", result.stdout)
        self.assertIn("hidpi 13\nreleased", calls)
        self.assertNotIn("set ", calls)
        result, calls = self.launch(tag="", mirror="0", hidpi="1")
        self.assertNotIn("--display=", result.stdout)
        self.assertIn("hidpi 0\nreleased", calls)
        self.assertIn("REFLEX_VIEWER:temporary", result.stderr)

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

    def test_automatic_virtual_source_and_release(self):
        result, calls = self.launch(tag="", helper="41")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("--display=41", result.stdout)
        self.assertIn("REFLEX_VIEWER:temporary", result.stderr)
        self.assertEqual(calls.splitlines(), ["hold 0", "released"])

    def test_stale_tag_needs_a_verified_replacement_or_fails_closed(self):
        result, calls = self.launch(screen_id="0", helper="41")
        self.assertIn("--display=41", result.stdout)
        self.assertLess(calls.index("-connected=off"), calls.index("hold 0"))
        self.assertEqual(calls.count("-connected=off"), 1)
        result, calls = self.launch(state="missing", helper="41")
        self.assertIn("--display=41", result.stdout)
        self.assertNotIn("set ", calls)
        result, calls = self.launch(state="missing", mirror="0", helper="41")
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("hold", calls)
        self.assertFalse(result.stdout)

    def test_release_mirror_before_betterdisplay_disconnect(self):
        result, calls = self.launch(helper="13")
        self.assertIn("--display=13", result.stdout)
        self.assertIn("hold 13", calls)
        self.assertLess(calls.index("released"), calls.index("-connected=off"))

    def test_missing_or_unusable_virtual_source_falls_back(self):
        for helper in ("fail", "invalid", "0"):
            result, calls = self.launch(tag="", helper=helper)
            self.assertEqual(result.returncode, 0)
            self.assertNotIn("--display=", result.stdout)
            self.assertNotIn("REFLEX_VIEWER:temporary", result.stderr)
            self.assertIn("hold 0", calls)

    def test_explicit_display_and_preferences_win(self):
        result, calls = self.launch(display=23, helper="41")
        self.assertIn("--display=23", result.stdout)
        self.assertEqual(result.stdout.count("--display="), 1)
        self.assertFalse(calls)
        result, calls = self.launch(state="on", helper="41")
        self.assertIn("--display=13", result.stdout)
        self.assertNotIn("hold", calls)
        result, calls = self.launch(mirror="0", tag="", helper="41")
        self.assertNotIn("--display=", result.stdout)
        self.assertFalse(calls)

    @unittest.skipUnless(sys.platform == "darwin", "requires macOS CoreGraphics")
    def test_windowserver_layouts(self):
        with tempfile.TemporaryDirectory() as tmp:
            binary = Path(tmp) / "layout-test"
            source = Path(__file__).with_name("test-viewer-layout.m")
            subprocess.run(["xcrun", "clang", "-fobjc-arc", "-Wall", "-Werror",
                            "-framework", "Foundation", "-framework", "CoreGraphics",
                            source, "-o", binary], check=True)
            subprocess.run([binary], check=True)

    def test_read_only_and_fixed_streams_leave_displays_alone(self):
        for options in (dict(readonly=True), dict(resize=False)):
            result, calls = self.launch(**options)
            self.assertEqual(result.returncode, 0)
            self.assertNotIn("--display=", result.stdout)
            self.assertFalse(calls)


if __name__ == "__main__":
    unittest.main()
