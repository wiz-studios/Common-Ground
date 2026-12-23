# Common Ground

Common Ground is an anonymous, one-to-one text chat for adults. Choose **Just Chatting**, **Music**, or **Football**, confirm you’re 18 or older, and wait for someone who chose the same topic. Each pair gets an optional question they can edit before sending. There are no profiles, location requests, bots, or simulated matches.

## Run locally

Use Node.js 24 from the directory containing `package.json`.

```sh
npm ci
npm run build
npm test
npm start
```

Open [Common Ground on loopback](http://127.0.0.1:8787) in a regular browser window and a separate private window. Choose the same topic in both. The local server listens on `127.0.0.1` and starts with an empty SQLite database. It uses the same request handler, SQL schema, and libSQL adapter as production. It needs no cloud credentials.

Vercel serves the generated lobby, script, stylesheet, and illustration from `dist/`. Its Node.js function at `api/chat.js` handles the existing `/api/join`, `/api/state`, `/api/send`, `/api/leave`, and `/api/report` routes. It opens a TLS connection to Turso and uses atomic write batches for matching, message delivery, room closure, and retention.

## Deploy to Vercel and Turso

1. Use a dedicated Turso database for each environment. Take a protected backup first if the target already holds data. A fresh database is expected for the initial migration. If the old D1 database contains reports that still need to be retained, plan and verify their secure transfer before switching traffic. The schema command applies the original DDL and does not import D1 records. Active rooms should be drained before cutover.
2. In a trusted terminal, set `TURSO_DATABASE_URL` to the target database’s `libsql://` URL and `TURSO_AUTH_TOKEN` to a database-scoped token with the permissions to apply schema changes. Use a secret manager or the ignored `.env.local` file. Keep the file out of backups or sync locations that are accessible to others. Avoid putting secrets in the command line, build logs, or Git.
3. Run `npm ci` and `npm run db:migrate`. This is a one-off operation, separate from builds and function startup. It applies [the existing SQLite schema](drizzle/0000_initial.sql) in one transaction and records its checksum in `schema_migrations`. Re-running checks the checksum and skips the applied schema. An error rolls back the migration. If the target contains an untracked copy of the schema, verify and reconcile that target before retrying. Revoke the migration token after use where practical.
4. Import this repository in Vercel with the repository root as the root directory, the **Other** framework preset, and Node.js 24. The committed [Vercel configuration](vercel.json) sets the build command and output directory. In the Vercel project, configure the following server-only environment variables and scope them to the intended deployment environment.

   | Variable | Value |
   | --- | --- |
   | `TURSO_DATABASE_URL` | URL of the dedicated Turso database for this environment. |
   | `TURSO_AUTH_TOKEN` | Separate database-scoped runtime token allowing the app’s reads and writes. |
   | `CRON_SECRET` | Independently generated random secret with at least 32 alphanumeric characters for scheduled retention. |

5. Deploy a preview against its own database. Verify the lobby, matching two isolated browsers, text delivery, refresh and reconnect, leave, and reporting. Verify that an unauthenticated `GET /api/retention` returns 401. Before public cutover, confirm the production configuration and check that the first scheduled retention invocation returns 200. Vercel invokes the retention route daily in production, with the schedule set to **03:00 UTC**. Review the provider plan’s permitted use and limits when choosing the hosting accounts. [Vercel cron configuration](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs)

## Matching and messages

While alone in a topic, a visitor stays in the waiting view and can cancel. Two eligible sessions are assigned to a room together. Room access requires the session key of one of those participants. Leave ends the room for both participants. Report records a reason, ends the room, and removes the messages in one database transaction. The other browser learns that the chat ended on its next poll.

| Outgoing status | What happened |
| --- | --- |
| Sending | The browser is waiting for the server’s response. |
| Sent | The server accepted the message. The other browser’s acknowledgment is pending. |
| Delivered | The other browser processed the message and acknowledged it on a subsequent poll. Reading the message is not tracked. |
| Not sent | The browser could not confirm the send. Retry reuses the original message key. A later poll can also confirm the original send. |

A room remains available for **45 seconds** after a participant’s last check-in. After seven seconds of silence, the other browser can show a reconnecting state. A returning browser resumes with its existing session key and room. Refreshing the same tab recovers accepted messages while the room is live. Drafts and unconfirmed retries live in page memory.

## Privacy and retention

Messages pass through the server in readable form. The app provides no end-to-end encryption. Its own database contains no profiles, coordinates, IP-address fields, or read receipts.

| Data | What is kept and when it is cleared |
| --- | --- |
| Browser session | A random key in tab session storage and the active topic and room for recovery. Message text stays in page memory. |
| Server session | A hash of the key, topic, queue and last-seen times, room membership, end flag, and acknowledgment cursor. Joins and scheduled cleanup remove sessions idle for more than one hour. |
| Messages | Text, sender hash, room ID, message ID, retry key, and time. Leave, report, and detected room expiry delete the room’s messages. Joins and scheduled cleanup also remove abandoned messages older than one hour. Active rooms keep retry keys for the life of the room. |
| Reports | Reason, both session hashes, room ID, and time. Report records contain no transcript. The two session keys cannot match again while the report is retained. Joins and scheduled cleanup remove reports older than 30 days. |

The one-hour and 30-day thresholds determine when records are eligible for deletion. In the absence of joins or observed room expiry, deletion waits for a successful scheduled run. The **Safety & privacy** control explains the rules in the app. Stopping the local process clears its in-memory database, including reports.

## Verification

`npm test` exercises the libSQL adapter and the production request handler using local SQLite. It covers matching and competing requests through separate database clients, reconnection, retry deduplication, room access, report closure, body and rate limits, scheduled retention authorization, static serving, and migration rollback and repeat runs.

The browser suite uses three independent browser sessions at phone viewport sizes. It exercises topic selection, waiting and cancel, the icebreaker, acknowledgment timing, a lost send response, refresh recovery, reconnection, isolation from unrelated visitors, leave, and reporting.

```sh
npx playwright install chromium
npm run build
npm run test:browser
```

With Microsoft Edge installed, PowerShell can use it after `npm ci` and `npm run build`.

```powershell
$env:CG_BROWSER_CHANNEL = 'msedge'
npm run test:browser
```

## Before an invite-only pilot

- Add server-enforced invite admission with expiry and revocation. Verify that uninvited or revoked sessions cannot queue, resume rooms, or send messages.
- Assign a report reviewer, a review schedule, and an escalation process. Limit report and database access to designated operators. Document access and retention for infrastructure logs and backups. Application error logs omit message text, session keys, and database credentials.
- Review the age self-attestation and add abuse controls that survive session rotation. The current limits are 500 characters per message, eight new messages per sender in ten seconds, and 400 messages per room.
- Test on physical iOS and Android devices with keyboard use, sleep/wake, and network changes. Test concurrent joins, retries, expiry, and the daily retention job against the intended pilot database and deployment.

<details>
<summary>Lobby illustration</summary>

The bundled [tin-can telephone illustration](worker/phone-line.webp) was created with ImageGen. The generation prompt was “A wide editorial risograph illustration of two old-fashioned tin-can telephones connected by one looping string. One can is cobalt blue, the other tangerine orange. Tilt the open rims toward opposite sides, work in chunky ink contours, uneven hand-printed halftones and small motion marks. Arrange the entire pair low and wide on plain warm ivory paper (#faf8f2). Leave a slim clean margin. No words, people, lettering, border or logos.”

</details>
