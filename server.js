// Runs Arji on any machine or container. On Vercel, the files in api/ and vercel.json do this job.
import { createReadStream, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { answer } from './server/answer.js';
import { read } from './server/read.js';
import { speak } from './server/speak.js';

const PUBLIC = join(import.meta.dirname, 'public');

/** @type {Record<string, (request: Request) => Promise<Response>>} */
const API = { '/api/read': read, '/api/answer': answer, '/api/speak': speak };

/** @type {Record<string, string>} */
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.woff2': 'font/woff2',
};

// One list of security headers for both hosts.
const SECURITY = JSON.parse(readFileSync(join(import.meta.dirname, 'vercel.json'), 'utf8')).headers[0].headers;

/** @param {string} pathname @returns {Promise<{ path: string, size: number } | null>} */
async function findFile(pathname) {
  const path = normalize(join(PUBLIC, decodeURIComponent(pathname)));
  if (path !== PUBLIC && !path.startsWith(PUBLIC + sep)) return null;
  for (const candidate of [path, join(path, 'index.html'), `${path}.html`]) {
    const info = await stat(candidate).catch(() => null);
    if (info?.isFile()) return { path: candidate, size: info.size };
  }
  return null;
}

export const server = createServer(async (req, res) => {
  try {
    for (const { key: name, value } of SECURITY) res.setHeader(name, value);
    const { pathname } = new URL(req.url ?? '/', 'http://local');
    const handler = API[pathname];
    if (handler) {
      if (req.method !== 'POST') return void res.writeHead(405, { allow: 'POST' }).end();
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) if (value !== undefined) headers.set(name, String(value));
      const body = /** @type {ReadableStream} */ (Readable.toWeb(req));
      // Node needs `duplex` for a streamed body; the DOM's types do not know it yet.
      const init = /** @type {RequestInit} */ ({ method: 'POST', headers, body, duplex: 'half' });
      const response = await handler(new Request(`http://local${pathname}`, init));
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) await pipeline(Readable.fromWeb(/** @type {any} */ (response.body)), res);
      else res.end();
      return;
    }
    const file = await findFile(pathname);
    if (!file) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    res.writeHead(200, { 'content-type': TYPES[extname(file.path)] ?? 'application/octet-stream', 'content-length': file.size });
    await pipeline(createReadStream(file.path), res);
  } catch (error) {
    console.error(JSON.stringify({ at: 'http', name: /** @type {any} */ (error)?.name }));
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

if (process.argv[1] === import.meta.filename) {
  const port = Number(process.env.PORT ?? 3000);
  server.listen(port, () => console.log(`Arji is on http://localhost:${port}`));
}
