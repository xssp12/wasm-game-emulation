// damage.mjs [SEED]: entries whose beginning is damaged at random places: the index has to be built all the same, at once, and nothing wrong may come out of it
import {Kept, Keeper, W, keptBuffer, pack, unitsOf} from '../../engine/kept.mjs'; import {sum} from '../../web/store.mjs';
let x = Number(process.argv[2] ?? 1) * 7919 + 13; const rnd = n => (x = Math.imul(x, 1664525) + 1013904223 >>> 0) % n; let bad = 0, slowest = 0, refused = 0;
const guest = new Uint8Array(1 << 20).map((_, n) => Math.imul(n, 2654435761) >>> 24);
const entry = at => pack({bits: 32, pages: 4096, hands: false, slots: new Uint32Array([3, at]), bytes: new Uint8Array(500).fill(at & 255), units: [0, 1, 2].map(n => ({n, at: at + 64 * n, inside: 0, instructions: 9, full: true, loop: false, gives: false, ranges: [at + 64 * n, at + 64 * n + 40], calls: [at + 64], needs: [], silent: [7]}))}, guest);
const HARD = [0xFFFFFFFF, 0x7FFFFFFF, 0x80000000, 0x10000000, 65536, 0];
for (let round = 0; round < 3000; round++) {
  const e = entry(4096 + 256 * rnd(1000)), w = new Uint32Array(e.buffer, 0, new Uint32Array(e.buffer, 0, 2)[1]); for (let k = rnd(3) + 1; k--;) w[2 + rnd(w.length - 2)] = rnd(2) ? HARD[rnd(HARD.length)] : rnd(4294967296);
  const t = performance.now(); try { const u = unitsOf(w); if (u.length * 13 > w.length) bad++; } catch { refused++; } slowest = Math.max(slowest, performance.now() - t); if (slowest > 200) { console.log('takes too long: round', round); process.exit(1); }
}
console.log(`3000 damaged beginnings: ${refused} refused, ${bad} with more units than fit, slowest ${slowest.toFixed(1)} ms`); process.exit(bad ? 1 : 0);
