# Reflex mobile workspace

Run `npm ci --prefix mobile` followed by `npm run check --prefix mobile` with Node 24. The [iOS workspace](../ios/Frameworks/README.md) and [Android build](../docs/android.md) each package a production JavaScript bundle and the logos in `web/logos`. Neither needs a development server. Keep the repository layout intact when staging builds.

## Where to change a feature

| Feature | Implementation |
| --- | --- |
| Navigation, pairing choices, Agents, Ask, Profiles and Settings | React Native in `mobile/src`. The web and mobile apps share grouping, search, filtering, quota and expiry logic in [agentModel.ts](../frontend/src/agentModel.ts) and [profileModel.ts](../frontend/src/profileModel.ts). Terminal previews use the same [palette data](../frontend/src/terminalThemes.ts) as the web renderer. Both parse machine and harness directives with [askModel.ts](../frontend/src/askModel.ts). Run `scripts/contracts.sh --write` after changing the daemon’s harness list. |
| Live terminal, Feed and comments, New and Resume, desktop selection, streaming and controls | [Web client](../frontend/README.md) served by the paired Mac. Update its web assets alongside the apps. If a host cannot load a surface, retry after updating or open the classic web app. |
| Pairing credentials, QR scanning, permissions, media pickers, notifications, OS lifecycle and web view integration | Swift and Kotlin hosts. The hosts keep drafts, request routing suggestions, validate actions and dispatch to the paired daemon. |

Hosts render `ReflexMobile` with a serialized [snapshot](src/contract.ts). Each action carries the screen that emitted it so navigation and content can use separate React roots. Keep credentials, terminal bytes and streaming URLs out of snapshots. The host installs the session cookie on the paired origin. The web client reports when it takes over the screen or returns a pane. See the [embedded routes](../frontend/README.md) for the message protocol.

React Native 0.81.5 uses its legacy bridge here. Upgrading beyond support for that bridge requires migrating both host adapters. After changing the web navigation or Ask icons, run `node mobile/scripts/icons.mjs` with librsvg installed and include the updated PNGs. Device builds consume the generated files directly.

## Interaction checks

- Type a draft, select a machine with @, attach a photo and edit the draft. Old suggestions must disappear. A failed send keeps the draft. An ambiguous route waits for a destination.
- Filter by Mac, harness and status. A child stays visible when its parent is filtered out. Tap Close twice within 3.5 seconds to end a session.
- On a wide iPad select an agent on the left. The terminal on the right must leave a Mac-owned session at its current size until the user takes control.
- Enter Feed from Profiles. The reel owns the screen. Hide bottom navigation, the sidebar and the side rail. Back from comments, an input request or a terminal returns to the current reel. Back from Feed returns to Profiles. Reopen Feed and verify position.
- Live sessions use [the web terminal](../frontend/README.md) from the paired Mac. Update the daemon's web assets along with the apps. Test the web path using a paired HTTPS fixture and verify `term.js`, `optimistic-echo.js` and `/ws/term` are requested.
- Verify [viewer resolution](../docs/viewer-resolution.md) in both orientations. Pinch and Fit remain available without a floating zoom slider.

See [visual comparison and fixtures](../scripts/visual-parity/README.md).
