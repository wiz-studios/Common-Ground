import { createClient } from '@libsql/client/web';

export function adaptDatabase(client) {
  const owner = new WeakMap();

  function prepare(sql, args = []) {
    const statement = { sql, args };
    const query = {
      bind: (...values) => prepare(sql, values),
      async first(column) {
        const row = (await client.execute(statement)).rows[0];
        if (!row) return null;
        return column === undefined ? { ...row } : row[column] ?? null;
      },
      async all() {
        return result(await client.execute(statement));
      },
      async run() {
        return result(await client.execute(statement));
      },
    };
    owner.set(query, statement);
    return query;
  }

  return {
    prepare,
    async batch(queries) {
      if (queries.length === 0) return [];
      const statements = queries.map(query => {
        const statement = owner.get(query);
        if (!statement) throw new TypeError('Batch requires statements from this database.');
        return statement;
      });
      return (await client.batch(statements, 'write')).map(result);
    },
  };
}

function result({ rows, rowsAffected, lastInsertRowid }) {
  return {
    success: true,
    results: rows.map(row => ({ ...row })),
    meta: {
      changes: rowsAffected,
      last_row_id: lastInsertRowid == null ? null : Number(lastInsertRowid),
    },
  };
}

export function createTursoClient(env = process.env) {
  const { TURSO_DATABASE_URL: address, TURSO_AUTH_TOKEN: authToken } = env;
  if (!address || !authToken?.trim()) throw new Error('Turso credentials are missing.');

  const url = URL.parse(address);
  if (!url?.hostname || !['libsql:', 'https:'].includes(url.protocol) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('Use a secure Turso database URL without embedded credentials.');
  }
  // Use HTTP for stateless function invocations.
  if (url.protocol === 'libsql:') url.href = 'https:' + address.slice('libsql:'.length);
  return createClient({ url: url.href, authToken });
}
