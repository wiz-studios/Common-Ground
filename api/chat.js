
import { createHandler } from '../server/http.js';
import { adaptDatabase, createTursoClient } from '../server/turso.js';

let database;
const handle = createHandler(
  () => database ??= adaptDatabase(createTursoClient()),
  () => process.env.CRON_SECRET,
);

export default { fetch: handle };
