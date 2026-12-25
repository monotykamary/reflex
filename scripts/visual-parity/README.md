# Mobile visual review

Use a temporary directory on a Mac with Xcode, Bun, Python 3 and disposable simulators. The native test replaces the simulator's saved pairing. Use synthetic data only. The fixture listens on loopback port 17992.

1. Build the current web assets with `cd frontend && bun run build`. Transfer the resulting root `web/` directory, including ignored bundles, and the files in this directory to the temporary directory. Start `bun server.js` there.
2. Build for testing with the ReflexiOS scheme and the generic iOS Simulator destination on Apple Silicon. Transfer the generated `ReflexiOS*.xctestrun` and `Debug-iphonesimulator/*.app` from Build/Products, retaining their relative paths.
3. Create an iPhone and iPad mini with `xcrun simctl create` and write their UUIDs into files named `phone` and `tablet`. Boot them with `xcrun simctl bootstatus UUID -b`. Set the phone to dark appearance and tablet to light with `xcrun simctl ui UUID appearance dark` or `light`.
4. In the temporary directory run the following commands. The reference app loads the built web client in WKWebView, without Safari toolbars. Each UI test run records PNGs in its result bundle.

```sh
for device in phone tablet; do
  bash web.sh "$device"
  bash run.sh "$device"
  mkdir -p "review/$device"
  cp "$(cat latest-$device)"/screens/{web,ios}-*.png "review/$device/"
done
```

## Android

Use a disposable API 35 default ARM64 emulator with WebView Shell, 1080 × 2340 pixels, 420 dpi, English and three-button navigation. Set ANDROID_SERIAL to its emulator serial. The tap coordinates depend on this configuration.

For an isolated debug build on supercomputer, provide the native client libraries as for the Android build. In the throwaway job tree set MainActivity's nullable origin getter to `"http://127.0.0.1:17992"` and the cookie inside applyShellMode to `"reflex_session=parity"`. Permit cleartext only for 127.0.0.1 in the job's network security XML. Run assembleDebug and transfer the APK to the temporary directory as parity.apk. Keep this configuration out of distribution builds. If the debug signing key changes between workers, remove the previous test APK on the disposable emulator before installing the next one.

```sh
bash android.sh web
bash android.sh native
mkdir -p review/android
cp android-shots/*.png review/android/
(cd review && python3 ../report.py)
```

Open review/review.html. Inspect every pair and repeat after edits. Reject blank, loading, misrouted or cut-off captures. Compare the agent title and filters, feed tab visibility, text wrapping, comments avatar, keyboard visibility, first and last terminal lines, and the scroll position before and after the swipe. Browser chrome occupies the additional 192 pixels in the Android web screenshots. Timing, simulator status bars, and antialiasing can change between runs.

A passing UI test means the capture flow ran. Visual approval requires inspecting the pairs. This fixture covers portrait layouts with one agent and one text post. It does not verify real pairing, keyboard shortcuts, media posts, populated threads, rotation, or physical hardware.

Stop the fixture, remove the disposable devices and delete generated build and SDK files after retaining the report.

## Measuring terminal spacing

With ImageMagick available, run `(cd review && python3 ../measure.py)`. This measures median row pitch in physical pixels from the repeated numbered text. Compare the first and last visible lines as well. A small delta can accumulate across a full screen.

For a separate input check, leave the native Android terminal open and run `adb shell input keycombination 59 21`. Look for the Shift+Left input sequence `\u001b[1;2D` in the fixture output. Open KeyDeck with the keyboard button, scroll the shortcut strip to the end, and use + to save L followed by Return. Tap the new shortcut and verify a single input event containing `l\r`. This checks the transport. The fixture has no shell or Codex process.

## Checking for clipped terminal output

On the simulator host, use Vision to read the line numbers in the screenshots.

```sh
swiftc rows.swift -o rows
(cd review && ../rows phone/*terminal.png tablet/*terminal.png android/*terminal.png android/*keyboard.png android/*scroll.png)
```

The checker expects line 90 in each live capture. After scrolling back, it expects an earlier last line. OCR can miss text, so inspect any flagged image and confirm the prompt is visible under line 90. The script cannot verify cursor shape or identify every missing row.

## Comparing successive builds

Run `(cd review && python3 ../compare.py)` with ImageMagick on PATH. Each result is the mean absolute channel difference from the corresponding web capture, on a scale from 0 to 255. The script removes the fixed system insets for the three portrait devices above and the extra WebView Shell toolbar. It rejects a viewport mismatch. Change the inset constants if the test devices change.

Use the same fixtures, device models and appearance for both runs. Lower values indicate closer colors and placement at the pixel level. Review the overlays as well. A large blank area can dominate the score, and a single-pixel text shift can raise it even when text is legible. The score cannot establish complete parity.
