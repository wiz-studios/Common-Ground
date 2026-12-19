# Common Ground

Common Ground is a local, anonymous, one-to-one text chat for adults. Choose **Just Chatting**, **Music**, or **Football**, confirm you’re 18 or older, and wait for another person who chose the same topic. Each pair gets one optional question they can edit before sending. There are no profiles, location requests, bots, or simulated matches.

## Run locally

Use Node.js 24. From the directory containing `package.json`, run the following commands. The app, build, and API tests use only Node’s built-in modules.

```sh
npm run build
npm test
npm start
```

Open [Common Ground on loopback](http://127.0.0.1:8787) in a regular browser window and a separate private window. Choose the same topic in both. The server listens only on `127.0.0.1`. Stop it with Ctrl+C. Restart it after rebuilding to load changes. Each run starts with an empty in-memory SQLite database.

The starter’s Worker handles the API through its D1-compatible `DB` binding. The local adapter uses the existing schema in `drizzle/0000_initial.sql`. The UI and the server allowlist both use [the topic catalog](worker/topics.js).

## Matching and messages

While alone in a topic, a visitor stays in the waiting view and can cancel. A room is assigned to two eligible sessions together. Knowing its room ID does not grant another session access. Leave ends the room for both participants. Report records a reason and ends the room in one database transaction. The other browser learns that the chat ended on its next poll.

| Outgoing status | What happened |
| --- | --- |
| Sending | The browser is waiting for the server’s response. |
| Sent | The server accepted the message. The other browser’s acknowledgment is pending. |
| Delivered | The other browser processed the message and acknowledged it on a subsequent poll. Reading the message is not tracked. |
| Not sent | The browser could not confirm the send. Retry uses the original message key, so a lost response cannot create a second copy. A later poll can also confirm the original send. |

The server keeps a room available for **45 seconds** after a participant’s last check-in. After seven seconds of silence, the other browser can show a reconnecting state. A returning browser resumes with its existing session key and room. Refreshing the same tab recovers accepted messages while the room is live. Drafts and unconfirmed retries live in page memory.

## Privacy and retention

Messages pass through the server in readable form. The app provides no end-to-end encryption. Its own database contains no profiles, coordinates, IP-address fields, or read receipts.

| Data | What is kept and when it is cleared |
| --- | --- |
| Browser session | A random key in tab session storage and the active topic and room for recovery. Message text is kept out of session storage. |
| Server session | A hash of the key, topic, queue and last-seen times, room membership, end flag, and acknowledgment cursor. New joins clear sessions idle for more than one hour. |
| Messages | Text, sender hash, room ID, message ID, retry key, and time. Leave, report, and detected room expiry delete the room’s messages. New joins also clear abandoned messages older than one hour. Active messages keep their retry keys for the life of the room. |
| Reports | Reason, both session hashes, room ID, and time. A report contains no transcript. These two session keys cannot be paired again while the report is retained. New joins clear reports older than 30 days. |

Expiry cleanup for an abandoned room depends on later traffic. An idle server can retain eligible records until a new join. Stopping the local process clears its entire database, including reports. The **Safety & privacy** control explains these rules in the app.

## Verification

The starter build and both original tests passed before source edits. The updated build and all seven API tests passed on Node.js 24.21.0. The suite covers the three topics, age confirmation, queue cancellation, concurrent matching, membership, acknowledgment timing, retry deduplication, disconnect expiry, room closure, and retention cleanup.

The browser check passed in Microsoft Edge 158 on Windows, using three isolated browser contexts at **390 × 844**, **375 × 812**, and **360 × 800** CSS pixels. It exercised the actual local server and database.

- Different topics kept both visitors waiting. One cancelled, returned to the picker, and matched after choosing the same topic as the other visitor.
- Both visitors sent and received text. One edited the icebreaker before sending. The UI showed Sending and Sent while the recipient was offline, then Delivered after the recipient reconnected.
- The disconnected browser returned to the same room and recovered the pending text. Refresh also restored it without another join request.
- A lost response after a committed send produced Not sent. Pressing Retry reused its key and left exactly one copy in each browser.
- A third same-topic session remained waiting. With the real room ID and its own session key, its read and send requests both returned HTTP 409 and disclosed no messages.
- Leave ended the first chat in both browsers. Reporting ended the second chat in both browsers, confirmed the report to the reporter, and kept the pair apart on a new search.

To repeat the browser check, install the development dependency and a Playwright browser. The check starts a fresh loopback server on a free port and closes it afterward.

```sh
npm ci
npx playwright install chromium
npm run build
npm run test:browser
```

With Microsoft Edge already installed, PowerShell can use it directly after `npm ci` and `npm run build`.

```powershell
$env:CG_BROWSER_CHANNEL = 'msedge'
npm run test:browser
```

## Before an invite-only pilot

- Implement server-enforced invite admission with expiry and revocation. Verify that uninvited or revoked sessions cannot queue, resume rooms, or send messages.
- Assign a report reviewer, a review schedule, and an escalation process. Test the report workflow with the limited metadata actually retained. The prototype has no operator review queue.
- Review the age self-attestation and add abuse controls that survive session rotation. The current limits are 500 characters per message, eight new messages per sender in ten seconds, and 400 messages per room.
- Set up and test scheduled retention cleanup during idle periods. Establish access and retention rules for any infrastructure logs and backups. Require HTTPS for any access beyond loopback and disclose the server’s access to message text.
- Test on physical iOS and Android devices with keyboard use, sleep/wake, and network changes. Exercise concurrent joins, retries, and expiry on the intended pilot database. Verification so far used local SQLite and desktop browser phone viewports.

<details>
<summary>Lobby illustration</summary>

The [tin-can telephone illustration](worker/phone-line.webp) is a bundled WebP created with the built-in ImageGen tool. The app serves it locally. The generation prompt was “A wide editorial risograph illustration of two old-fashioned tin-can telephones connected by one looping string. One can is cobalt blue, the other tangerine orange. Tilt the open rims toward opposite sides, work in chunky ink contours, uneven hand-printed halftones and small motion marks. Arrange the entire pair low and wide on plain warm ivory paper (#faf8f2). Leave a slim clean margin. No words, people, lettering, border or logos.”

</details>
