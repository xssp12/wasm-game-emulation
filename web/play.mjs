// The page for playing a program from a folder of your own: a start page, what is being done while it loads, sound, mouse, full screen, speed.
// The server (host/serve-game.mjs) hands out own/program.json: {title, about, starts: [{label, args, reads}], keep: [folders], ...} and the folder's files.
import {machine} from './machine.mjs';
import {attach} from '../player/page.js';
import {forget as forgetShaders, load as loadShaders} from '../player/known.js';
import {H} from '../player/shared.js';
import {mark, steps} from './steps.mjs';
import {missing} from './able.mjs';
import {forgetAll, kept} from './store.mjs';
import {freshCode} from './room-probe.mjs';
import {collect} from '../engine/collect.mjs';
const $ = id => document.getElementById(id), canvas = $('screen'), query = new URLSearchParams(location.search), opened = performance.now(), seconds = () => (performance.now() - opened) / 1000;
const webkit = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium/.test(navigator.userAgent);      // its room for machine code is given back only when a Worker ends
const errors = [], clean = t => String(t).replace(/(?:\/[^\s/'":]+){2,}/g, p => /\.(m?js|wasm|html)\b/.test(p) ? p.replace(/^.*\//, '') : '(a path)').slice(0, 600);     // a report names no file of the program
const wrong = t => { t = clean(t); if (errors.length < 40 && errors.at(-1) !== t) errors.push(t); };
addEventListener('error', e => wrong(e.message)); addEventListener('unhandledrejection', e => wrong(e.reason?.message ?? e.reason));
const state = globalThis.emulator = {phase: 'front', perSecond: [], read: {bytes: 0, reads: 0}, errors, saved: null, first: null, playing: null, start: null, locks: 0, inputs: 0, text: ''};

mark('page: loaded, ' + navigator.userAgent);
const lacks = await missing(); mark('page: looked for what is needed: ' + (lacks.stop.length ? 'missing ' + lacks.stop.join('; ') : 'all there') + (lacks.slow.length ? '; without ' + lacks.slow.join('; ') : ''));
if (lacks.stop.length) { state.phase = 'cannot'; state.lacks = lacks.stop; $('title').textContent = 'This browser cannot run it'; $('about').textContent = lacks.stop.join(' '); throw new Error('missing: ' + lacks.stop.join(' ')); }
const touch = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches || query.has('touch');
const list = new URL(query.get('program') ?? 'own/program.json', location.href), program = await fetch(list).then(r => { if (!r.ok) throw new Error('the server has no program for this page'); return r.json(); }).catch(e => { $('title').textContent = 'No program'; $('about').textContent = e.message; throw e; });
document.title = $('title').textContent = program.title; $('about').textContent = [program.about, ...lacks.slow].filter(Boolean).join(' ');
// The size of the program's picture: it stands in its arguments as {width} and {height}
const sizes = program.sizes ?? [[1280, 720]], small = Math.min(screen.width, screen.height) < 600; let size = sizes.find(s => s.join('x') === (query.get('size') ?? localStorage.getItem('size'))) ?? (small ? sizes.at(-1) : sizes[0]);
const sized = () => { [canvas.width, canvas.height] = size; for (const b of $('sizes').children) b.classList.toggle('on', b.textContent === size.join(' x ')); };
if (sizes.length > 1) for (const s of sizes) { const b = document.createElement('button'); b.textContent = s.join(' x '); b.onclick = () => { size = s; localStorage.setItem('size', s.join('x')); sized(); }; $('sizes').append(b); } sized();
const filled = a => a.map(x => x === '{width}' ? String(size[0]) : x === '{height}' ? String(size[1]) : x);

// ---- the picture: the program's OpenGL calls, drawn by the player ----
let words = null, g = null, renderer = '', view = {lock: false};
let shaders = {list: [], add() {}}; if (query.get('store') !== '0' && query.get('kept') !== '0') loadShaders().then(s => { shaders = s; });      // which of the program's shaders were right before
const draw = ({buffer, address}) => {
  mark('page: the player is started'); if (webkit && query.get('handles') !== '0') setInterval(() => collect(buffer, 24), 5000);
  words = state.words = new Int32Array(buffer, address, 1024);
  g = state.g = attach(canvas, {buffer, offset: address, known: shaders.list, learned: n => shaders.add(n), say: t => { if (/error|refused|lost|fail/i.test(t)) wrong('graphics: ' + t); }, changed: v => { view = v; hint(); }, onlyPage: query.has('page-player') || lacks.page, touchFirst: touch,
    ready: r => { mark('page: the player is ready, ' + r); renderer = r; dispatchEvent(new Event('touchend')); }});       // the click on Start counts for the sound as well; the program opens its sound much later
};

// ---- what is going on ----
let doing = 'Loading the emulator', from = 0, share = null, wants = 0; const MB = n => Math.round(n / 1e6);
function say() {
  if (state.phase === 'front' || state.phase === 'over') return;
  const s = Math.round((performance.now() - from) / 1000); $('work').hidden = state.phase === 'playing'; let t = doing;
  if (state.phase === 'loading' && state.read.reads) t = wants ? `Reading the program's files: ${MB(state.read.bytes)} of about ${MB(wants)} MB` : `Reading the program's files: ${MB(state.read.bytes)} MB so far`;
  if (state.phase === 'loading' && wants && state.read.bytes > wants * 0.97) t = 'All files are read. The program prepares its first scene';
  share = wants ? Math.min(0.99, state.read.bytes / wants) : null; $('doing').textContent = `${t}. ${s} s${share === null ? '' : ` (${Math.round(share * 100)} %)`}${state.first === null ? '' : '. The first pictures are there, it is still slow'}`; state.text = $('doing').textContent;
  $('bar').hidden = share === null; $('bar').firstElementChild.style.width = 100 * (share ?? 0) + '%';
}
setInterval(say, 250);
/// For a second with hardly a picture (only with ?steps=1): what each thread did. A thread is heard at its system calls; one that is silent computes or sleeps in a call.
let fresh = '-'; if (steps) setInterval(() => { if (state.phase !== 'front' && state.phase !== 'over') fresh = freshCode().toFixed(1); }, 30000);
let told2 = new Map(); function weak() {
  const now = performance.now(), parts = [];
  for (const [tid, s] of Object.entries(state.threads ?? {})) {
    const e = s.engines?.[0] ?? {}, b = told2.get(tid) ?? {}, fresh = (s.slow ?? []).filter(x => x[0] > (b.slow ?? 0)), more = (e.regions ?? 0) - (b.regions ?? 0), ms = (e.compileMs ?? 0) + (e.moduleMs ?? 0) - (b.ms ?? 0); told2.set(tid, {slow: s.slow?.at(-1)?.[0] ?? 0, regions: e.regions ?? 0, ms: (e.compileMs ?? 0) + (e.moduleMs ?? 0)});
    const quiet = now - s.heard; if (quiet < 1500 && !fresh.length && more <= 0) continue;
    parts.push(`${tid}:${quiet > 1500 ? ` silent ${(quiet / 1000).toFixed(0)} s` : ''}${more > 0 ? ` +${more} regions ${Math.round(ms)} ms` : ''}${fresh.slice(-3).map(x => ` ${x[1]} ${x[2]} ms (${x[3]} translating)`).join(',')}`);
  }
  const f = state.store?.counts?.counts; return ` | ${parts.slice(0, 6).join('; ')} | queue ${words ? `${Atomics.load(words, H.HEAD) - Atomics.load(words, H.TAIL) | 0}` : '-'} drawn ${words ? Atomics.load(words, H.SHOWN) : '-'}, sound ${g?.sound?.context?.state ?? 'none'}, files ${f ? `${f.fetched} fetched ${f.kept} kept` : '-'}, errors ${errors.length}${state.room ? ', ' + state.room : ''}`;
}
let before = 0, quick = 0, steady = 0, readBefore = 0, still = 0; setInterval(() => {
  if (!words || state.phase === 'over') return; const shown = Atomics.load(words, H.SHOWN), n = shown - before; before = shown; state.perSecond.push(n); $('speed').textContent = n + ' pictures/s';
  if (n > 0 && state.first === null) { state.first = seconds(); mark('page: the first picture is shown'); }
  if (steps) { const t = Object.values(state.threads ?? {}), sum = k => t.reduce((a, s) => a + (s.engines?.[0]?.[k] ?? 0), 0); fetch('/step', {method: 'POST', keepalive: true, body: `second ${Math.round(seconds())}: ${state.phase}, ${n} pictures, ${MB(state.read.bytes)} MB read, ${sum('regions')} regions, ${MB(sum('live'))} MB of modules, ${t.length} threads, ${t.reduce((a, s) => a + (s.moves ?? 0), 0)} ${query.get('code') === 'trim' ? 'times given back' : 'moves'}, ${sum('collects')} collections asked, fresh code ${fresh} ms, flags lost ${sum('lostFlags')} passed on ${sum('passed')}, slow accesses ${sum('missed')} places ${sum('exact')}, pops learned ${sum('learned')}${state.code ? `, translations: ${state.code.store ? `${sum('taken')} taken, ${sum('kept')} kept` : 'not kept, ' + state.code.why}` : ''}${n < 5 ? weak() : ''}`}).catch(() => {}); }
  quick = n >= 20 ? quick + 1 : 0; still = state.read.bytes === readBefore ? still + 1 : 0; readBefore = state.read.bytes; steady = n > 0 && still >= 5 ? steady + 1 : 0;      // it plays: fast for two seconds, or, on a slow device, pictures in ten seconds in a row while nothing is read
  if (state.phase === 'loading' && (quick >= 2 || steady >= 10)) { state.phase = 'playing'; state.playing = (performance.now() - from) / 1000; localStorage.setItem('reads ' + program.title + ' ' + state.start, state.read.bytes); say(); hint(); }
}, 1000);

const m = machine({
  text: d => { if (query.has('test')) state.log = ((state.log ?? '') + d.text).slice(-200000); }, file: d => { state.file = d.data && new TextDecoder().decode(d.data); state.files = (state.files ?? 0) + 1; },
  progress: d => { doing = d.text; }, loaded: () => { doing = 'Starting the program'; }, reading: d => { state.read = d; },
  room: d => { state.room = d.text; }, last: d => { state.last = d.text; mark('page: from the start before: ' + d.text); console.log(d.text); note('The page stood still in the start before. This start goes on from what was stored.', 10); }, code: d => { state.code = d; }, store: d => { (state.store ??= {})[d.kind] = d; }, graphics: draw, numbers: d => { (state.threads ??= {})[d.tid] = d.stats; d.stats.heard = performance.now(); },
  saved: d => { if (d.error) { wrong('saving: ' + d.error); note('Could not store files in this browser: ' + d.error, 8); } else if (d.kept) { $('saves').textContent = `${d.kept} files that the program wrote earlier are stored in this browser (saved games, settings).`; $('forget').hidden = false; } else if (d.files) { state.saved = d; } },
  end: d => { state.phase = 'over'; state.end = {status: d.status, error: d.error && clean(d.error)}; if (d.error) wrong('stopped: ' + d.error); document.exitPointerLock?.(); $('work').hidden = false; $('bar').hidden = true; $('doing').textContent = d.error ? 'The emulator stopped: ' + (/memory|allocation/i.test(d.error) ? 'this browser gave it no more memory. Close other tabs, choose the smaller picture and start again. (' + clean(d.error) + ')' : clean(d.error)) : 'The program has ended. Reload the page to start again.'; report(); },
});
if (program.keep?.length) m.stored(program.title); else $('saves').textContent = 'Saved games are not kept: they are gone after a reload.';
$('forget').onclick = () => { m.forget(program.title); $('forget').hidden = true; $('saves').textContent = 'Deleted.'; };

// The program's files are kept in this browser, so that the next start does not fetch them again
const KEEP = 1.6e9, KEEP_CODE = 256e6, keeps = query.get('store') !== '0' && !!navigator.storage?.getDirectory;
const showKept = async () => { const n = keeps ? await kept() : 0; $('kept').textContent = !keeps ? '' : n > 1e6 ? `${MB(n)} MB of the program's files and translated code are kept on this device for a faster start.` : 'The program\'s files and its translated code are kept on this device while it runs, for a faster next start.'; $('forgetall').hidden = n <= 1e6; };
showKept(); $('forgetall').onclick = async () => { $('forgetall').hidden = true; forgetShaders(); $('kept').textContent = await forgetAll() ? 'Forgotten.' : 'It could not be deleted: another tab uses it.'; };

for (const [n, s] of program.starts.entries()) {
  const b = document.createElement('button'); b.textContent = s.label; b.dataset.start = n; if (n === 0) b.className = 'main'; $('starts').append(b);
  b.onclick = () => {
    if (state.phase !== 'front') return; state.phase = 'loading'; state.start = s.label; from = performance.now(); mark('page: ' + s.label + ' pressed, picture ' + size.join('x')); $('front').hidden = true; $('tools').hidden = false; canvas.focus();
    wants = Number(localStorage.getItem('reads ' + program.title + ' ' + s.label)) || s.reads || 0;
    if (keeps) navigator.storage.persist?.().then(ok => { state.persistent = ok; }).catch(() => {});
    m.start({store: keeps ? KEEP : 0, code: keeps && query.get('kept') !== '0' ? KEEP_CODE : 0, args: filled([...program.args, ...(query.has('silent') ? program.silent ?? [] : []), ...s.args]), cwd: program.cwd, env: {WGE_SIZE: size.join('x'), ...program.env}, screen: 'opengl', folder: {list: new URL(program.list, list).href}, warm: Number(query.get('warm') ?? program.warm ?? 0), room: Number(query.get('room') ?? (webkit ? 64 : 0)), trims: query.get('code') === 'trim', handles: Number(query.get('handles') ?? (webkit ? 24 : 0)), full: query.has('full') ? query.get('full') === 'refuse' ? 'refuse' : query.get('full') !== '0' : webkit, keep: program.keep, name: program.title, reportMs: steps ? 1000 : query.has('numbers') ? 3000 : 0});
    say();
  };
}

// ---- mouse, full screen, speed ----
let noteTimer = 0; function note(t, s) { $('note').textContent = t; $('note').hidden = false; clearTimeout(noteTimer); noteTimer = setTimeout(() => { $('note').hidden = true; }, s * 1000); }
let told = false; function hint() { if (state.phase === 'playing' && !told) { told = true; note(`${touch ? 'Left thumb walks, right thumb looks; the round buttons are drawn over the picture.' : 'Click into the picture to look around with the mouse; Esc gives the mouse back.'}${program.keep?.length ? ' Saved games and settings are stored in this browser and are there again after a reload.' : ' Saved games are gone after a reload.'}`, 14); } }
// The browser keeps Esc for itself while the mouse is held: the program gets it from here, once.
let escape = 0; addEventListener('keydown', e => { state.inputs++; if (e.code === 'Escape') escape = performance.now(); }, {capture: true});
document.addEventListener('pointerlockchange', () => {
  const held = document.pointerLockElement === canvas; document.body.classList.toggle('held', held); if (held) { state.locks++; return; }
  if (view.lock && document.hasFocus() && performance.now() - escape > 300) setTimeout(() => { if (performance.now() - escape > 300) for (const [type, after] of [['keydown', 0], ['keyup', 60]]) setTimeout(() => dispatchEvent(new KeyboardEvent(type, {code: 'Escape', key: 'Escape'})), after); }, 120);
});
$('full').onclick = () => { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.({navigationUI: 'hide'}); canvas.focus(); };
const rate = on => { $('speed').hidden = !on; localStorage.setItem('speed', on ? '1' : '0'); }; rate(localStorage.getItem('speed') !== '0'); $('rate').onclick = () => { rate($('speed').hidden); canvas.focus(); };
addEventListener('pagehide', () => m.save()); addEventListener('beforeunload', e => { m.save(); if (state.phase === 'playing') e.preventDefault(); }); document.addEventListener('visibilitychange', () => { if (document.hidden) m.save(); });

// ---- a report for the server the page came from, only when the address asks for it (?report=1): speed, browser, errors; no picture, no file name ----
const reports = query.has('report') && program.report; let sent = 0; async function report() {
  const sound = await Promise.race([g?.sound?.stats?.() ?? null, new Promise(ok => setTimeout(ok, 500, null))]).catch(() => null);
  const body = JSON.stringify({at: new Date().toISOString(), seconds: Math.round(seconds()), agent: navigator.userAgent, cores: navigator.hardwareConcurrency, screen: [innerWidth, innerHeight, devicePixelRatio], renderer, start: state.start, phase: state.phase, firstPicture: state.first && +state.first.toFixed(1), playingAfter: state.playing && +state.playing.toFixed(1), readMB: MB(state.read.bytes), perSecond: state.perSecond.slice(sent), mouseHeld: state.locks, keys: state.inputs, sound: g?.sound?.context ? {state: g.sound.context.state, ...sound} : null, stored: state.saved?.count ?? 0, end: state.end ?? null, errors});
  sent = state.perSecond.length; if (reports) fetch(reports, {method: 'POST', body, keepalive: true}).catch(() => {});
}
if (reports) setInterval(() => { if (state.phase !== 'front') report(); }, 10000);
state.report = report; state.machine = m;
