import { recentReports } from '../server/report-review.js';
import { adaptDatabase, createTursoClient } from '../server/turso.js';

let client;
try {
  client = createTursoClient({
    TURSO_DATABASE_URL: process.env.TURSO_DATABASE_URL,
    TURSO_AUTH_TOKEN: process.env.TURSO_REPORT_REVIEW_TOKEN,
  });
  const reports = await recentReports(adaptDatabase(client));
  if (reports.length) {
    console.table(reports.map(({ room, reason, ts }) => ({
      report: room,
      reason,
      receivedAtUTC: new Date(ts).toISOString(),
    })));
  } else {
    console.log('No reports in the current retention window.');
  }
} catch {
  console.error('Unable to read reports. Check the database URL and TURSO_REPORT_REVIEW_TOKEN.');
  process.exitCode = 1;
} finally {
  client?.close();
}
