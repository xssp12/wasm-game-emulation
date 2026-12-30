#!/usr/bin/env node
// serve.mjs [PORT]: hands out this folder on 127.0.0.1 with the two headers that browsers want before they give shared memory to a page.
// Any other web server does as well, if it sends them.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..'), port = Number(process.argv[2] ?? 8080);
const types = {'.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.webm': 'video/webm'};
const headers = {'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-cache'};
http.createServer((q, r) => {
  const none = () => { r.writeHead(404, headers); r.end('not here'); }; let file;
  try { file = path.join(root, path.normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname))); } catch { return none(); }
  if (file === root + '/') { r.writeHead(302, {...headers, Location: '/web/index.html'}); return r.end(); }
  if (!file.startsWith(root + '/') || q.method !== 'GET' && q.method !== 'HEAD') return none();
  fs.stat(file, (e, s) => { if (e || !s.isFile()) return none(); r.writeHead(200, {...headers, 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream', 'Content-Length': s.size}); if (q.method === 'HEAD') r.end(); else fs.createReadStream(file).on('error', () => r.destroy()).pipe(r); });
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/`)).on('error', e => { console.error(e.message); process.exit(1); });
