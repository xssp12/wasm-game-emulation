// The browser's file store imitated with a folder on this disk, as much of it as web/store.mjs uses. For tests under Node.
import fs from 'node:fs'; import path from 'node:path';
let locks = '';
/// As in a browser only one can have a file open; whoever ended without closing it does not count.
class Sync {
  constructor(file) {
    this.lock = path.join(locks, file.replace(/[^\w.-]/g, '_'));
    for (;;) { try { fs.writeFileSync(this.lock, String(process.pid), {flag: 'wx'}); break; } catch { let pid = 0; try { pid = Number(fs.readFileSync(this.lock, 'utf8')); } catch { continue; } if (pid === process.pid || fs.existsSync('/proc/' + pid)) throw Object.assign(new Error('somebody else has it open'), {name: 'NoModificationAllowedError'}); fs.unlinkSync(this.lock); } }
    this.fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT);
  }
  getSize() { return fs.fstatSync(this.fd).size; } flush() {} close() { fs.closeSync(this.fd); fs.unlinkSync(this.lock); } truncate(n) { fs.ftruncateSync(this.fd, n); }
  read(b, {at = 0} = {}) { return fs.readSync(this.fd, b, 0, b.length, at); } write(b, {at = 0} = {}) { return fs.writeSync(this.fd, b, 0, b.length, at); }
}
const none = () => Object.assign(new Error('there is no such entry'), {name: 'NotFoundError'});
const file = p => ({kind: 'file', createSyncAccessHandle: async () => new Sync(p), getFile: async () => ({size: fs.statSync(p).size, text: async () => fs.readFileSync(p, 'utf8')})});
const folder = p => ({kind: 'directory',
  async getDirectoryHandle(n, o) { const q = path.join(p, n); if (!fs.existsSync(q)) { if (!o?.create) throw none(); fs.mkdirSync(q); } return folder(q); },
  async getFileHandle(n, o) { const q = path.join(p, n); if (!fs.existsSync(q)) { if (!o?.create) throw none(); fs.writeFileSync(q, ''); } return file(q); },
  async removeEntry(n, o) { const q = path.join(p, n); if (!fs.existsSync(q)) throw none(); if (fs.statSync(q).isDirectory()) { if (!o?.recursive && fs.readdirSync(q).length) throw new Error('not empty'); for (const f of fs.readdirSync(q)) await folder(q).removeEntry(f, o); fs.rmdirSync(q); } else fs.unlinkSync(q); },
  async * entries() { for (const n of fs.readdirSync(p)) yield [n, fs.statSync(path.join(p, n)).isDirectory() ? folder(path.join(p, n)) : file(path.join(p, n))]; }});
export function install(p) { fs.mkdirSync(p, {recursive: true}); locks = path.resolve(p) + '.locks'; fs.mkdirSync(locks, {recursive: true}); Object.defineProperty(globalThis, 'navigator', {value: {storage: {getDirectory: async () => folder(p)}}, configurable: true}); }
