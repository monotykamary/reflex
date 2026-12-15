#!/bin/bash
# Fresh CI emulator only. Verify first-run navigation and gather screenshots for review.
set -euo pipefail
mkdir -p captures
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
image='system-images;android-35;google_apis;x86_64'
sdkmanager "$image" emulator >/dev/null
echo no | avdmanager create avd --force --name reflex --package "$image" --device pixel_6 >/dev/null
emulator -avd reflex -no-window -no-snapshot -no-audio -no-boot-anim -gpu swiftshader_indirect -camera-back emulated >captures/emulator.log 2>&1 &
pid=$!
trap 'adb logcat -d -s AndroidRuntime:E >captures/crash.log || true; adb emu kill || true; wait "$pid" || true' EXIT
timeout 150 adb wait-for-device
timeout 180 bash -c 'until adb shell getprop sys.boot_completed | grep -q 1; do sleep 2; done'
adb shell input keyevent 82
adb install -g build/outputs/apk/standard/debug/*.apk
adb shell am start -W dev.reflex.phone/.MainActivity
tap() {
    adb shell uiautomator dump /sdcard/reflex.xml >/dev/null
    adb exec-out cat /sdcard/reflex.xml > captures/"$1".xml
    adb exec-out screencap -p > captures/"$1".png
    read -r x y < <(python3 - "$1" "$2" <<'PY'
import sys,re,xml.etree.ElementTree as ET
nodes=ET.parse('captures/'+sys.argv[1]+'.xml').iter('node')
node=next(n for n in nodes if n.get('text') == sys.argv[2])
l,t,r,b=map(int,re.findall(r'\d+',node.get('bounds')))
print((l+r)//2,(t+b)//2)
PY
)
    adb shell input tap "$x" "$y"
    sleep 1
}
sleep 3
tap pair 'Scan QR code'
sleep 4
tap scanner Cancel
tap link 'Paste pairing link'
adb shell input text 'https://mini.example.ts.net:8443/?p=0123456789abcdef0123456789abcdef'
tap entry Continue
tap trust Cancel
grep -q 'mini.example.ts.net:8443' captures/trust.xml
