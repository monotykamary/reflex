# Reflex for Android

Install the signed **Reflex-Android.apk** from [GitHub Releases](https://github.com/monotykamary/reflex/releases/tag/v0.1.241) on Android 11 or newer. Use Reflex 0.1.239 or later on the Mac. Keep Android System WebView current. The app uses the same mobile web interface served by your Mac.

The standard APK supports the mobile workspace, viewing your Android screen and optional playback audio. It has no Accessibility service. **Reflex-Android-Control.apk** adds remote input and declares an Accessibility service. The two editions use the same app ID and signing certificate, so install only one. Update in place to retain your pairing. Keep Google Play Protect enabled. If it blocks Control, use the standard edition.

## Connect

1. Connect the Mac and phone to the same Tailscale network. Enable HTTPS in Reflex → Settings → Phone.
2. On the Mac, open **Desktops → Pair QR**. Open Reflex on Android, tap **Scan QR code**, and point the camera at the code. You can also open a QR image or paste the HTTPS pairing link. Confirm that the displayed Tailscale hostname belongs to your Mac. Pairing grants access to your Reflex sessions. The app remembers your Mac after a successful exchange. The one-time code expires after ten minutes. If the session is revoked, the app data is cleared or the Mac’s address changes, pair again.
3. Open **Settings → Android → Manage → Share screen** in the mobile workspace. You can also press Back at the app root to open the phone menu. Choose your options and approve Android’s capture prompt for each new session.
4. On the Mac, open **Desktops → Android**. In Reflex web, use **Desktops → View Android phone**. Type or paste the two groups of four digits shown on the phone within two minutes. Use an up-to-date Chromium browser with WebCodecs.
5. To finish, click **Disconnect**, choose **Stop sharing** in the phone menu or use the Android sharing notification. Turning off the screen also stops the session. Start a new share to reconnect.

## View a machine in fullscreen

In either Android edition, open Desktops and start a Mac or Linux desktop stream. Tap **Toggle fullscreen** in the streaming controls. Swipe from a screen edge to reveal the system controls. Use Android Back to return to the same stream without disconnecting.

## Control and privacy

In the Control edition, remote input requires enabling **Reflex phone control** in Android Accessibility settings. Return to the app and choose Share screen again after enabling the service. Only enable this on a trusted phone and Mac. If Android or your administrator blocks the service, use view only. The service can inspect focused text and send actions across apps. Disable it in Settings when no longer needed.

Click to tap, hold and release to long press, drag to swipe, scroll to swipe vertically, or right-click for Back. Gestures run on release. Click an editable field to type or paste plain text. Android accessibility support varies by app. Password fields, custom editors, hardware shortcuts and multitouch have limitations. The toolbar provides Back, Home and Recents.

Keep the phone awake and unlocked. Protected content may be blank. Apps can disallow playback capture. The audio option requests Android's recording permission for playback capture. The mirror never substitutes a microphone. Web desktop camera and microphone passthrough have their own permission prompts.

## Build

Use JDK 17, Android SDK 35 and Gradle 8.11.1. From the android directory run `gradle testStandardReleaseUnitTest testControlReleaseUnitTest assembleRelease lintStandardRelease lintControlRelease`. The Android workflow uploads two unsigned release APKs. Sign each separately with Android SDK Build Tools `apksigner` and verify with `apksigner verify --verbose --print-certs`. Use the same private signing key and increment versionCode for updates.

The companion initiates a secure WebSocket to the paired Mac. Reflex matches one authenticated viewer per share and relays the stream in memory. Video and audio use voxl framing. The viewer uses the voxl-server 0.4.1 worker adapted for single-use sessions (see web/phone-LICENSE.txt), plus Android gesture and navigation messages. The Android service uses MediaProjection and MediaCodec. It requires neither ADB nor a voxl executable on the phone.
