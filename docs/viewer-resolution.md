# Match viewer resolution on macOS

Enable **Match viewer resolution** in desktop quality settings before starting a writable stream. Use automatic resize scale for phones. The hub and the target Mac both need the updated Reflex daemon. Direct launches and SSH relays pass the sizing preference for the session. The remote Mac keeps its saved settings.

Voxl picks the largest available mode fitting both dimensions. It filters by refresh rate, HiDPI, desktop usability and capture pixel budget. With only widescreen modes, changing resolution can make text grow while leaving the same black bars. For narrow portrait viewers Reflex requests at least 800 logical points across, preserving the aspect ratio, so a compatible portrait mode can fit. A custom resize scale bypasses that adjustment.

## BetterDisplay

1. Run `scripts/betterdisplay-viewer.sh` on the streaming Mac or `ssh mini 'bash -s' < scripts/betterdisplay-viewer.sh` from the repo. This check only reads the main display.
2. For a headless Mac, use a dedicated BetterDisplay virtual screen. Save its previous settings first. In BetterDisplay enable HiDPI and a custom resolution list, then add the suggested portrait and landscape modes. Keep the current working mode available. If editing an existing custom list, merge the values in the UI.
3. Alternatively, **only for a dedicated screen**, `scripts/betterdisplay-viewer.sh --configure 'Reflex Viewer'` replaces that named virtual screen's list with the suggested list. Use its exact unique name. Reconnecting can interrupt remote access, so keep another access path available.
4. Make that screen the main display, reconnect it if necessary and repeat the check. Confirm there are portrait modes at the active refresh rate. End the old stream and start a new one so Voxl discovers the modes. Rotate the viewer and compare the main display dimensions during each orientation. The mode can stay active until the stream process exits.

If portrait modes are missing, check whether the virtual screen uses a fixed aspect ratio and whether macOS exposes the chosen modes as usable desktops. Restore the saved list or the previous main display to undo setup.
