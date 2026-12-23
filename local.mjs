import { createClient } from '@libsql/client';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { createHandler } from './server/http.js';
import { migrate } from './server/migrate.js';
import { securityHeaders } from './server/response.js';
import { adaptDatabase } from './server/turso.js';

export async function setup() {
  const client = createClient({ url: 'file::memory:' });
  try {
    await migrate(client);
    return { db: adaptDatabase(client), close: () => client.close() };
  } catch (error) {
    client.close();
    throw error;
  }
}

export async function startLocal(port = 0) {
  const assets = new Map();
  for (const [path, file, type] of [
    ['/', 'index.html', 'text/html; charset=utf-8'],
    ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
    ['/style.css', 'style.css', 'text/css; charset=utf-8'],
    ['/phone-line.webp', 'phone-line.webp', 'image/webp'],
  ]) {
    assets.set(path, { body: await readFile(new URL('./dist/' + file, import.meta.url)), type });
  }
  const { db, close } = await setup();
  const handle = createHandler(() => db);
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://' + req.headers.host);
      if (url.pathname.startsWith('/api/')) {
        const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
        const request = new Request(url, {
          method: req.method,
          headers: req.headers,
          ...(hasBody && { body: Readable.toWeb(req), duplex: 'half' }),
        });
        const response = await handle(request);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }

      const asset = assets.get(url.pathname);
      if (!asset) {
        res.writeHead(404, securityHeaders).end('Not found');
      } else if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { ...securityHeaders, allow: 'GET, HEAD' }).end();
      } else {
        res.writeHead(200, { ...securityHeaders, 'content-type': asset.type });
        res.end(req.method === 'HEAD' ? undefined : asset.body);
      }
    } catch {
      res.writeHead(500, securityHeaders).end('Server error');
    }
  });
  try {
    await new Promise((ready, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', ready);
    });
  } catch (error) {
    close();
    throw error;
  }
  server.on('close', close);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = await startLocal(Number(process.env.PORT || 8787));
  console.log('Common Ground is running at http://127.0.0.1:' + server.address().port);
}
