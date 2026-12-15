# Reflex for Android

Install the signed **Reflex-Android.apk** from [GitHub Releases](https://github.com/monotykamary/reflex/releases/tag/v0.1.239) on Android 11 or newer. Use Reflex 0.1.239 or later on the Mac. Keep Android System WebView current. The app uses the same mobile web interface served by your Mac.

## Connect

1. Connect the Mac and phone to the same Tailscale network. Enable HTTPS in Reflex → Settings → Phone.
2. On the Mac, open **Desktops → Pair QR**. Open Reflex on Android, choose **Pair**, and scan that QR or paste the HTTPS pairing link. Confirm that the displayed Tailscale hostname belongs to your Mac. Pairing grants access to your Reflex sessions.
3. On Android, choose **Share screen**. View only is the default. Optionally select supported app audio or remote control, then approve Android's capture prompt.
4. On the Mac, open **Desktops → Android**. In Reflex web, use **Desktops → View Android phone**. Enter the eight digits shown in the phone toolbar within two minutes. Use an up-to-date Chromium browser with WebCodecs.
5. To finish, click **Disconnect**, tap **Stop** in the app or use the Android sharing notification. Turning off the screen also stops the session. Start a new share to reconnect.

## Control and privacy

Control requires enabling **Reflex phone control** in Android Accessibility settings. Return to the app and choose Share screen again after enabling the service. Only enable this on a trusted phone and Mac. If Android or your administrator blocks the service, use view only. The service can inspect focused text and send actions across apps. Disable it in Settings when no longer needed.

Click to tap, hold and release to long press, drag to swipe, scroll to swipe vertically, or right-click for Back. Gestures run on release. Click an editable field to type or paste plain text. Android accessibility support varies by app. Password fields, custom editors, hardware shortcuts and multitouch have limitations. The toolbar provides Back, Home and Recents.

Keep the phone awake and unlocked. Protected content may be blank. Apps can disallow playback capture. The audio option requests Android's recording permission for playback capture. The mirror never substitutes a microphone. Web desktop camera and microphone passthrough have their own permission prompts.

## Build

Use JDK 17, Android SDK 35 and Gradle 8.11.1. From the android directory run `gradle testReleaseUnitTest assembleRelease lintRelease`. The Android workflow uploads an unsigned release APK. Sign it separately with Android SDK Build Tools `apksigner` and verify with `apksigner verify --verbose --print-certs`. Use the same private signing key and increment versionCode for updates.

The companion initiates a secure WebSocket to the paired Mac. Reflex matches one authenticated viewer per share and relays the stream in memory. Video and audio use voxl framing. The viewer uses the voxl-server 0.4.1 worker adapted for single-use sessions (see web/phone-LICENSE.txt), plus Android gesture and navigation messages. The Android service uses MediaProjection and MediaCodec. It requires neither ADB nor a voxl executable on the phone.
