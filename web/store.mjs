// What is kept on this device between two starts, in the browser's own file store (OPFS) of this page's address. For one Worker at a time.
// Entries are appended to files of up to SEGMENT bytes; when the limit is reached the oldest file goes. Every entry has a sum over its head and one
// over its bytes: what is damaged or half written is as if it were not there. Everything here may fail; then the program plays without it.
//   entry: u32 MAGIC, bytes of the key, bytes of the data, sum and second sum of the data, sum of head and key, 0, 0 | key | data, filled up to 8
const MAGIC = 0x31454757, HEAD = 32, SEGMENT = 64 << 20, FOLDER = 'emulator store';
const up = n => n + 7 & ~7, encoder = new TextEncoder(), decoder = new TextDecoder();
export function sum(bytes) {
  let a = 0x811c9dc5 ^ bytes.length, b = 0; const words = bytes.byteOffset % 4 === 0 ? new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length >> 2) : new Uint32Array(bytes.slice(0, bytes.length & ~3).buffer);
  for (let n = 0; n < words.length; n++) { a = Math.imul(a ^ words[n], 0x9e3779b1); a ^= a >>> 15; b = b + a | 0; }
  for (let n = bytes.length & ~3; n < bytes.length; n++) { a = Math.imul(a ^ bytes[n], 0x01000193); b = b + a | 0; }
  return [a >>> 0, b >>> 0];
}
/// Only one tab at a time uses it: waits a moment (a page that was just reloaded still lets go), then null.
async function alone(name, ms) {
  if (!navigator.locks) return true;
  const stop = new AbortController(), late = setTimeout(() => stop.abort(), ms);
  return new Promise(ok => navigator.locks.request(name, {signal: stop.signal}, () => { clearTimeout(late); ok(true); return new Promise(() => {}); }).catch(() => ok(false)));
}
export class Store {
  /// name: a folder of its own; version: when it differs from what is there, everything there goes
  static async open(name, {limit, version = '1', wait = 4000, segment = SEGMENT}) {
    if (!navigator.storage?.getDirectory || !await alone(FOLDER + ' ' + name, wait)) return null;
    const top = await (await navigator.storage.getDirectory()).getDirectoryHandle(FOLDER, {create: true}); let folder = await top.getDirectoryHandle(name, {create: true});
    const files = []; let right = false; for await (const [file, handle] of folder.entries()) { if (/^s\d+$/.test(file)) files.push([Number(file.slice(1)), handle]); else if (file === 'version') right = await (await handle.getFile()).text() === version; }
    if (!right) {
      await top.removeEntry(name, {recursive: true}); folder = await top.getDirectoryHandle(name, {create: true}); files.length = 0;
      const h = await (await folder.getFileHandle('version', {create: true})).createSyncAccessHandle(); h.write(encoder.encode(version), {at: 0}); h.flush(); h.close();
    }
    const store = new Store(); Object.assign(store, {folder, limit, segment, segments: [], entries: new Map(), bytes: 0, damaged: 0, closed: false, opening: null});
    for (const [number, handle] of files.sort((a, b) => a[0] - b[0])) try { store.#scan(number, await handle.createSyncAccessHandle()); } catch { /* one file that cannot be opened: the others are still good */ }
    await store.#next(); return store;
  }
  #scan(number, handle) {
    const all = handle.getSize(), s = {number, handle, end: 0, keys: new Set()}, head = new Uint8Array(1024), view = new DataView(head.buffer);
    for (let at = 0; at + HEAD <= all;) {
      const got = handle.read(head, {at}), key = view.getUint32(4, true), data = view.getUint32(8, true);
      if (got < HEAD || view.getUint32(0, true) !== MAGIC || key > 900 || got < HEAD + key || at + up(HEAD + key + data) > all || this.#headSum(head, key) !== view.getUint32(20, true)) { this.damaged++; at = this.#nextHead(handle, at + 8, all); continue; }
      const name = decoder.decode(head.subarray(HEAD, HEAD + key)); this.#put(name, {s, at: at + HEAD + key, length: data, sums: [view.getUint32(12, true), view.getUint32(16, true)]}); s.end = at += up(HEAD + key + data);
    }
    if (s.end < all) handle.truncate(s.end);
    this.segments.push(s); this.bytes += s.end;
  }
  /// Where something begins again that looks like an entry; whether it is one says its sum.
  #nextHead(handle, from, all) {
    const some = new Uint8Array(1 << 18), words = new Uint32Array(some.buffer);
    for (let at = from; at + HEAD <= all; at += some.length) { const n = handle.read(some, {at}) >> 2; for (let k = 0; k < n; k += 2) if (words[k] === MAGIC) return at + 4 * k; }
    return all;
  }
  #headSum(head, key) { const own = head.slice(0, HEAD + key); own.fill(0, 20, HEAD); return sum(own)[0]; }
  #put(key, entry) { const old = this.entries.get(key); if (old) old.s.keys.delete(key); this.entries.set(key, entry); entry.s.keys.add(key); }
  async #next() {
    const number = (this.segments.at(-1)?.number ?? 0) + 1; if (this.segments.length && this.segments.at(-1).end < this.segment / 2) return;
    this.segments.push({number, handle: await (await this.folder.getFileHandle('s' + number, {create: true})).createSyncAccessHandle(), end: 0, keys: new Set()});
  }
  has(key) { return this.entries.has(key); }
  length(key) { return this.entries.get(key)?.length ?? -1; }
  /// Reads an entry into `into` (its length must fit). False: it is not there, or no longer right.
  read(key, into) {
    const e = this.entries.get(key); if (!e || e.length !== into.length) return false;
    try { if (e.s.handle.read(into, {at: e.at}) === e.length) { const [a, b] = sum(into); if (a === e.sums[0] && b === e.sums[1]) return true; } } catch { /* as if it were not there */ }
    this.entries.delete(key); e.s.keys.delete(key); this.damaged++; return false;
  }
  /// The beginning of an entry, as it is: not compared with its sum. False: it is not there.
  peek(key, into) { const e = this.entries.get(key); if (!e || e.length < into.length) return false; try { return e.s.handle.read(into, {at: e.at}) === into.length; } catch { return false; } }
  /// Appends an entry. False: it was not kept.
  write(key, data) {
    const s = this.segments.at(-1), name = encoder.encode(key), size = up(HEAD + name.length + data.length); if (this.closed || !s || name.length > 900) return false;
    const [a, b] = sum(data), head = new Uint8Array(HEAD + name.length), view = new DataView(head.buffer); view.setUint32(0, MAGIC, true); view.setUint32(4, name.length, true); view.setUint32(8, data.length, true); view.setUint32(12, a, true); view.setUint32(16, b, true);
    head.set(name, HEAD); view.setUint32(20, this.#headSum(head, name.length), true);
    try {      // the bytes first, the head last: a write that is cut short leaves no valid head
      const {handle, end} = s; if (handle.write(data, {at: end + head.length}) !== data.length) throw new Error('full'); if (size > head.length + data.length) handle.write(new Uint8Array(size - head.length - data.length), {at: end + head.length + data.length});
      if (handle.write(head, {at: end}) !== head.length) throw new Error('full');
      this.#put(key, {s, at: end + head.length, length: data.length, sums: [a, b]}); s.end += size; this.bytes += size;
    } catch { try { s.handle.truncate(s.end); } catch { /* the next start cuts it */ } if (!this.#dropOldest()) this.closed = true; return false; }      // the disk is full: the oldest goes
    while (this.bytes > this.limit && this.#dropOldest());
    if (s.end >= this.segment && !this.opening) this.opening = this.#next().catch(() => { this.closed = true; }).finally(() => { this.opening = null; });
    return true;
  }
  #dropOldest() {
    if (this.segments.length < 2) return false; const s = this.segments.shift(); for (const key of s.keys) this.entries.delete(key); this.bytes -= s.end;
    s.handle.close(); this.folder.removeEntry('s' + s.number).catch(() => {}); return true;
  }
  flush() { try { this.segments.at(-1)?.handle.flush(); } catch { /* it is written later */ } }
}
/// For the page, before the program runs: how many bytes are kept, and all of it away.
export async function kept() {
  let n = 0; try { const walk = async d => { for await (const h of d.values()) if (h.kind === 'directory') await walk(h); else n += (await h.getFile()).size; }; await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle(FOLDER)); } catch { /* nothing there */ } return n;
}
export async function forgetAll() { try { await (await navigator.storage.getDirectory()).removeEntry(FOLDER, {recursive: true}); return true; } catch (e) { return e?.name === 'NotFoundError'; } }
