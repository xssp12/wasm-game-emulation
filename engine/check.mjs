// Reads a WebAssembly module and says which tail calls leave it: `return_call` to an imported function, `return_call_indirect` and
// `return_call_ref` always (their target may be anywhere). WebKit without its fix of late 2026 can crash on those, so the default form has none.
export function leavingTailCalls(module) {
  const b = module instanceof Uint8Array ? module : new Uint8Array(module), found = []; let p = 8, imported = 0, seen = 0;
  if (b.length < 8 || b[0] !== 0 || b[1] !== 0x61 || b[2] !== 0x73 || b[3] !== 0x6d) throw new Error('this is not a WebAssembly module');
  const u = () => { let n = 0, s = 1, x; do { x = b[p++]; n += (x & 127) * s; s *= 128; } while (x & 128); return n; }, skip = () => { while (b[p++] & 128); }, text = () => { const n = u(); p += n; };
  const limits = () => { const f = u(); u(); if (f & 1) u(); };
  while (p < b.length) {
    const id = b[p++], length = u(), end = p + length;
    if (id === 2) for (let n = u(); n > 0; n--) { text(); text(); const kind = b[p++]; if (kind === 0) { imported++; u(); } else if (kind === 1) { p++; limits(); } else if (kind === 2) limits(); else if (kind === 3) p += 2; else { p++; u(); } }
    if (id === 10) for (let n = u(), k = 0; k < n; k++) { const size = u(), stop = p + size; seen++; body(stop, imported + k); if (p !== stop) throw new Error('function ' + k + ' was not read to its end'); }
    p = end;
  }
  function memarg() { const align = u(); if (align & 64) u(); u(); }
  function body(stop, name) {
    for (let n = u(); n > 0; n--) { u(); p++; }
    while (p < stop) {
      const at = p, op = b[p++];
      if (op === 0x02 || op === 0x03 || op === 0x04) skip();                                              // block type
      else if (op === 0x0c || op === 0x0d || op === 0x10 || op >= 0x20 && op <= 0x26 || op === 0xd2 || op === 0x14) skip();
      else if (op === 0x0e) { for (let n = u(); n >= 0; n--) skip(); }
      else if (op === 0x11) { skip(); skip(); }
      else if (op === 0x12) { const f = u(); if (f < imported) found.push({at, function: name, what: 'return_call to the imported function ' + f}); }
      else if (op === 0x13) { skip(); skip(); found.push({at, function: name, what: 'return_call_indirect'}); }
      else if (op === 0x15) { skip(); found.push({at, function: name, what: 'return_call_ref'}); }
      else if (op === 0x1c) { for (let n = u(); n > 0; n--) p++; }
      else if (op >= 0x28 && op <= 0x3e) memarg();
      else if (op === 0x3f || op === 0x40 || op === 0x41 || op === 0x42 || op === 0xd0) skip();
      else if (op === 0x43) p += 4; else if (op === 0x44) p += 8;
      else if (op === 0xfc) { const s = u(); if (s === 8 || s === 10 || s === 12 || s === 14) { skip(); skip(); } else if (s >= 9 && s <= 17) skip(); }
      else if (op === 0xfd) { const s = u(); if (s <= 11 || s === 92 || s === 93) memarg(); else if (s === 12 || s === 13) p += 16; else if (s >= 21 && s <= 34) p++; else if (s >= 84 && s <= 91) { memarg(); p++; } }
      else if (op === 0xfe) { if (u() === 3) p++; else memarg(); }
      else if (!(op <= 0x01 || op === 0x05 || op === 0x0b || op === 0x0f || op === 0x1a || op === 0x1b || op >= 0x45 && op <= 0xc4 || op === 0xd1)) throw new Error('unknown instruction ' + op.toString(16) + ' at ' + at);
    }
  }
  if (!seen) throw new Error('a module without a function');
  return found;
}
export function mustStayInside(module) { const [first] = leavingTailCalls(module); if (first) throw new Error(`a tail call leaves its module: ${first.what} in function ${first.function}, byte ${first.at}`); }
