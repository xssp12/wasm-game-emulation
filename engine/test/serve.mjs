// serve.mjs ROOT PORT: files with the two isolation headers; POST /report prints its body and ends the server (for test scripts)
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const [root, port] = [path.resolve(process.argv[2]), Number(process.argv[3])], types = {'.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json'};
http.createServer((q, r) => {
  const name = new URL(q.url, 'http://x').searchParams.get('name');
  if (q.method === 'POST' && q.url.startsWith('/file') && process.env.OUT && /^[\w-]+\.(png|webm)$/.test(name)) { const parts = []; q.on('data', d => parts.push(d)); q.on('end', () => { fs.writeFileSync(path.join(process.env.OUT, name), Buffer.concat(parts)); r.end(); }); return; }
  if (q.method === 'POST') { let b = ''; q.on('data', d => b += d); q.on('end', () => { r.end(); console.log(b); if (!process.env.KEEP) process.exit(0); }); return; }
  const f = path.join(root, path.normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)));
  const part = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range ?? '');
  if (part) { fs.open(f, 'r', (e, fd) => { if (e) { r.writeHead(404); r.end(); return; } const size = fs.fstatSync(fd).size, from = Number(part[1]), to = Math.min(size - 1, part[2] ? Number(part[2]) : size - 1), b = Buffer.allocUnsafe(Math.max(0, to - from + 1)); fs.read(fd, b, 0, b.length, from, (e, n) => { fs.close(fd, () => {}); r.writeHead(206, {'Content-Type': 'application/octet-stream', 'Content-Length': n, 'Content-Range': `bytes ${from}-${from + n - 1}/${size}`, 'Cross-Origin-Resource-Policy': 'same-origin'}); r.end(b.subarray(0, n)); }); }); return; }
  fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); return; } r.writeHead(200, {'Content-Type': types[path.extname(f)] ?? 'application/octet-stream', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store', 'Content-Length': d.length}); r.end(d); });
}).listen(port, '127.0.0.1');
