# Common Ground

Common Ground is an anonymous, one-to-one text chat for adults. Choose **Just Chatting**, **Music**, or **Football**, confirm you’re 18 or older, and wait for someone who chose the same topic. Enrollment is open to adults. The age check is self-attestation. Chat starts without a profile. When available, a country flag appears beside the topic in a matched chat.

## Run locally

Use Node.js 24 from the directory containing `package.json`.

```sh
npm ci
npm run build
npm test
npm start
```

Open [Common Ground on loopback](http://127.0.0.1:8787) in a regular browser window and a separate private window. Choose the same topic in both. The local server listens on `127.0.0.1` and starts with an empty SQLite database. It uses the same request handler, SQL schema, and libSQL adapter as production. It needs no cloud credentials. The country flag stays hidden when Vercel country information is unavailable.

Vercel serves the generated lobby, script, stylesheet, illustration, and flags from `dist/`. Its Node.js function at `api/chat.js` handles the existing `/api/join`, `/api/state`, `/api/send`, `/api/leave`, `/api/report`, `/api/block`, `/api/safety`, `/api/online` and `/api/moderation` routes. It opens a TLS connection to Turso and uses atomic write batches for matching, message delivery, room closure, and retention.

## Deploy to Vercel and Turso

1. Use a dedicated Turso database for each environment. Take a protected backup first if the target already holds data. A fresh database is expected for the initial migration. If the old D1 database contains reports that still need to be retained, plan and verify their secure transfer before switching traffic. The schema command applies the SQLite migrations. A D1 data transfer is a separate operation. Active rooms should be drained before cutover.
2. In a trusted terminal, set `TURSO_DATABASE_URL` to the target database’s `libsql://` URL and `TURSO_AUTH_TOKEN` to a database-scoped token with the permissions to apply schema changes. Use a secret manager or the ignored `.env.local` file. Keep the file out of backups or sync locations that are accessible to others. Avoid putting secrets in the command line, build logs, or Git.
3. Run `npm ci` and `npm run db:migrate` before deploying a release that changes the schema. This runs separately from builds and function startup. It checks the recorded checksums and applies pending migrations in one transaction. Existing installations retain their [original schema](drizzle/0000_initial.sql) and receive the [country column](drizzle/0001_session_country.sql) and [chat activity migration](drizzle/0002_chat_activity.sql) and [private safety inbox](drizzle/0003_safety_notes.sql). An error rolls back the pending migrations. If the target contains an untracked copy of the schema, reconcile it before retrying. Revoke migration credentials after use where practical.
4. Import this repository in Vercel with the repository root as the root directory, the **Other** framework preset, and Node.js 24. The committed [Vercel configuration](vercel.json) sets the build command and output directory. In the Vercel project, configure the following server-only environment variables and scope them to the intended deployment environment.

   | Variable | Value |
   | --- | --- |
   | `TURSO_DATABASE_URL` | URL of the dedicated Turso database for this environment. |
   | `TURSO_AUTH_TOKEN` | Separate database-scoped runtime token allowing the app’s reads and writes. |
   | `CRON_SECRET` | Independently generated random secret with at least 32 alphanumeric characters for scheduled retention. |
   | `ABUSE_SECRET` | Separate random key of at least 32 characters. Set as sensitive in production for network rate limiting. |
   | `MODERATOR_SECRET` | Dedicated random moderator key (at least 32 characters). Set as sensitive for production. Keep it separate from the cron and database secrets. |

5. Use a dedicated test database for preview deployments. Keep production credentials scoped to production. Verify the lobby, matching two isolated browsers, text delivery, refresh and reconnect, leave, and reporting. Verify that an unauthenticated `GET /api/retention` returns 401. Before public cutover, confirm the production configuration and check that the first scheduled retention invocation returns 200. Vercel invokes the retention route daily in production, with the schedule set to **03:00 UTC**. Review the provider plan’s permitted use and limits when choosing the hosting accounts. [Vercel cron configuration](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs)

## Matching and messages

The online count covers distinct browsers searching or chatting in the past 45 seconds. It excludes lobby visitors. Waiting visitors can cancel or choose another topic. Suggestions prioritize eligible people already waiting elsewhere. Sharing sends only the lobby URL.

A typing indicator uses a short-lived signal in the normal poll, without sending drafts. Message timestamps remain internal. Outgoing bubbles show delivery status. A browser can make 12 searches per minute and send eight new messages per ten seconds across tabs. A fourth identical message within 30 seconds in the same room is rejected. Retries use the original nonce. Messages are limited to 500 characters and rooms to 400 messages. The Vercel function also limits new searches from one network address to 40 per minute when a trusted address is available.

Block ends a chat without filing a report. Both actions prevent rematching the same two browsers for 30 days. Clearing browser storage, changing browsers or rotating anonymous identifiers can bypass this protection. Two eligible sessions are assigned to a room together. Room access requires the session key of one of those participants. Leave ends the room for both participants. Report records a reason, ends the room, and removes the messages in one database transaction. The other browser learns that the chat ended on its next poll.

| Outgoing status | What happened |
| --- | --- |
| Sending | The browser is waiting for the server’s response. |
| Sent | The server accepted the message. The other browser’s acknowledgment is pending. |
| Delivered | The other browser processed the message and acknowledged it on a subsequent poll. Reading the message is not tracked. |
| Not sent | The browser could not confirm the send. Retry reuses the original message key. A later poll can also confirm the original send. |

A room remains available for **45 seconds** after a participant’s last check-in. After seven seconds of silence, the other browser can show a reconnecting state. A returning browser resumes with its existing session key and room. Refreshing the same tab recovers accepted messages while the room is live. Drafts and unconfirmed retries live in page memory.

## Privacy and retention

Messages pass through the server in readable form. The app provides no end-to-end encryption. Its own database contains no profiles, coordinates, IP-address fields, or read receipts.

The app uses Vercel’s IP-derived country code to show a flag to each matched partner when the estimate is available. The estimate can reflect VPNs or other network routing. The app uses the selected topic for matching. It uses only the country code for the flag and keeps GPS permission disabled. Enable automatic exposure of system environment variables in the Vercel project so the function can identify the Vercel runtime. Flag assets are served from the same origin. [Vercel request headers](https://vercel.com/docs/headers/request-headers) and [flag artwork license](https://github.com/lipis/flag-icons/blob/main/LICENSE)

| Data | What is kept and when it is cleared |
| --- | --- |
| Browser session | A random key in tab session storage and the active topic and room for recovery. Message text stays in page memory. |
| Server session | A hash of the key, topic, queue and last-seen times, room membership, end flag, and acknowledgment cursor. A session with an available country estimate stores its country code until it ends. Joins and scheduled cleanup remove sessions idle for more than one hour. |
| Browser key | A random local storage key is renewed on join and replaced after 30 days of inactivity. The server stores its hash for matching and rate limits. When storage is unavailable the tab key is used as a fallback. |
| Safety and usage | Block pairs and completed match timings are eligible for removal after 30 days. Rate counters are eligible after one minute. Typing signals expire after 3.5 seconds. |
| Network limits | The server uses a keyed code derived from Vercel’s trusted address header. The code rotates each minute. Rate records become eligible for removal after one minute. The database never receives the address. |
| Safety notes | A person can separately send the owner a note of up to 400 characters. Only the submitted text, a random reference, submission time and review time are kept. No transcript, session ID or address is attached. Notes become eligible for deletion after 30 days. |
| Messages | Text, sender hash, room ID, message ID, retry key, and time. Leave, report, and detected room expiry delete the room’s messages. Joins and scheduled cleanup also remove abandoned messages older than one hour. Active rooms keep retry keys for the life of the room. |
| Reports | Reason, both session hashes, room ID, and time. Report records contain no transcript. The two session keys cannot match again while the report is retained. Joins and scheduled cleanup remove reports older than 30 days. |

The one-hour and 30-day thresholds determine when records are eligible for deletion. In the absence of joins or observed room expiry, deletion waits for a successful scheduled run. The **Safety & privacy** control explains the rules in the app. Stopping the local process clears its in-memory database, including reports.

## Verification

`npm test` exercises the libSQL adapter and the production request handler using local SQLite. It covers matching and competing requests through separate database clients, reconnection, retry deduplication, room access, report closure, body and rate limits, scheduled retention authorization, static serving, default flag visibility and unknown-country handling, migration upgrades and rollback, short-lived network limits, and private safety note validation, review and expiry.

The browser suite covers topic selection, waiting and cancel, acknowledgment timing, a lost send response, refresh recovery, reconnection, isolation from unrelated visitors, leave, and reporting. At 320px and 390px it simulates both layout viewport and visual viewport keyboard resizing, checks the composer and footer, and verifies the internal message scrollbar with a long conversation. It also checks network loss and recovery, browser page restoration, and safe rendering of user-submitted notes.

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

## Moderator dashboard

The service owner checks the queue twice a day and handles [escalations and data access](docs/operations.md). During chat, **Report** ends the conversation, blocks rematching and sends the selected reason. Outside a chat, **Safety & privacy** accepts a private safety note. Notes are one-way and are limited to one per browser per minute and six per network address per minute when a trusted address is available. The queue gives suspected underage cases priority. This service cannot provide emergency help.

Open `/moderation.html` and enter the dedicated moderator key. The page keeps the key in memory until sign-out or reload. The API refuses access without a configured key. Reviewers can mark reports reviewed or reopen them. This does not remove a block. The dashboard includes current online browsers, successful matches in the past seven days, mean wait per matched participant, and average duration of completed chats started during that period. No transcript is included. For local use supply a separate test key as `MODERATOR_SECRET` when starting the server.

## Review safety reports

Designated operators can review the 100 newest reports within the 30-day retention window using a trusted terminal. Set the target with `TURSO_DATABASE_URL` and use `TURSO_REPORT_REVIEW_TOKEN` with read access limited to the reports table. Keep the token in the operator’s secret store or their ignored local environment file. Issue these credentials separately from the deployment and migration tokens. Turso supports a short-lived, table-scoped token through its CLI.

~~~sh
turso db tokens create <database-name> -p reports:data_read --expiration 7d
~~~

Save the resulting token securely as `TURSO_REPORT_REVIEW_TOKEN` and then run the review command.

~~~sh
npm run reports:review
~~~

[Turso table permissions](https://docs.turso.tech/sdk/authorization/fine-grained-permissions)

The command shows the report ID, time, and selected reason. Suspected underage participants have a dedicated report reason. A report ends the conversation immediately and prevents the same two sessions from matching while the report is retained. Reviewers have the report reason and timing to work from, without a saved transcript or a verified identity.

<details>
<summary>Lobby illustration</summary>

The bundled [tin-can telephone illustration](worker/phone-line.webp) was created with ImageGen. The generation prompt was “A wide editorial risograph illustration of two old-fashioned tin-can telephones connected by one looping string. One can is cobalt blue, the other tangerine orange. Tilt the open rims toward opposite sides, work in chunky ink contours, uneven hand-printed halftones and small motion marks. Arrange the entire pair low and wide on plain warm ivory paper (#faf8f2). Leave a slim clean margin. No words, people, lettering, border or logos.”

</details>
