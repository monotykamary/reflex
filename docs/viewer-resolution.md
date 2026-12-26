# Match viewer resolution on macOS

Enable **Match viewer resolution** in desktop quality settings before starting a writable stream. Update Reflex on both the hub and the streaming Mac. Direct launches and SSH relays pass the preference for the session without changing the target Mac's saved settings.

Reflex compares the viewer's width and height with the selected display's available modes in both portrait and landscape. It favors the aspect ratio that leaves the least unused space. If a mode needs more than 1.5× enlargement, a sharper mode can win despite a slightly wider border. Among similar matches, Reflex favors the size closest to the request. **Resize scale** changes the requested pixel density. **Capture scale** and the capture pixel budget determine which modes can stream.

Voxl 0.4.1 reports the usable modes for each display at the current HiDPI setting and refresh rate. Reflex requests the selected mode's exact streamed dimensions, rounded to even pixels. Voxl applies it for the lifetime of the streaming process. With older builds that omit the mode list, Reflex enlarges small requests proportionally and Voxl chooses a mode that fits. Read-only streams leave the display unchanged.

## BetterDisplay on a headless Mac or MacBook Air

A physical display with only widescreen modes cannot fill a portrait phone without cropping or distortion. Use a dedicated BetterDisplay virtual screen for these viewers. A headless Mac needs an active screen before streaming can start.

1. Run `scripts/betterdisplay-viewer.sh` on the streaming Mac, or `ssh mini 'bash -s' < scripts/betterdisplay-viewer.sh` from this repo. The read-only check lists each active display's eligible modes using the default capture budget. For a custom stream, set `CAPTURE_SCALE` and `MAX_CAPTURE_PIXELS` to its values before running the check.
2. Save the virtual screen's current settings, including its resolution list and refresh rates. Run `scripts/betterdisplay-viewer.sh --modes` to print suggested dimensions. The 32 entries include 720p, 1080p, 1440p, 4K and paired orientations for phones, tablets and foldables. Longer custom lists can prevent virtual screens from reconnecting.
3. In BetterDisplay enable HiDPI and a custom resolution list. Merge the suggestions with any existing custom modes. For a dedicated virtual screen, `scripts/betterdisplay-viewer.sh --configure 'Reflex Viewer'` replaces the list on the named screen. Use a unique name. For a connected screen the display and virtual screen names must match. The script checks the BetterDisplay response and reconnects a previously connected screen if needed. It restores the active resolution, HiDPI setting and refresh rate if reconnecting changes them. Keep a second access path available because reconnection can interrupt a remote session.
4. Reconnect the virtual screen if necessary, repeat the check and start a fresh stream. Select that screen in the viewer's display menu or make it the main display for new sessions. Rotate the phone, resize the viewer and check the selected display's active dimensions. The desktop should retain its proportions.

If portrait modes are missing, check whether the virtual screen has a fixed aspect ratio, whether macOS allows those modes as usable desktops at the current refresh rate, and whether the pixel budget permits them. Some Macs reject portrait modes narrower than 800 logical points. At 2× capture, an 800×1732 logical mode exceeds the default 4,096,000 pixel budget. Start with a 1920×1080 logical desktop and automatic capture scale, or set capture scale to 1.4 for the default budget. For the low-bandwidth budget try 1.15. When no exact mode is available, a narrow border may remain.

Restore the saved resolution list and original main display to undo the virtual display setup.

## An independent viewer on a laptop

For a portrait desktop without changing the built-in panel, create a dedicated BetterDisplay virtual screen named **Reflex Viewer**. Enable HiDPI, apply the custom list above and disconnect that screen. With BetterDisplay running, opt the streaming Mac into using that screen for writable matched streams.

```sh
bd=/Applications/BetterDisplay.app/Contents/MacOS/BetterDisplay
tag=$("$bd" get -objectType=virtualScreen -name="Reflex Viewer" -identifier=tagID)
case "$tag" in
    ""|0|*[!0-9]*) echo "Check the virtual screen name and BetterDisplay CLI settings." ;;
    *) defaults write dev.reflex.app viewerScreenTag -int "$tag" ;;
esac
```

The launcher uses the local BetterDisplay tag to find the screen's current CoreGraphics ID. It connects a disconnected viewer at 1920×1080 HiDPI before starting Voxl and disconnects it when the process exits. It leaves a previously connected viewer online. Existing windows stay on the laptop. Move them to the viewer as needed. A second screen can change where new windows open. If the screen is unavailable, the launch fails to avoid streaming the wrong desktop.

To stop selecting the dedicated viewer, run `defaults delete dev.reflex.app viewerScreenTag` on the streaming Mac. Stop any current stream first. Disconnect the virtual screen manually if a forced shutdown left it active. The headless Minis use their existing main virtual screens and do not need this preference.
