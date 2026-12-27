# iPad desktop controls

The universal Reflex app supports iPad and iPad mini. Tap or click the streamed desktop to return keyboard focus to it after using a local control. When a Bluetooth, USB or Magic Keyboard connects, Reflex closes the on-screen keyboard in the terminal and desktop stream. Disconnect it to use Code Keys or KeyDeck again. You can keep the same session open.

On a landscape iPad mini, the workspace tabs sit below the agent list. Desktops, Profiles and Settings use a full-width bottom bar. Feed and streams hide the tabs. Use Back to return. The iPhone Duo keeps its right-side navigation.

A stream fills the Reflex window. The bottom toolbar contains Back and the display menu, including **Toggle Fullscreen**. If iPadOS has placed Reflex in a smaller window, use the [iPad window controls](https://support.apple.com/en-la/125309) to make it full screen. For a portrait desktop that keeps your Mac windows visible, enable [Match viewer resolution](viewer-resolution.md) before connecting.

| Input | On the streamed desktop |
| --- | --- |
| Mouse or Magic Keyboard trackpad | Point at the desired item. Hold the primary button and move to drag. Secondary click opens the remote context menu. |
| Physical keyboard | Send key presses and releases to the desktop, including Command, Option, Control, Shift and navigation keys. Shortcuts reserved by iPadOS can stay local. |
| Physical scroll wheel or trackpad scroll | Scroll the item under the pointer. The system scroll direction is already included. |
| Finger in Screen as Trackpad mode | Move relatively, tap to click, hold to lock a drag, then tap to release. |
| Finger in Direct Touch mode | Tap the location or move a contact to drag. |
| Two fingers on the glass | Tap for secondary click, pan to scroll or pinch to zoom the viewer. |

Touch mode changes apply to fingers. A connected pointer continues to target the desktop directly. A separate trackpad deck remains a relative control area. The desktop ignores hardware clicks in the black margins. If a drag ends in a margin the button releases at the nearest desktop edge.

## Verification

Run the ReflexiOS scheme tests on both tablet simulators. `StreamInputTests` covers key transitions, modifier cleanup, coordinate mapping and WebKit events. `Mobile.testTabletControls` injects keyboard input, checks that the software keyboard stays closed, and exercises rotation, KeyDeck and the dedicated trackpad. The frontend's `bun run smoke:stream` checks mixed mouse and touch input with a desktop-style iPad browser identity.

### Physical accessory checks

Use a live stream and a disposable document for these checks. Simulator input cannot reproduce the physical trackpad firmware or system gesture arbitration.

1. Click text, type, hold Shift and click again. Verify selection and a single copy of each character. Use Command-A and the arrow keys. Confirm modifier release by typing a lowercase letter.
2. Secondary-click, then drag across the desktop boundary. Release outside the picture and move back. Verify there is no held button. Repeat after zooming and after disconnecting the keyboard and opening KeyDeck.
3. Scroll vertically and horizontally with two fingers on the hardware trackpad. Alternate between mouse and finger input without changing touch mode. Check for duplicate scrolling and unexpected keyboard presentation.
4. Change windows while holding Shift or dragging. Return, click the stream and verify normal typing and pointer movement. Repeat after disconnecting the accessory.
5. Resize the iPad window, then rotate. With KeyDeck open, attach the keyboard and verify that the deck closes. Disconnect and reopen it. Check the desktop corners, the trackpad deck and the local controls. Verify that typing into a local field never affects the remote document.
