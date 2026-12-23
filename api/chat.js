
import { createHandler } from '../server/http.js';
import { adaptDatabase, createTursoClient } from '../server/turso.js';

let database;
const handle = createHandler(
  () => database ??= adaptDatabase(createTursoClient()),
  () => process.env.CRON_SECRET,
  request => process.env.VERCEL === '1' ? request.headers.get('x-vercel-ip-country') : null,
);

export default { fetch: handle };
