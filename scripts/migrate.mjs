
import { migrate } from '../server/migrate.js';
import { createTursoClient } from '../server/turso.js';

let client;
try {
  client = createTursoClient();
  console.log(await migrate(client) ? 'Common Ground schema applied.' : 'Common Ground schema is already current.');
} catch {
  console.error('Schema migration failed. Check the target, migration token, and schema history without exposing credentials.');
  process.exitCode = 1;
} finally {
  client?.close();
}
