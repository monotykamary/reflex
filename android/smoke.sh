#!/bin/bash
# Fresh CI emulator only. Verify first-run navigation and gather screenshots for review.
set -euo pipefail
mkdir -p captures
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
image='system-images;android-35;google_apis;x86_64'
export ANDROID_AVD_HOME="$HOME/.android/avd"
mkdir -p "$ANDROID_AVD_HOME"
timeout 240 sdkmanager "$image" emulator >captures/sdk.log
echo no | avdmanager create avd --force --name reflex --package "$image" --device pixel_6
if [ ! -f "$ANDROID_AVD_HOME/reflex.ini" ]; then
    config=$(find "$HOME" -name reflex.ini -print -quit)
    test -n "$config"
    export ANDROID_AVD_HOME=$(dirname "$config")
fi
emulator -list-avds | grep -Fx reflex
adb start-server
emulator -avd reflex -no-window -no-snapshot -no-audio -no-boot-anim -gpu swiftshader -camera-back emulated >captures/emulator.log 2>&1 &
pid=$!
finish_emulator() {
    timeout 5 adb logcat -d -s AndroidRuntime:E >captures/crash.log || true
    if kill -0 "$pid" 2>/dev/null; then
        kill "$pid" || true
        timeout 10 tail --pid="$pid" -f /dev/null || kill -KILL "$pid" || true
    fi
    wait "$pid" || true
}
trap finish_emulator EXIT
for n in {1..60}; do
    kill -0 "$pid" || { tail -30 captures/emulator.log; exit 1; }
    if adb get-state 2>/dev/null | grep -qx device; then break; fi
    sleep 2
done
adb get-state | grep -qx device
timeout 180 bash -c 'until adb shell getprop sys.boot_completed | grep -q 1; do sleep 2; done'
adb shell input keyevent 82
adb install -g build/outputs/apk/debug/*.apk
adb shell am start -W dev.reflex.phone/.MainActivity
tap() {
    local attempt x y kind
    for attempt in {1..6}; do
        adb shell uiautomator dump /sdcard/reflex.xml >/dev/null
        adb exec-out cat /sdcard/reflex.xml > captures/"$1".xml
        read -r kind x y < <(python3 - "$1" "$2" <<'PY'
import sys,re,xml.etree.ElementTree as ET
nodes=list(ET.parse('captures/'+sys.argv[1]+'.xml').iter('node'))
# Slow CI boots can put the launcher ANR above the already running app.
# Only handle that specific system dialog. Never dismiss a Reflex failure.
launcher=any(n.get('resource-id')=='android:id/alertTitle' and
             n.get('text')=="Pixel Launcher isn't responding" for n in nodes)
if launcher:
    node=next((n for n in nodes if n.get('resource-id')=='android:id/aerr_close'),None)
else:
    node=next((n for n in nodes if sys.argv[2] in (n.get('text'),n.get('content-desc'))),None)
if node is None:
    print('wait')
else:
    l,t,r,b=map(int,re.findall(r'\d+',node.get('bounds')))
    print('launcher' if launcher else 'target',(l+r)//2,(t+b)//2)
PY
)
        if [[ $kind == wait ]]; then sleep 2; continue; fi
        adb exec-out screencap -p > captures/"$1".png
        if [[ $kind == launcher ]]; then
            mv "captures/$1.png" "captures/$1-launcher-$attempt.png"
            mv "captures/$1.xml" "captures/$1-launcher-$attempt.xml"
        fi
        adb shell input tap "$x" "$y"
        sleep 1
        if [[ $kind == target ]]; then return 0; fi
    done
    echo "Missing '$2' on $1 after $attempt attempts" >&2
    return 1
}
sleep 6
tap pair 'Scan QR code'
sleep 4
grep -q 'Open QR image' captures/pair.xml
grep -q 'Open Classic Web App' captures/pair.xml
tap scanner Cancel
tap link 'Paste pairing link'
# Avoid dropping keystrokes while the emulator is still starting the IME.
sleep 2
for part in 'https://' 'mini.' 'example.' 'ts.net' ':8443/?p=' 01234567 89abcdef 01234567 89abcdef; do
    adb shell input text "$part"
    sleep .3
done
tap entry Continue
tap trust Cancel
grep -q 'mini.example.ts.net:8443' captures/trust.xml

# A real WebView, using the same DOM API and WebChromeClient as the voxl viewer.
adb shell am start -W dev.reflex.phone/.FullscreenProbe
# UIAutomator may expose WebView as a single node. The full-page button
# reports DOM fullscreenchange events through the debug activity's title.
check_state() {
    sleep 2
    adb exec-out screencap -p > captures/"$1".png
    adb logcat -d -s FullscreenProbe:I > captures/"$1".log
    tail -1 captures/"$1".log | grep -F "$2"
}
read -r width height < <(adb shell wm size | awk -Fx '/Physical size/ {sub(/.*: /,"",$1); print $1, int($2)}')
tap_desktop() { adb shell input tap "$((width/2))" "$((height/2))"; }
sleep 3
check_state desktop 'Enter desktop'
tap_desktop
# A fresh API 35 emulator shows Android's first-use fullscreen tutorial.
# Acknowledge it before testing Back, which the tutorial would consume.
sleep 3
adb shell uiautomator dump /sdcard/reflex.xml >/dev/null
adb exec-out cat /sdcard/reflex.xml > captures/tutorial.xml
if grep -qi 'Got it' captures/tutorial.xml; then
    tap tutorial 'Got it'
elif adb shell dumpsys window windows | grep -i 'ImmersiveModeConfirmation' >/dev/null; then
    # System overlays can be excluded from the accessibility hierarchy.
    adb shell input tap "$((width*85/100))" "$((height*26/100))"
fi
check_state fullscreen 'Fullscreen 1'
adb shell input keyevent BACK
check_state restored 'Returned 2'
tap_desktop
check_state reenter 'Fullscreen 3'
tap_desktop
check_state normal 'Returned 4'

# Simulate an expired session on this disposable debug emulator. This checks
# that the bundled RN screens load offline and an action survives a tab change.
adb shell am force-stop dev.reflex.phone
adb shell run-as dev.reflex.phone mkdir -p shared_prefs
echo '<map><string name="origin">https://mini.example.ts.net</string></map>' |
    adb shell 'run-as dev.reflex.phone sh -c "cat > shared_prefs/phone.xml"'
adb shell am start -W dev.reflex.phone/.MainActivity
sleep 4
tap agents 'Select machine'
grep -q 'Attach image' captures/agents.xml
tap machines 'This Mac'
tap compose 'Ask your agents'
adb shell input text draftcheck
tap draft Send
tap failed-send Settings
grep -q 'draftcheck' captures/failed-send.xml
grep -q 'reach your Mac. Try again' captures/failed-send.xml
grep -q 'Cannot reach your Mac' captures/agents.xml
tap settings Dark
grep -q 'class="android.widget.Switch"' captures/settings.xml
adb shell run-as dev.reflex.phone cat shared_prefs/phone.xml | grep -q 'name="pref_appearance">dark<'
# The settings root is replaced by Feed, but the navigation root should
# survive both the full-screen WebView and the switch back to Settings.
react_roots() {
    adb shell dumpsys activity top | sed -n 's/.*ReactRootView{\([[:xdigit:]]*\) .*/\1/p'
}
react_roots > captures/settings-roots.txt
tap dark Feed
react_roots > captures/feed-roots.txt
tap feed Back
react_roots > captures/returned-roots.txt
grep -Fxf captures/settings-roots.txt captures/feed-roots.txt | grep -Fxf captures/returned-roots.txt
if grep -Eq '(content-desc|text)="(Agents|Feed|Desktops|Profiles|Settings)"' captures/feed.xml; then
    echo "Bottom tabs remained visible in Feed" >&2
    exit 1
fi
tap returned Profiles
grep -q 'Terminal theme' captures/returned.xml
tap profiles Feed
adb shell input keyevent BACK
tap restored-profiles Agents
grep -q 'No profiles on this machine yet' captures/restored-profiles.xml
tap home '+ New / Resume'
grep -q 'draftcheck' captures/home.xml
tap new Back
grep -q 'Open Classic Web App' captures/new.xml
