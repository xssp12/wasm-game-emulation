// A folder of the host as a list of files for the emulator: names and sizes only, the contents are read when a program asks for them.
import fs from 'node:fs'; import path from 'node:path';
/// entries for `folder` placed at `to`; `name(path)` gives the name under which the contents are asked for later
export function directory(to, folder, name = p => p) {
  const list = [];
  const walk = (at, from) => {
    list.push({path: at, type: 'dir', mode: 0o755});
    for (const e of fs.readdirSync(from, {withFileTypes: true})) {
      const here = at + '/' + e.name, there = path.join(from, e.name), s = fs.statSync(there);
      if (s.isDirectory()) walk(here, there); else if (s.isFile()) list.push({path: here, type: 'file', mode: s.mode & 0o777, size: s.size, time: Math.round(s.mtimeMs), remote: name(there)});
    }
  };
  walk(to, folder); return list;
}
export const single = (to, from, name = p => p) => { const s = fs.statSync(from); return {path: to, type: 'file', mode: 0o755, size: s.size, time: Math.round(s.mtimeMs), remote: name(from)}; };
/// Reads for Node: the name is the host's path.
const open = new Map();
export const diskFiles = {
  readRange(name, offset, count, into) { let fd = open.get(name); if (fd === undefined) open.set(name, fd = fs.openSync(name, 'r')); const own = Buffer.allocUnsafe(count), n = fs.readSync(fd, own, 0, count, offset); into.set(own.subarray(0, n)); return n; },
  readWhole: name => new Uint8Array(fs.readFileSync(name)),
};
