# Desktop microphone and camera

Open an interactive desktop over HTTPS. Turn on **Mic** or **Cam** and grant the browser access to the device you want to share. Choose the virtual input in the meeting app on the destination desktop. Keep the meeting speakers on the normal output. Use headphones to reduce echo.

## macOS

On the destination Mac, open **Settings → Phone** or **Settings → Setup**. Click **Install** beside **Reflex Microphone** and approve the administrator prompt. Installation briefly interrupts Mac audio, so do this before a call. Enable the Reflex Camera extension for video.

Start a new interactive desktop session after installation. Turn on **Mic** and choose **Reflex Microphone** as the meeting input and **Reflex Camera** for video. Keep speakers on your usual output. Any app that plays sound to the Reflex Microphone output can feed the microphone.

The bundled Core Audio HAL driver publishes a 48 kHz mono loopback. When voxl starts, Reflex checks for a live output on the destination Mac. If unavailable, voxl can still use an existing loopback such as BlackHole 2ch. Select the device shown on the desktop card. If the driver is installed but missing from the list, use **Reload Audio** in Settings and restart the desktop session.

To remove the driver, move only `/Library/Audio/Plug-Ins/HAL/ReflexMicrophone.driver` to the Trash with administrator approval and restart the Mac. Removing the app alone leaves the system driver installed.

Run `scripts/test-microphone.sh` on macOS to build, stage and load the signed driver in a test process. The test checks the HAL interface, audio samples, gaps and restarts without modifying system audio. For a live check, install from the built app, record the virtual input in QuickTime while speaking through the remote client, then switch Mic off and verify silence.

## Linux and Instabox

The desktop user needs a running audio or camera service in the same session that launches voxl. Check `pactl info` and `pw-cli info 0` as that user. Installing packages by itself does not start a desktop session.

- For the microphone, use a PulseAudio server that supports `module-pipe-source` and install `pactl`. Reflex creates a private 48 kHz mono FIFO and a **Reflex_Microphone** source for each interactive desktop. It unloads that module when the desktop stops. A server without pipe-source support will have no microphone button.
- For video, Reflex first looks for a writable virtual V4L2 device labeled **Reflex Camera**. Use FFmpeg with a preconfigured v4l2loopback device for apps that require a /dev/video input. On a host that supports kernel modules, an administrator can load the installed module with `sudo modprobe v4l2loopback exclusive_caps=1 card_label="Reflex Camera"`. Reflex never loads kernel modules or writes to physical webcams.
- Without a loopback device, use PipeWire with a session manager such as WirePlumber and GStreamer. This path works with apps that read PipeWire cameras. On Debian the packages are `pipewire wireplumber gstreamer1.0-tools gstreamer1.0-pipewire gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav`. Turn on **Cam** before opening the meeting's device picker. Look for **Reflex_Camera** (`reflex_camera` in `pw-cli ls Node`).

The camera process receives H.264 or JPEG frames over the authenticated desktop camera socket and, for remote Linux desktops, a separate SSH stream. It stops on disconnect, source replacement, or desktop shutdown. Video is scaled to 1280 × 720. Refresh the meeting's camera list after switching codecs.

## Diagnosing choppy speech

Enable the live stats overlay with **Mic** on. It shows the proxy's buffered audio and estimated arrival jitter in milliseconds. Stalls count occasions when the queue ran dry. Concealed and dropped counts are in 20 ms frames. These numbers describe the Reflex proxy only. They exclude the device queue, subsequent SSH transport and the meeting service.

The proxy runs at a fixed 1× rate. Each 20 ms frame carries 960 samples at 48 kHz. It never stretches or resamples speech to chase the queue. To reduce accumulated delay it can skip whole frames of digital silence. At the hard queue limit it drops the oldest frame, which can cause a skip during sustained congestion.

The proxy starts with three frames, primes voxl with two, and adjusts the target up to six frames under jitter. It caps its queue at eight frames to avoid replaying a long backlog. With libopus available to reflexd, up to two missing frames per stall use Opus prediction. PCM input fades out during a gap. Without libopus, encoded packets still get paced and voxl decodes them. Long stalls can still interrupt speech. The desktop audio buffer setting controls sound coming back to the viewer.

## Verification

Build the frontend before running the daemon tests. To exercise native decoding and both camera codecs, run `REFLEX_TEST_OPUS=1 REFLEX_TEST_PIPEWIRE=1 bun test tests/media.test.ts` from `daemon/` in a disposable Linux desktop with the packages above, FFmpeg, libopus and no dedicated V4L2 device. The integration tests publish synthetic video and read three frames through a second GStreamer process.
