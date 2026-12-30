#!/usr/bin/env node
// serve-game.mjs PROGRAM_FOLDER LAUNCH.json [--port 8787] [--report FILE] [--address A --name NAME --cert FILE --key FILE]
// Hands out the page and, read only, a folder of yours with a 32-bit or 64-bit Linux program, on 127.0.0.1. The page asks for the program's
// files by number and in pieces; nothing is copied, nothing leaves this computer. With --address it listens there instead, for a device of yours that opens
// https://NAME:PORT/; that needs a certificate, because browsers give shared memory only to https pages. Whoever reaches that address can read the
// program's files: use it only in a network of your own.
// The page sends nothing by itself. With ?report=1 in its address it tells this server every ten seconds how fast it is, which browser it runs in and what went wrong
// (no picture, no file name), and --report FILE writes that down; with ?steps=1 it also says what it does while it starts, which is printed here. Nobody else gets it.
// LAUNCH.json: {title, about, mount, args, cwd, env, starts: [{label, args, reads}], keep: [folders whose changes are stored in the browser],
//   files: {path: text}, small files of your own beside the program's; libraries: [names of this computer's 32-bit libraries], without: [paths below `mount` that are left out], warm, silent: [arguments]}
import http from 'node:http'; import https from 'node:https'; import fs from 'node:fs'; import path from 'node:path'; import {execFileSync} from 'node:child_process';
import {directory, single} from './directory.mjs';
const args = process.argv.slice(2), option = (name, other) => { const n = args.indexOf('--' + name); return n < 0 ? other : args.splice(n, 2)[1]; }, port = Number(option('port', 8787)), report = option('report', null), address = option('address', '127.0.0.1'), cert = option('cert', null), key = option('key', null), name = option('name', address);
const here = address === '127.0.0.1', hosts = new Set((here ? ['127.0.0.1', 'localhost'] : [name]).map(h => h.toLowerCase()));
if (!here && !(cert && key)) { console.error('--address needs --cert and --key: browsers give shared memory only to https pages'); process.exit(2); }
const page = path.resolve(import.meta.dirname, '..'), [folder, launch] = args.map(a => path.resolve(a)); if (!launch) { console.error('usage: serve-game.mjs PROGRAM_FOLDER LAUNCH.json [--port N] [--report FILE]'); process.exit(2); }
const p = JSON.parse(fs.readFileSync(launch, 'utf8')), mount = p.mount ?? '/program', paths = [], number = f => 'files/' + (paths.push(f) - 1), libs = '/usr/lib32', guest = page + '/build/guest32';

const list = [{path: '/tmp', type: 'dir', mode: 0o1777}, {path: '/home/player', type: 'dir', mode: 0o755}, ...directory(mount, folder, number).filter(f => !(p.without ?? []).some(w => (f.path + '/').startsWith(mount + '/' + w + '/')))];
const own = new Map([['/lib/ld-linux.so.2', libs + '/ld-linux.so.2']]);
for (const name of p.libraries ?? []) {
  const file = libs + '/' + name; if (!fs.existsSync(file)) { console.error('not on this computer, left out: ' + file); continue; }
  own.set(file, file); for (const m of execFileSync('ldd', [file], {encoding: 'utf8'}).matchAll(/=> (\/usr\/lib32\/\S+)/g)) own.set(m[1], m[1]);
}
for (const [to, from] of own) list.push(single(to, from, number));
list.push({path: '/emulator', type: 'dir', mode: 0o755}); for (const name of fs.readdirSync(guest)) list.push(single('/emulator/' + name, guest + '/' + name, number));      // OpenGL and SDL2 for the page
for (const d of ['/etc/fonts', '/usr/share/fontconfig']) if (fs.existsSync(d)) list.push(...directory(d, d, number));
if (fs.existsSync('/usr/share/fonts')) list.push(...directory('/usr/share/fonts', '/usr/share/fonts', number).filter(f => f.type === 'dir' || /(DejaVuSans|LiberationSans|NotoSans)-?(Regular|Bold)?\.ttf$/.test(f.path)));
list.push({path: '/etc/passwd', type: 'file', mode: 0o644, data: 'player:x:1000:1000:player:/home/player:/bin/sh\n'});
for (const [to, text] of Object.entries(p.files ?? {})) list.push({path: to, type: 'file', mode: 0o644, data: text});
const program = {...p, files: undefined, mount: undefined, libraries: undefined, without: undefined, list: 'list.json', report: '/report', env: {HOME: '/home/player', USER: 'player', PATH: '/usr/bin', LANG: 'C.UTF-8', ...p.env}};

const types = {'.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json'};
const always = {'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-store'};
const send = (r, code, type, body, more = {}) => { r.writeHead(code, {...always, 'Content-Type': type, 'Content-Length': body.length, ...more}); r.end(body); }, none = r => send(r, 404, 'text/plain', Buffer.from('not here'));
const serve = (q, r) => {
  if (!hosts.has((q.headers.host ?? '').replace(/:\d+$/, '').toLowerCase())) return send(r, 403, 'text/plain', Buffer.from('only for ' + (here ? 'this computer' : 'the name it was started with')));
  const at = new URL(q.url, 'http://x').pathname;
  if (q.method === 'POST') {
    if (at !== '/report' && at !== '/step') return none(r); let body = '';
    if (at === '/step') { q.on('data', d => { if (body.length < 2000) body += d; }).on('end', () => { r.writeHead(204, always); r.end(); const line = new Date().toISOString().slice(11, 23) + ' ' + body.replace(/[^\x20-\x7e]/g, ' ').slice(0, 1200); console.log(line); if (report) fs.appendFileSync(report + '.steps', line + '\n'); }); return; }
    q.on('data', d => { if (body.length < 1e6) body += d; }).on('end', () => { r.writeHead(204, always); r.end(); let line; try { line = JSON.stringify(JSON.parse(body)); } catch { return; } if (report) fs.appendFileSync(report, line + '\n'); });
    return;
  }
  if (at === '/') { r.writeHead(302, {...always, Location: '/web/play.html'}); return r.end(); }
  const [, one] = /^\/web\/own\/(.+)$/.exec(at) ?? [];
  if (one === 'program.json') return send(r, 200, types['.json'], Buffer.from(JSON.stringify(program)));
  if (one === 'list.json') return send(r, 200, types['.json'], Buffer.from(JSON.stringify(list)));
  if (one) {
    const n = /^files\/(\d+)$/.exec(one), file = n && paths[Number(n[1])], part = /^bytes=(\d+)-(\d+)$/.exec(q.headers.range ?? ''); if (!file || !part) return none(r);
    const [a, b] = [Number(part[1]), Number(part[2])]; if (b < a || b - a >= 16 << 20) return none(r);
    return fs.open(file, 'r', (e, fd) => { if (e) return none(r); const size = fs.fstatSync(fd).size, want = Buffer.allocUnsafe(Math.max(0, Math.min(b + 1, size) - a)); fs.read(fd, want, 0, want.length, a, (e, got) => { fs.close(fd, () => {}); if (e) return none(r); send(r, 206, 'application/octet-stream', want.subarray(0, got), {'Content-Range': `bytes ${a}-${a + got - 1}/${size}`}); }); });
  }
  let file; try { file = path.join(page, path.normalize(decodeURIComponent(at))); } catch { return none(r); }
  if (!file.startsWith(page + '/')) return none(r); fs.readFile(file, (e, d) => e ? none(r) : send(r, 200, types[path.extname(file)] ?? 'application/octet-stream', d));
};
(cert ? https.createServer({cert: fs.readFileSync(cert), key: fs.readFileSync(key)}, serve) : http.createServer(serve)).listen(port, address, () => console.log(`${cert ? 'https' : 'http'}://${here ? '127.0.0.1' : name}:${port}/   (${paths.length} files of the program and its libraries, ${Math.round(list.reduce((n, f) => n + (f.size ?? 0), 0) / 1e6)} MB, read when they are needed)`)).on('error', e => { console.error(e.message); process.exit(1); });
