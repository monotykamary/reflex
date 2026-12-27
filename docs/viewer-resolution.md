# Match viewer resolution on macOS

Enable **Match viewer resolution** in desktop quality settings before starting a writable stream. Update Reflex on both the hub and the streaming Mac. Direct launches and SSH relays pass the preference for the session without changing the target Mac's saved settings.

Reflex compares the viewer's width and height with the selected display's available modes in both portrait and landscape. It favors the aspect ratio that leaves the least unused space. If a mode needs more than 1.5× enlargement, a sharper mode can win despite a slightly wider border. Among similar matches, Reflex favors the size closest to the request. **Resize scale** changes the requested pixel density. Matched Mac sessions use the display’s native backing scale with an 8,294,400-pixel capture budget. Saved **Capture scale** and pixel budget settings still apply to fixed-size and read-only streams.

For a physical or virtual screen, Reflex looks for a 2× HiDPI mode at the existing refresh rate, including 120 Hz. It keeps a suitable active mode or temporarily selects the closest available logical size within 2% of the original aspect ratio. It leaves existing mirror groups alone. When no suitable mode exists, capture falls back to the available native scale within the pixel budget. Upscaling a 1× source cannot recover text detail. The temporary setting ends with the stream and does not change the Mac’s saved display preferences.

A 1920×1080 HiDPI desktop sends 3840×2160 pixels. In portrait, 800×1732 points sends 1600×3464 pixels. These larger frames can require more encoder time and bandwidth. A 120 Hz display mode does not guarantee 120 frames per second. The stream frame rate and encoder capacity also matter.

Voxl 0.4.1 reports the usable modes for each display at the current HiDPI setting and refresh rate. Reflex requests the selected mode's exact streamed dimensions, rounded to even pixels. Voxl applies it for the lifetime of the streaming process. With older builds that omit the mode list, Reflex enlarges small requests proportionally and Voxl chooses a mode that fits. Read-only streams leave the display unchanged.

## Share the Mac’s main desktop in portrait

On a Mac with a single active built-in panel and no suitable portrait modes, a writable matched stream temporarily creates a virtual display. The virtual display becomes the mirror source. The built-in panel shows the same desktop as the phone, including the Mac’s existing windows. The local picture may have side borders in portrait. macOS can move or resize windows when the display shape changes.

The helper uses an app-only CoreGraphics configuration. Stopping the desktop releases it. Closing the last viewer gives it about five seconds to reconnect. A stream that never gets a viewer times out after about 30 seconds. If the launcher dies, the helper exits and WindowServer reverts its configuration. The helper never saves a display arrangement. To leave the panel alone, stop the stream and run `defaults write dev.reflex.app viewerMirror -bool false` on the streaming Mac. Run `defaults delete dev.reflex.app viewerMirror` to restore automatic behavior.

The signed `reflex-viewer` helper ships with the Mac app. It checks for the non-public `CGVirtualDisplay` classes at runtime. macOS can change or remove them. If the helper or the necessary modes are unavailable, Reflex uses the original display and its supported modes unless a dedicated screen is required below. An explicit Voxl `--display` always takes priority. Automatic mirroring skips existing mirror sets, multi-monitor arrangements, external-only setups and headless virtual screens. The same rules apply on a remote Mac. A direct SSH launch looks for the helper in `/Applications/Reflex.app/Contents/Resources`. A relay uses the helper next to the remote daemon.

To check support without creating a display, run `/Applications/Reflex.app/Contents/Resources/reflex-viewer --check`. The output reports whether the virtual display APIs are present (`virtual`), whether the panel arrangement allows mirroring (`eligible`), and whether the Mac can start a standalone screen (`headless`). The helper’s `--modes` option lists proposed logical dimensions. macOS decides which modes are usable.

## BetterDisplay on a headless Mac or a dedicated screen

On a Mac with a logged-in console session and **zero online and active displays**, Reflex can create a temporary standalone display for a writable matched stream. The helper checks for a null main display, successful empty display queries and a logged-in WindowServer session before creation. It verifies that the temporary screen is the sole active main display with portrait modes before capture starts. The same five-second reconnect and 30-second startup limits apply. Disabling automatic mirroring also disables automatic creation.

A Mac that reports a placeholder screen, a sleeping display, a hardware emulator or an existing virtual desktop keeps its current arrangement. If the temporary screen is unavailable, use an active BetterDisplay screen with portrait and landscape modes. A persistent virtual screen can also provide a separate workspace.

1. Run `scripts/betterdisplay-viewer.sh` on the streaming Mac, or `ssh mini 'bash -s' < scripts/betterdisplay-viewer.sh` from this repo. The read-only check lists each active display's eligible modes using the matched capture budget. For a fixed-size custom stream, set `CAPTURE_SCALE` and `MAX_CAPTURE_PIXELS` to its values before running the check.
2. Save the virtual screen's current settings, including its resolution list and refresh rates. Run `scripts/betterdisplay-viewer.sh --modes` to print suggested dimensions. The 32 entries include 720p, 1080p, 1440p, 4K and paired orientations for phones, tablets and foldables. Longer custom lists can prevent virtual screens from reconnecting.
3. In BetterDisplay enable HiDPI and a custom resolution list. Merge the suggestions with any existing custom modes. For a dedicated virtual screen, `scripts/betterdisplay-viewer.sh --configure 'Reflex Viewer'` replaces the list on the named screen. Use a unique name. For a connected screen the display and virtual screen names must match. The script checks the BetterDisplay response and reconnects a previously connected screen if needed. It restores the active resolution, HiDPI setting and refresh rate if reconnecting changes them. Keep a second access path available because reconnection can interrupt a remote session.
4. Reconnect the virtual screen if necessary, repeat the check and start a fresh stream. Select that screen in the viewer's display menu or make it the main display for new sessions. Rotate the phone, resize the viewer and check the selected display's active dimensions. The desktop should retain its proportions.

If portrait modes are missing, check whether the virtual screen has a fixed aspect ratio, whether macOS allows those modes as usable desktops at the current refresh rate, and whether the pixel budget permits them. Some Macs reject portrait modes narrower than 800 logical points. A 1920×1080 logical desktop at 2× fits the matched capture budget and leaves room for the phone and tablet modes. When no exact mode is available, a narrow border may remain.

Restore the saved resolution list and original main display to undo the virtual display setup.

## Select a specific BetterDisplay screen

Create a dedicated BetterDisplay virtual screen named **Reflex Viewer**. For an independent desktop with its own windows, turn off automatic mirroring as described above. Enable HiDPI, apply the custom list above and disconnect that screen. With BetterDisplay running, opt the streaming Mac into using that screen for writable matched streams.

```sh
bd=/Applications/BetterDisplay.app/Contents/MacOS/BetterDisplay
tag=$("$bd" get -objectType=virtualScreen -name="Reflex Viewer" -identifier=tagID)
case "$tag" in
    ""|0|*[!0-9]*) echo "Check the virtual screen name and BetterDisplay CLI settings." ;;
    *) defaults write dev.reflex.app viewerScreenTag -int "$tag" ;;
esac
```

The launcher uses the local BetterDisplay tag to find the screen's current CoreGraphics ID. It connects a disconnected viewer before starting Voxl and disconnects it when the process exits. HiDPI mode selection uses a temporary CoreGraphics configuration. It leaves a previously connected screen online and preserves its arrangement. With automatic mirroring enabled and a single built-in panel, a newly connected viewer becomes the mirror source. Otherwise it remains a separate workspace. Move windows to it as needed.

If BetterDisplay is missing or the stored tag is stale, an eligible Mac can create a temporary mirror source when automatic mirroring is enabled. If that also fails, Reflex stops the launch to avoid sharing an unintended display. With mirroring disabled, the dedicated screen is required.

To stop selecting the dedicated viewer, run `defaults delete dev.reflex.app viewerScreenTag` on the streaming Mac. Stop any current stream first. Disconnect the virtual screen manually if a forced shutdown left it active. The headless Minis use their existing main virtual screens and do not need this preference.
