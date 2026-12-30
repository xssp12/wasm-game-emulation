// What a program writes below some folders is kept in this browser (IndexedDB) and put back at the next start. Runs in the kernel's Worker.
//   const {entries, removed} = await stored(name)        files for the file tree of the next run
//   const keeper = keep(tree, folders, name, told)       looks every two seconds; keeper.now() stores at once
const DATABASE = 'emulator files', open = () => new Promise((ok, no) => { const q = indexedDB.open(DATABASE, 1); q.onupgradeneeded = () => q.result.createObjectStore('files'); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
const done = q => new Promise((ok, no) => { q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
const range = name => IDBKeyRange.bound([name, ''], [name, '\uffff']);

export async function stored(name) {
  const db = await open(), files = db.transaction('files').objectStore('files'), [keys, values] = await Promise.all([done(files.getAllKeys(range(name))), done(files.getAll(range(name)))]); db.close();
  const entries = [], removed = []; keys.forEach(([, path], n) => { const v = values[n]; if (v.gone) removed.push(path); else entries.push({path, type: 'file', mode: v.mode, data: v.data}); });
  return {entries, removed};
}
export async function forget(name) { const db = await open(); await done(db.transaction('files', 'readwrite').objectStore('files').delete(range(name))); db.close(); }

export function keep(tree, folders, name, told = () => {}) {
  const inside = path => folders.some(f => path.startsWith(f + '/')), last = new Map(); let busy = null, seen = -1, count = 0;
  const look = async all => {
    if (tree.mutationSeq === seen && !all) return; const started = tree.mutationSeq, rows = [];
    for (const path of tree.changed) {
      if (!inside(path)) continue;
      const node = tree.resolve(path, tree.root, false);
      if (typeof node === 'number') { if (last.get(path) !== 'gone') { rows.push([path, {gone: true}]); last.set(path, 'gone'); } continue; }
      if (node.kind !== 'file' || last.get(path) === node.writeSeq + '/' + node.ino || node.openCount > 0 && !all) continue;      // a file that is still open is not finished
      const data = tree.read(path); if (data) { rows.push([path, {mode: node.mode, data}]); last.set(path, node.writeSeq + '/' + node.ino); }
    }
    if (rows.length) {
      const db = await open(), t = db.transaction('files', 'readwrite'), files = t.objectStore('files'); for (const [path, v] of rows) files.put(v, [name, path]);
      await new Promise((ok, no) => { t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error); }); db.close(); count += rows.length; told({files: rows.length, count, at: Date.now()});
    }
    if (![...tree.changed].some(p => inside(p) && !last.has(p))) seen = started;
  };
  const now = all => busy ??= look(all).catch(e => told({error: String(e?.message ?? e)})).finally(() => { busy = null; }), timer = setInterval(now, 2000);
  return {now: () => now(true), end() { clearInterval(timer); return now(true); }};
}
