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

Start a second copy of the fixture over HTTPS in the same temporary directory. Use OpenSSL 3 to create a one-day certificate for loopback.

```sh
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=127.0.0.1 \
  -addext 'subjectAltName=IP:127.0.0.1' -keyout test.key -out test.crt
REFLEX_FIXTURE_TLS=1 REFLEX_ANDROID_FIXTURE_TOKEN=parity bun server.js
```

In an isolated job tree run `npm ci --prefix mobile`. Copy only `test.crt` to `android/src/debug/res/raw/test_cert.crt`. In a debug copy of `res/xml/network_security_config.xml`, replace the user certificate source with `@raw/test_cert`. Keep cleartext disabled. For this synthetic fixture only, insert the following line before the cookie lookup in MainActivity's applyShellMode.

```kt
if (host == "https://127.0.0.1:17992") CookieManager.getInstance().setCookie(host, "reflex_session=parity; Path=/; Secure; HttpOnly")
```

Build with `gradle assembleDebug` in `android` and transfer the APK as `parity.apk`. Keep all test credentials and changes out of distribution builds.

The native script writes a loopback pairing to the disposable emulator and forwards port 17992 to the TLS fixture on 17994. Check that opening **Review mobile layout** requests `term.js`, `optimistic-echo.js` and a terminal socket. Verify the last numbered line and prompt remain visible when you toggle the keyboard. Tap Back to return to Agents. Open Feed from Profiles and verify both the Feed arrow and Android Back return to Profiles. Open Desktops and check **Share this phone**. Open Fixture Mac and verify the controls appear without the bottom tabs. The simulated desktop has a blank canvas. Stop the TLS fixture and reopen Feed to check Retry, Open Classic Web App and Back.

If the debug signing key changes between workers, remove the previous test APK on the disposable emulator before installing the next one.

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

For a separate input check, leave the embedded Android terminal open and run `adb shell input keycombination 59 21`. Look for the Shift+Left input sequence `\u001b[1;2D` in the fixture output. Open the web keyboard with the keyboard button, scroll the shortcut strip to the end, and use + to save L followed by Return. Tap the new shortcut and verify a single input event containing `l\r`. This checks the transport. The fixture has no shell or Codex process.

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
