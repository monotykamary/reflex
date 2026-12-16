# Reflex for Android

Install the signed **Reflex-Android-Control.apk** from [GitHub Releases](https://github.com/monotykamary/reflex/releases/latest) on Android 11 or newer. Use Reflex 0.1.239 or later on the Mac. Keep Android System WebView current. The app uses the same mobile web interface served by your Mac.

The APK includes the mobile workspace, screen sharing, playback audio and remote control. Install it over either previous edition to keep your pairing. Remote input stays off until you grant Accessibility access and choose **Allow remote control** for a share. Keep Google Play Protect enabled.

## Connect

1. Connect the Mac and phone to the same Tailscale network. Enable HTTPS in Reflex → Settings → Phone.
2. On the Mac, open **Desktops → Pair QR**. Open Reflex on Android, tap **Scan QR code**, and point the camera at the code. You can also open a QR image or paste the HTTPS pairing link. Confirm that the displayed Tailscale hostname belongs to your Mac. Pairing grants access to your Reflex sessions. The app remembers your Mac after a successful exchange. The one-time code expires after ten minutes. If the session is revoked, the app data is cleared or the Mac’s address changes, pair again.
3. Open **Desktops → Pair QR → Mirror Android** on the paired Mac or **Desktops → View Android phone** in Reflex web. Reflex 0.1.243 and later display a one-time viewer QR code. It expires after two minutes. Starting with Reflex 0.1.260, scanning this viewer QR with a regular camera opens the latest GitHub release. Download **Reflex-Android-Control.apk** there, then use the app to scan a fresh code. The separate **Pair Phone** QR still opens your Mac.
4. In Android 1.1.4 or later, open **Settings → Android → Manage → Scan to share**. You can also press Back at the app root to open the phone menu. Scan the viewer QR you opened yourself, choose your options and approve Android’s capture prompt. The viewer connects automatically. To use a PIN instead, select **Enter PIN instead** in the viewer and **Share with PIN** on the phone (**Share screen** in older apps). Type or paste both groups of four digits.
5. Move the pointer to the top edge to reveal the floating controls. If you chose **Include app audio** on the phone, click the speaker to listen. Click again to mute. The green speaker means audio is on. Android 1.1.2 and later pause playback capture while muted. Earlier versions mute only in the viewer.
6. To finish, click **Disconnect**, choose **Stop sharing** in the phone menu or use the Android sharing notification. Turning off the screen also stops the session. Start a new share to reconnect.

## View a machine in fullscreen

Open Desktops and start a Mac or Linux desktop stream. Tap **Toggle fullscreen** in the streaming controls. Swipe from a screen edge to reveal the system controls. Use Android Back to return to the same stream without disconnecting.

## Control and privacy

Remote input requires enabling **Reflex phone control** in Android Accessibility settings. After enabling the service, return to the app and start sharing again. Only enable this on a trusted phone and Mac. If Android or your administrator blocks the service, use view only. The service can inspect focused text and send actions across apps. Disable it in Settings when no longer needed.

Click to tap, hold and release to long press, drag to swipe, scroll to swipe vertically, or right-click for Back. Gestures run on release. Click an editable field to type or paste plain text. Android accessibility support varies by app. Password fields, custom editors, hardware shortcuts and multitouch have limitations. The toolbar provides Back, Home and Recents.

Reflex keeps the display awake while waiting for a viewer and while sharing, even in other apps. The display may dim. Locking the phone still stops sharing. Protected content may be blank. Apps can disallow playback capture. The audio option requests Android's recording permission for playback capture. The mirror never substitutes a microphone. Web desktop camera and microphone passthrough have their own permission prompts.

## Build

Use JDK 17, Android SDK 35 and Gradle 8.11.1. From the `android` directory run `gradle testReleaseUnitTest assembleRelease lintRelease`. The Android workflow uploads one unsigned APK in the `reflex-android` artifact. Increment `versionCode` before each release. Sign with the existing signing key using Android SDK Build Tools `apksigner` and verify with `apksigner verify --verbose --print-certs`. Publish only **Reflex-Android-Control.apk** and include its SHA-256 digest in the release checksums.

The companion initiates a secure WebSocket to the paired Mac. Reflex matches one authenticated viewer per share and relays the stream in memory. Video and audio use voxl framing. The viewer uses the voxl-server 0.4.1 worker adapted for single-use sessions (see web/phone-LICENSE.txt), plus Android gesture and navigation messages. The Android service uses MediaProjection and MediaCodec. It requires neither ADB nor a voxl executable on the phone.
