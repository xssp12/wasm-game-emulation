// wat.mjs FILE: prints a region's code, one instruction a line (only the instructions the compiler emits)
import fs from 'node:fs';
const b = fs.readFileSync(process.argv[2]); let p = 8;
const u = () => { let n = 0n, s = 0n, x; do { x = b[p++]; n |= BigInt(x & 127) << s; s += 7n } while (x & 128); return Number(n) };
const i = () => { let n = 0n, s = 0n, x; do { x = b[p++]; n |= BigInt(x & 127) << s; s += 7n } while (x & 128); if (x & 64) n -= 1n << s; return n };
const N = {0:'unreachable',1:'nop',5:'else',0xf:'return',0x1a:'drop',0x1b:'select',0x45:'i32.eqz',0x46:'i32.eq',0x47:'i32.ne',0x48:'i32.lt_s',0x49:'i32.lt_u',0x4a:'i32.gt_s',0x4b:'i32.gt_u',0x4c:'i32.le_s',0x4d:'i32.le_u',0x4e:'i32.ge_s',0x4f:'i32.ge_u',0x50:'i64.eqz',0x51:'i64.eq',0x52:'i64.ne',0x53:'i64.lt_s',0x54:'i64.lt_u',0x55:'i64.gt_s',0x56:'i64.gt_u',0x57:'i64.le_s',0x58:'i64.le_u',0x59:'i64.ge_s',0x5a:'i64.ge_u',0x67:'i32.clz',0x68:'i32.ctz',0x69:'i32.popcnt',0x6a:'i32.add',0x6b:'i32.sub',0x6c:'i32.mul',0x71:'i32.and',0x72:'i32.or',0x73:'i32.xor',0x74:'i32.shl',0x75:'i32.shr_s',0x76:'i32.shr_u',0x7c:'i64.add',0x7d:'i64.sub',0x7e:'i64.mul',0x83:'i64.and',0x84:'i64.or',0x85:'i64.xor',0x86:'i64.shl',0x87:'i64.shr_s',0x88:'i64.shr_u',0xa7:'i32.wrap',0xac:'i64.ext_s',0xad:'i64.ext_u'};
while (p < b.length) { const id = b[p++], len = u(), end = p + len;
  if (id === 10) { u(); u(); for (let n = u(); n > 0; n--) { console.log('locals', u(), b[p++].toString(16)); }
    let d = 0; const say = s => console.log('  '.repeat(Math.max(d, 0)) + s);
    while (p < end) { const o = b[p++]; if (o === 0x0b || o === 5) { d--; say(o === 5 ? 'else' : 'end'); if (o === 5) d++; continue; }
      if (o === 2 || o === 3 || o === 4) { say(['block', 'loop', 'if'][o - 2] + ' ' + b[p++].toString(16)); d++; continue; }
      if (o === 0xc || o === 0xd) say((o === 0xc ? 'br ' : 'br_if ') + u()); else if (o === 0x10) say('call ' + u()); else if (o === 0x11 || o === 0x13) { u(); u(); say(o === 0x11 ? 'call_indirect' : 'return_call_indirect'); }
      else if (o >= 0x20 && o <= 0x22) say('local.' + ['get', 'set', 'tee'][o - 0x20] + ' ' + u()); else if (o === 0x41) say('i32.const ' + i()); else if (o === 0x42) say('i64.const ' + i());
      else if (o >= 0x28 && o <= 0x3e) { u(); say('mem' + o.toString(16) + ' +' + u()); } else if (o === 0x44) { p += 8; say('f64.const'); } else if (o === 0xfd) { const s = u(); let t = ''; if (s <= 11 || s >= 84 && s <= 93) { u(); t = ' +' + u(); if (s >= 84 && s <= 91) p++; } else if (s === 12 || s === 13) { t = b.subarray(p, p + 16).toString('hex'); p += 16; } else if (s >= 21 && s <= 34) t = ' lane ' + b[p++]; say('simd ' + s + t); }
      else if (o === 0xfe) { say('atomic ' + b[p++]); u(); u(); } else if (o === 0xfc) say('fc ' + b[p++]); else say(N[o] ?? 'op' + o.toString(16)); } }
  p = end; }
