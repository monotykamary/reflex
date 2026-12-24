# Mobile UI parity checks

Use the same pane, theme, post and viewport on mobile web and in the native app. The reference behavior lives in `frontend/runtime/term.ts`, `frontend/runtime/optimistic-echo.ts`, `frontend/src/keyboard` and `web/styles.css`.

| Area | What to check |
| --- | --- |
| Agents | A named profile remains searchable. The live row shows the title, remote machine when applicable, harness, folder and status without a separate profile badge. |
| Terminal entry | Open a pane, switch panes and return from the background. The deck starts closed on entry and pane changes. Tap transcript text, a link and the active prompt separately. Only the prompt and keyboard control should open the deck. |
| Terminal history | Drag down through several screens of numbered lines in one gesture. At the oldest line, reverse direction immediately. Type to return to live output. Repeat in a mouse-reporting TUI and an alternate-screen pager. |
| Terminal sizing | Connect during replay, rotate, open and hide the deck, and observe a wide Mac pane. Check the last column, baseline, box drawing, wide emoji, ANSI backgrounds and cursor position. Switch between fit and pan without taking ownership. |
| Keys | Send Shift + Left via physical keys, the deck and a saved shortcut. Expect the bytes 1B 5B 31 3B 32 44. Try Ctrl + C, Shift + Tab, F12 and a multi-step command ending in Return. Reopen the app and run the saved shortcut again. |
| Feed | Enter from each tab. Check the tab bar is hidden on phones, the count is numeric, and Back returns to the previous tab. Compare short text, long Markdown, a passive post, a decision with choices, audio, a photo and a video. Long content should scroll independently of the composer. |
| Comments | Compare empty and populated threads. Check the Y avatar, author hint, image picker, remove control and disabled send state. Send an image-only comment and confirm it appears after refreshing on a second client. |

The Rust tests exercise scroll bounds and input. Android JVM tests cover editor hit testing and key encoding. The iOS suite covers saved shortcut bytes, terminal fonts, feed navigation and keyboard visibility. Device checks are still needed for physical input, gesture feel, live server behavior and rendering across sizes. SwiftTerm and Android Canvas use different text metrics from xterm.js. The iPad side rail and paired comments drawer remain available on wide layouts.
