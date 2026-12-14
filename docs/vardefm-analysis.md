> Historical note: reflects Ortoo as of commit 1cf3e69. Several items (VERSION handshake, DISCONNECTED race, in-session ACK/NACK) have since been fixed.

# Ortoo on VardeFM: host-interface analysis

Read-only analysis of `server.js` (and `public/app.js` where the UI matters)
against the VardeFM host interface (VardeFM `docs/PROTOCOL.md` §4).
Line numbers refer to `server.js` unless a file is named, as of commit
`1cf3e69`.

## a) Startup handshake

- `server.js:1619` connects to KISS first, then `:1621` opens the command port
  (`:399`) and data port (`:407`), then calls `onLinkUp` (`:412`).
- Commands sent, in order:
  1. `MYCALL <callsign>` (`:433`)
  2. `LISTEN CQ` (`:425`), or `LISTEN OFF` if listening is turned off (`:424`)
  3. When VardeFM answers `WRONG` to `LISTEN CQ`, it sends `LISTEN ON` (`:495-498`).
- It never sends `VERSION`.
- The "LISTEN CQ not supported" result is only remembered in memory (`:421`).
  So every restart sends `LISTEN CQ`, gets `WRONG`, and shows the "does not
  support LISTEN CQ" message again (`:497`).
- `WRONG` is matched to whichever command was sent last (`:307`, `:495`), not
  to the command it actually answers. With `MYCALL` getting OK first this works.
- Saving settings sends `MYCALL` and the LISTEN command again (`:1516-1517`).

## b) KISS port 8100 refused

- The app carries on. It doesn't crash and doesn't hold up the VARA link.
- The error handler is attached (`:1139`). The failure handler (`:1127-1138`)
  shows one message in the display (`:1136`) and retries every 10 s forever
  (`:921`, `:1137`).
- Each retry is written to the debug log only. The double error-then-close
  events are handled correctly (`:1129`), so only one retry timer runs.
- Caveat: if anything else is listening on 8100, Ortoo will connect to it and
  treat it as KISS.

## c) CONNECTED parser

`:463`, `onConnected` `:640`, `parseConnected` `:600-610`, `pickPeer` `:612-620`.

- It doesn't pick the remote callsign by position. It drops NARROW, WIDE and
  numeric tokens, then takes the one callsign that isn't exactly
  `settings.callsign`.
- With VardeFM's `CONNECTED <src> <dst> NARROW`, that gives the right station
  in both directions, as long as the callsign in settings exactly matches what
  VardeFM reports.
- Edge case: if both ends share a base callsign and neither token exactly
  matches the setting, it falls back to the first token (the source). For an
  outgoing call, that is our own callsign.
- Whether a link counts as outgoing depends on `session === 'connecting'` (`:642`).
- Ortoo only ever sends one `MYCALL`, although VardeFM accepts up to five.

## d) BUFFER handling and auto-disconnect after a file

- `BUFFER` lines go to `onBuffer` (`:479-481`, `:869-881`).
- A file send writes the frame first (`:1430`), then creates `txFile` in the
  same step (`:1433`). Since that happens before any reply can arrive, there's
  no race.
- Any `BUFFER > 0` marks the buffer as seen. A following `BUFFER 0` calls
  `finishTxFile` (`:883-895`). That is exactly VardeFM's "all delivered" signal.
- If the buffer is never seen above 0, a 15 s fallback finishes the send anyway
  (`:1436`). This shouldn't trigger on VardeFM.
- `autoDisconnectAfterFile` ("Disconnect after my file is delivered", changed
  since this analysis): on VardeFM only a confirmed delivery of our own file
  starts it. It then waits until nothing is going either way and chat and files
  have been quiet for 10 s, and sends `DISCONNECT` (`afterFileCheck` in
  server.js). Receiving a file or a confirmation timeout never does. A link the
  store-and-forward queue placed is hung up by `relayHangUp` instead.
- On VARA FM, which can't confirm, it still sends `DISCONNECT` as soon as a file
  has left the modem or has been received.

## e) DISCONNECTED handling (`:466-472`): a real bug

- `abortTransfers()` runs immediately, inside the handler for the command-port
  line.
- A file that is still being received is discarded. If `state.peer` is set at
  that point, which happens before `:470` clears it, it sends
  `NACK … INCOMPLETE` (`:905`).
- Then `dataBuf` is wiped (`:471`).
- Bytes still in the data socket arrive afterwards with no file in progress.
  They get parsed as plain text and shown as junk `rx` lines about 1 s later
  (`:732-751`, `flushPartial` `:674-685`).
- A text message that was half-received loses its first part. A complete late
  message still displays, but with no peer attached.
- On VardeFM the NACK itself can't go out (no KISS, `:786-788`), but the file
  is still thrown away.
- The fix VardeFM's docs suggest is to keep reading the data port for about
  0.5 s before finalizing. Ortoo doesn't do that.
- Related: `teardownVara` (`:328`) and a new link (`:648`, no NACK) also abort
  transfers.

## f) Features that need KISS or CQFRAME, and Via connects

| Feature | Where | On VardeFM |
|---|---|---|
| ACK/NACK for received files | `sendFileAck` `:781-802`, called from `:831`, `:843`, `:847`, `:905` | Never sent; shows "not sent: VARA KISS port is not connected" |
| Broadcast with no link | `:1368-1402` | Returns a 409 error. The UI disables the button (`public/app.js:104`). Broadcast while connected uses the data link and works. |
| CQ with saved Via fields | `:1315-1327`, sends `CQFRAME call digis` | VardeFM doesn't implement it, so it's rejected. Ortoo has already logged "CQ sent via…" and a sent CQ, and returns success. |
| CQ through KISS | `:1329-1343` | Never used |
| CQ fallback | `:1345-1349`, sends `CQFRAME call` | Rejected the same way, but logged as sent. The CQ button stays enabled whenever the modem is online (`public/app.js:102`). |
| Receiving CQs and broadcasts, Heard list | `onKissData` `:1063-1103`, `CQFRAME` handler `:505-512` | Never triggered. The Heard list only fills from CONNECTED peers (`:653`). |
| LISTEN CQ | `:417-426`, `:494-500` | Rejected, then falls back to `LISTEN ON` |

**Via 1 / Via 2 connect (`:1251-1265`):** with a Via filled in, it sends
`CONNECT me target VIA v1 [v2]` (`:1259`).

- Before any reply arrives, it already sets the session to connecting (`:1261`).
- VardeFM answers `WRONG`, and the handler only logs it (`:501-502`).
  **The session stays "connecting" forever.**
- While stuck, new connects are refused (`:1256`) and CQ is refused (`:1307`).
  Only Stop/ABORT clears it (`:1274-1279`).
- Via paths can come from the Recent list (`public/app.js:469-480`) or the
  Heard list (`public/app.js:531`).

## g) Changes since VaraLink 2.1.0

- This can't be fully answered. Ortoo's git history starts at the 2.3.3
  baseline, `C:\apps\varalink` isn't a git repo, and only the 2.3.2 and 2.3.3
  source zips exist.
- From those zips, Ortoo matches 2.3.3 apart from the rename.
- 2.3.2 → 2.3.3 added the Broadcast Vias setting (`:47`, `:57-60`, `:95-100`,
  `:1494-1497`) and the CQ-via-`CQFRAME` path (`:1311-1327`). That path touches
  the command port.
- Anything from 2.1.0 to 2.3.2 would need the older source.
