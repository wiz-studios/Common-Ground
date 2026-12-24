import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const initialURL = new URL('../drizzle/0000_initial.sql', import.meta.url);
const countryURL = new URL('../drizzle/0001_session_country.sql', import.meta.url);

async function readMigration([id, url]) {
  const sql = (await readFile(url, 'utf8')).replaceAll('\r\n', '\n');
  const digest = createHash('sha256').update(sql).digest('hex');
  const statements = sql.split('--> statement-breakpoint').map(statement => statement.trim()).filter(Boolean);
  if (!statements.length) throw new Error('The migration contains no statements.');
  return { id, digest, statements };
}

export async function migrate(client, schemaURL = initialURL) {
  const migrations = await Promise.all([
    ['0000_initial', schemaURL],
    ['0001_session_country', countryURL],
    ['0002_chat_activity', new URL('../drizzle/0002_chat_activity.sql', import.meta.url)],
    ['0003_safety_notes', new URL('../drizzle/0003_safety_notes.sql', import.meta.url)],
  ].map(readMigration));

  const transaction = await client.transaction('write');
  try {
    await transaction.execute('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, digest TEXT NOT NULL)');
    let changed = false;
    for (const { id, digest, statements } of migrations) {
      const applied = await transaction.execute({
        sql: 'SELECT digest FROM schema_migrations WHERE id=?',
        args: [id],
      });
      if (applied.rows.length) {
        if (applied.rows[0].digest !== digest) throw new Error('The applied migration checksum differs.');
        continue;
      }
      await transaction.batch([
        ...statements,
        { sql: 'INSERT INTO schema_migrations (id,digest) VALUES (?,?)', args: [id, digest] },
      ]);
      changed = true;
    }
    await transaction.commit();
    return changed;
  } finally {
    transaction.close();
  }
}
