// mini.mjs PROGRAM ARGS...: runs a static program on the engine with the test kernel of mini-core.mjs
import fs from 'node:fs'; import path from 'node:path';
import {loadModules} from '../engine.mjs';
import {Mini} from './mini-core.mjs';
const here = import.meta.dirname;
const check = !!process.env.CHECK;
export async function modules() { return loadModules(async name => fs.readFileSync(here + '/../' + name)); }
if (process.argv[1] === import.meta.filename) {
  const m = new Mini(await modules(), {out: b => process.stdout.write(b), options: {check, warm: Number(process.env.WARM ?? 0), maxInstructions: Number(process.env.MAX ?? 1500), ...(process.env.DUMP ? {onCompiled(rip, r, code) { fs.writeFileSync(process.env.DUMP + '/' + rip.toString(16) + '.wasm', this.last); }} : {})}}), t0 = performance.now();
  m.start(fs.readFileSync(process.argv[2]), [path.basename(process.argv[2]), ...process.argv.slice(3)]);
  let r; try { r = m.run(); } catch (e) { console.error(e); if (m.engine.last) fs.writeFileSync('bad.wasm', m.engine.last); r = 'exception at ' + m.engine.rip.toString(16); }
  const s = m.engine.stats;
  console.error(JSON.stringify({result: r, seconds: +((performance.now() - t0) / 1000).toFixed(2), regions: s.regions, instructions: s.instructions, KB: s.bytes >> 10, compileMs: Math.round(s.compileMs), moduleMs: Math.round(s.moduleMs), finds: s.finds, steps: m.stepped, unknownCall: m.unknownCall}));
}
