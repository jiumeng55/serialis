#!/usr/bin/env node
/** Minimal zero-dependency static file server for local testing of web/. */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(__dirname, '..', 'web');
const PORT = Number(process.env.PORT || 4173);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/') rel = '/index.html';
    const fp = path.resolve(WEB, '.' + rel);
    if (!fp.startsWith(WEB)) { res.writeHead(403); res.end('Forbidden'); return; }
    const buf = await fs.readFile(fp);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(buf);
  } catch {
    res.writeHead(404); res.end('Not found');
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`Serialis demo served at http://127.0.0.1:${PORT}`));
