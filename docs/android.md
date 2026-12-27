# Reflex for Android

Install the signed **Reflex-Android-Control.apk** from [GitHub Releases](https://github.com/monotykamary/reflex/releases/latest) on Android 11 or newer. Update Reflex on your Mac and Android System WebView on your phone. Pairing, navigation, Agents, Ask, Profiles and Settings use the shared React Native interface bundled in the APK. The paired Mac serves Feed, Desktops, New / Resume and the same xterm.js terminal, keyboard and predictive typing as the web app. If your Mac or WebView needs an update, choose **Open Classic Web App** to use the version served by your Mac. Feed opens full screen. Use the arrow at the top left or Android Back to return to your previous tab.

The APK includes the mobile workspace, screen sharing, playback audio and remote control. Install it over either previous edition to keep your pairing. Remote input stays off until you grant Accessibility access and choose **Allow remote control** for a share. Keep Google Play Protect enabled.

## Prompt and feed notifications

Use Reflex 0.1.296 or later on the Mac and 1.1.9 or later for the Android app. Choose one delivery method per device to avoid duplicate alerts.

- **Android app** — Open **Settings → Connection and phone → Background alerts** and allow notifications. A quiet connection notification stays visible while Reflex listens to the paired Mac over Tailscale. Use the same menu to turn it off. Reopen Reflex after restarting the phone.
- **Web app** — Open Reflex over HTTPS and choose **Settings → Connection → Notifications → Turn on**. Allow notifications when prompted. The Mac needs internet access to the browser’s push service. The service receives encrypted alerts without prompt or feed text.

Tap an alert to open the feed. To test, put the phone app in the background and create a new user-directed Reflex post or trigger a new agent question. Existing unread items are skipped when monitoring starts.

## Code Keys

With Android 2.3.8 and Mac 0.1.359 or newer, connecting a Bluetooth or USB keyboard closes Code Keys and the desktop stream keyboard. Disconnect the keyboard to use touch typing again in the same session.

With Reflex for Android 1.1.8 and Mac 0.1.277 or newer, Code Keys uses Android’s keyboard tap feedback. Enable **Haptic feedback** in Reflex settings and touch feedback in Android settings. The phone must support haptics. Quick taps highlight the key immediately. Hold or swipe to see the magnified preview.

## Connect

1. Connect the Mac and phone to the same Tailscale network. Enable HTTPS in Reflex → Settings → Phone.
2. On the Mac, open **Desktops → Connect Phone**. Leave the panel open until you finish. Its QR code refreshes every two minutes. The iPhone camera opens Reflex Web. An Android camera offers **Install APK** or **Continue in browser**. Installing alone does not pair the phone.
3. In Reflex for Android 1.1.6 or later, tap **Scan QR code**. You can also open a QR image or paste the HTTPS link. Confirm the Tailscale hostname before pairing or switching Macs. Pairing opens your workspace and remembers your Mac. It does not start screen sharing.
4. To share later, reopen **Desktops → Connect Phone** on the Mac. On your paired phone, choose **Desktops → Share this phone → Scan to share**. Scan the current code, select your options and approve Android’s capture prompt. Only share with a viewer you opened yourself. For a PIN, choose **Enter PIN instead** on the Mac and **Share with PIN** on the phone. The separate **Desktops → View Android phone** viewer in Reflex Web still uses a sharing-only QR or PIN.
5. Move the pointer to the top edge to reveal the floating controls. If you chose **Include app audio** on the phone, click the speaker to listen. Click again to mute. The green speaker means audio is on. Android 1.1.2 and later pause playback capture while muted. Earlier versions mute only in the viewer.
6. To finish, click **Disconnect**, choose **Stop sharing** in the phone menu or use the Android sharing notification. Turning off the screen also stops the session. Start a new share to reconnect.

On the Mac, machine streams and Android mirrors open in their own windows by default. Use the green window button or the viewer’s fullscreen control. To use the default browser for both, enable **Settings → Phone → Stream Windows → Open in browser** before connecting. The browser has 30 seconds to pick up an Android share.

Android 1.1.7 remembers the audio and control switches separately for each Mac after you approve capture. Both start off for a new Mac. You can change them before each share. Android still asks for screen capture permission, and Reflex confirms remote control separately.

## Watch HDR feed videos

With Android 1.1.11 and Reflex 0.1.299 or later, tap the fullscreen button on a feed video to open the native Android player. Use **Mute** or **Unmute** for sound and Android Back to return to the same position in the feed. If native playback fails, tap fullscreen again to try the browser player.

The feed sends the original file. Inline playback uses the browser, and native fullscreen uses Media3 on a SurfaceView. An **HDR source** label means the browser detected PQ or HLG in a decoded frame. Browsers that do not expose this information can still play HDR. Actual brightness and color depend on the phone, decoder, display and display settings. Android may tone-map to SDR. Reflex does not create a separate SDR copy.

## View a machine in fullscreen

Open Desktops and start a Mac or Linux desktop stream. Tap **Toggle fullscreen** in the streaming controls. Swipe from a screen edge to reveal the system controls. Use Android Back to return to the same stream without disconnecting.

## Control and privacy

Remote input requires enabling **Reflex phone control** in Android Accessibility settings. After enabling the service, return to the app and start sharing again. Only enable this on a trusted phone and Mac. If Android or your administrator blocks the service, use view only. The service can inspect focused text and send actions across apps. Disable it in Settings when no longer needed.

Click to tap, hold and release to long press, drag to swipe, scroll to swipe vertically, or right-click for Back. Gestures run on release. Click an editable field to type or paste plain text. Android accessibility support varies by app. Password fields, custom editors, hardware shortcuts and multitouch have limitations. The toolbar provides Back, Home and Recents.

Reflex keeps the display awake while waiting for a viewer and while sharing, even in other apps. The display may dim. Locking the phone still stops sharing. Protected content may be blank. Apps can disallow playback capture. The audio option requests Android's recording permission for playback capture. The mirror never substitutes a microphone. Web desktop camera and microphone passthrough have their own permission prompts.

## Build

Use Node 22.11 or newer, JDK 17, Android SDK 35 and Gradle 8.11.1. Install the JavaScript dependencies from the repository root. Gradle bundles the JavaScript and logos for debug and release builds, so the phone works without a Metro server.

```sh
npm ci --prefix mobile
cd android
gradle testReleaseUnitTest assembleRelease lintRelease
```

The Android workflow uploads one unsigned APK in the `reflex-android` artifact. Increment `versionCode` before each release. Sign with the existing signing key using Android SDK Build Tools `apksigner` and verify with `apksigner verify --verbose --print-certs`. Publish only **Reflex-Android-Control.apk** and include its SHA-256 digest in the release checksums.

The companion initiates a secure WebSocket to the paired Mac. Reflex matches one authenticated viewer per share and relays the stream in memory. Video and audio use voxl framing. The viewer uses the voxl-server 0.4.1 worker adapted for single-use sessions (see web/phone-LICENSE.txt), plus Android gesture and navigation messages. The Android service uses MediaProjection and MediaCodec. It requires neither ADB nor a voxl executable on the phone.
