#!/bin/bash
# Use only on the disposable API 35 emulator configured in README.md.
set -euo pipefail
[[ ${ANDROID_SERIAL:-} == emulator-* ]]
[[ $(adb shell wm size) == 'Physical size: 1080x2340' ]]
[[ $(adb shell wm density) == 'Physical density: 420' ]]
if [[ ${1:-} == web ]]; then
  adb reverse tcp:17992 tcp:17992
else
  adb reverse tcp:17992 tcp:17994
fi
adb shell cmd uimode night no
adb shell input keyevent 82
mkdir -p android-shots
cd android-shots
shot() {
  sleep 2
  adb exec-out screencap -p > "$1.png"
}
if [[ ${1:-} == web ]]; then
  # Give WebView Shell an extra 192 px for its title and URL bars.
  trap 'adb shell wm size reset' EXIT
  adb shell wm size 1080x2532
  for view in agents feed comments terminal; do
    hash=''
    if [[ $view == feed || $view == comments ]]; then hash='#feed'; fi
    adb shell am force-stop org.chromium.webview_shell
    adb shell "am start -a android.intent.action.VIEW -d 'http://127.0.0.1:17992/?t=demo&view=$view$hash' org.chromium.webview_shell"
    sleep 9
    shot "androidweb-$view"
  done
else
  adb install -r ../parity.apk
  adb shell am force-stop dev.reflex.phone
  adb shell run-as dev.reflex.phone mkdir -p shared_prefs
  echo '<map><string name="origin">https://127.0.0.1:17992</string></map>' |
    adb shell 'run-as dev.reflex.phone sh -c "cat > shared_prefs/phone.xml"'
  adb shell am start -n dev.reflex.phone/.MainActivity
  sleep 4
  shot android-agents
  adb shell input tap 340 2130
  sleep 4
  shot android-feed
  adb shell input tap 994 2054
  shot android-comments
  adb shell 'input keyevent BACK; sleep 1; input tap 80 130; sleep 2; input tap 430 560'
  sleep 2
  adb shell input tap 480 500
  shot android-terminal
  adb shell input keycombination 59 21
  adb shell input tap 900 150
  shot android-keyboard
  adb shell input tap 900 150
  sleep 2
  adb shell input swipe 520 440 520 1590 600
  shot android-scroll
fi
