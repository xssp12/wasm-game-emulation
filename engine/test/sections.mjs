import fs from 'node:fs'; const m = new WebAssembly.Module(fs.readFileSync(process.argv[2]));
console.log(WebAssembly.Module.imports(m).map(i => i.module + '.' + i.name + ':' + i.kind).join(' ')); console.log(WebAssembly.Module.exports(m).map(i => i.name + ':' + i.kind).join(' '));
const b = fs.readFileSync(process.argv[2]); let p = 8; while (p < b.length) { const id = b[p++]; let n = 0, s = 0, x; do { x = b[p++]; n |= (x & 127) << s; s += 7 } while (x & 128); if (id === 11) console.log('DATA SECTION', n); p += n; }
