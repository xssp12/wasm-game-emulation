// tail-calls.mjs PROGRAM ARGS...: no module may leave itself with a tail call (engine/check.mjs says why). Every region the program needs is looked
// at, and the helpers and the compiler too. Two small modules made here with such calls show that the check sees them.
import fs from 'node:fs'; import {loadModules} from '../engine.mjs'; import {leavingTailCalls} from '../check.mjs'; import {Mini} from './mini-core.mjs';
const read = async name => fs.readFileSync(import.meta.dirname + '/../' + name), [program, ...args] = process.argv.slice(2); let modules = 0, leaving = 0;
const look = code => { modules++; leaving += leavingTailCalls(code).length; };
look(await read('compiler.wasm')); look(await read('helpers.wasm'));
const m = new Mini(await loadModules(read), {options: {onCompiled: () => look(m.engine.last)}}); m.start(fs.readFileSync(program), ['program', ...args]); const result = m.run();
const small = (...code) => Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 2, 15, 2, 1, 101, 1, 102, 0, 0, 1, 101, 1, 116, 1, 112, 0, 1, 3, 2, 1, 0, 10, code.length + 4, 1, code.length + 2, 0, ...code, 11);
const bad = [small(0x12, 0), small(0x41, 0, 0x13, 0, 0)]; for (const b of bad) new WebAssembly.Module(b); const seen = bad.map(b => leavingTailCalls(b).length), own = leavingTailCalls(small(0x12, 1)).length;
const right = result === 0 && modules > 20 && leaving === 0 && seen.every(n => n === 1) && own === 0;
console.log(`${right ? 'right' : 'WRONG'}: result ${result}, ${modules} modules, ${leaving} tail calls that leave their module; the two made on purpose were ${seen.every(n => n === 1) ? 'seen' : 'NOT seen'}`);
process.exit(right ? 0 : 1);
