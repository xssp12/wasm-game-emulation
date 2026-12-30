import {loadModules} from '../engine.mjs';
import {Mini} from './mini-core.mjs';
onmessage = async ({data: {program, runs, options}}) => {
  const get = async url => new Uint8Array(await (await fetch(url)).arrayBuffer());
  const mods = await loadModules(name => get(new URL('../' + name, import.meta.url))), elf = await get(program), rows = [];
  for (const args of runs) {
    let out = ''; const t0 = performance.now(), m = new Mini(mods, {options, out: b => out += new TextDecoder().decode(b)}); let r;
    try { m.start(elf, ['program', ...args]); r = m.run(); } catch (e) { r = String(e); }
    rows.push({args: args.join(' '), result: r, seconds: +((performance.now() - t0) / 1000).toFixed(2), out: out.slice(0, 200)}); postMessage({row: rows.at(-1)});
  }
  postMessage({done: rows});
};
