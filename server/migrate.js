
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const version = '0000_initial';

export async function migrate(client, schemaURL = new URL('../drizzle/0000_initial.sql', import.meta.url)) {
  const sql = (await readFile(schemaURL, 'utf8')).replaceAll('\r\n', '\n');
  const digest = createHash('sha256').update(sql).digest('hex');
  const statements = sql.split('--> statement-breakpoint').map(statement => statement.trim()).filter(Boolean);
  if (!statements.length) throw new Error('The migration contains no statements.');

  const transaction = await client.transaction('write');
  try {
    await transaction.execute(`CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY, digest TEXT NOT NULL
    )`);
    const applied = await transaction.execute({
      sql: 'SELECT digest FROM schema_migrations WHERE id=?',
      args: [version],
    });
    if (applied.rows.length) {
      if (applied.rows[0].digest !== digest) throw new Error('The applied migration checksum differs.');
    } else {
      await transaction.batch([
        ...statements,
        { sql: 'INSERT INTO schema_migrations (id,digest) VALUES (?,?)', args: [version, digest] },
      ]);
    }
    await transaction.commit();
    return applied.rows.length === 0;
  } finally {
    transaction.close();
  }
}
