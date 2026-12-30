// The page: shows the guest's frame buffer, passes keys on, says how fast it is. The kernel and the guest run in Workers.
const $ = id => document.getElementById(id), query = new URLSearchParams(location.search), started = performance.now();
const canvas = $('screen'), log = $('log'), stats = {pictures: 0, title: null, perSecond: [], loaded: null};
globalThis.emulator = {stats, frame: null, key: null};           // for tests

if (!crossOriginIsolated) { $('state').textContent = 'This page needs shared memory. Its server has to send Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp (serve.mjs does).'; throw new Error('not isolated'); }

const kernel = new Worker(new URL('./kernel-worker.mjs', import.meta.url), {type: 'module'});
const threads = new Map(); let paint = null, picture = null, graphics = null, drawing = null;
kernel.onmessage = ({data}) => {
  if (data.op === 'text') { log.textContent = (log.textContent + data.text).slice(-4000); log.scrollTop = 1e9; }
  else if (data.op === 'progress') $('state').textContent = data.text;
  else if (data.op === 'loaded') { stats.loaded = performance.now() - started; $('state').textContent = 'Starting'; }
  else if (data.op === 'picture') { const {memory, address, width, height} = data; canvas.width = width; canvas.height = height; paint = canvas.getContext('2d', {alpha: false}); picture = {memory, address, width, height, image: paint.createImageData(width, height), last: 0}; }
  else if (data.op === 'graphics') graphics(data);
  else if (data.op === 'numbers') { (stats.threads ??= {})[data.tid] = data.stats; stats.files = data.files; }
  else if (data.op === 'thread') {           // the kernel's Worker cannot start Workers in this browser
    const file = new URL('../host/thread-worker.mjs', import.meta.url), w = new Worker(file, {type: 'module'}); threads.set(data.tid, w);
    w.onerror = e => kernel.postMessage({op: 'thread failed', tid: data.tid, text: String(e.message || `the Worker ${file.pathname} did not start`)}); w.postMessage(data.first, [data.first.port]);
  } else if (data.op === 'end thread') { threads.get(data.tid)?.terminate(); threads.delete(data.tid); }
  else if (data.op === 'end') { stats.end = data; $('state').textContent = data.error ? 'Stopped: ' + data.error : 'The program ended (' + data.status + ')'; report(); }
};
kernel.onerror = e => { const text = String(e.message || 'the kernel\'s Worker (kernel-worker.mjs) did not start'); $('state').textContent = 'Error: ' + text; stats.end = {error: text}; report(); };
if (query.has('numbers')) { let last = performance.now(), gap = 0; stats.frameGaps = []; const f = now => { gap = Math.max(gap, now - last); last = now; requestAnimationFrame(f); }; requestAnimationFrame(f); setInterval(() => { stats.frameGaps.push(Math.round(gap)); gap = 0; }, 1000); }   // the browser's own longest pause
const report = globalThis.emulator.report = () => { if (query.has('report')) fetch('/report', {method: 'POST', body: JSON.stringify({agent: navigator.userAgent, ...stats, log: log.textContent.slice(0, 1500) + ' ... ' + log.textContent.slice(1500).slice(-1500)})}); };

// The picture is copied from the guest's memory at every refresh of the screen; it counts as new when any sampled pixel differs.
function show() {
  requestAnimationFrame(show);
  if (!picture) return;
  const {memory, address, width, height, image} = picture, from = new Uint32Array(memory.buffer, address, width * height), to = new Uint32Array(image.data.buffer);
  let sum = 0;
  for (let i = 0; i < from.length; i++) { const p = from[i]; to[i] = 0xff000000 | (p & 0xff) << 16 | p & 0xff00 | p >>> 16 & 0xff; sum = Math.imul(sum ^ p, 0x01000193) + 0x9e3779b9 | 0; }
  if (sum === picture.last) return;
  picture.last = sum; stats.pictures++; paint.putImageData(image, 0, 0);
  if (stats.title === null && from.reduce((n, p) => n + ((p & 0xffffff) !== 0), 0) > from.length / 4) stats.title = performance.now() - started;   // a real picture, not a black screen
}
show();
let before = 0; setInterval(() => {
  if (drawing && !stats.end) { const shown = Atomics.load(drawing, 36); stats.perSecond.push(shown - before); (stats.clock ??= []).push(Date.now()); $('state').textContent = `${shown - before} pictures a second`; before = shown; if (stats.title === null && shown > 0) stats.title = performance.now() - started; return; }
  if (!picture || stats.end) return;
  const n = stats.pictures - before; before = stats.pictures; stats.perSecond.push(n);
  $('state').textContent = `${n} pictures a second. First picture after ${((stats.title ?? 0) / 1000).toFixed(1)} s.`;
}, 1000);

// Linux key codes by the browser's key names
const CODES = {Escape: 1, Minus: 12, Equal: 13, Backspace: 14, Tab: 15, Enter: 28, ControlLeft: 29, ShiftLeft: 42, Comma: 51, Period: 52, Slash: 53, ShiftRight: 54, AltLeft: 56, Space: 57, CapsLock: 58, F1: 59, F2: 60, F3: 61, F4: 62, F5: 63, F6: 64, F7: 65, F8: 66, F9: 67, F10: 68, F11: 87, F12: 88, ControlRight: 97, AltRight: 100, ArrowUp: 103, ArrowLeft: 105, ArrowRight: 106, ArrowDown: 108};
'1234567890'.split('').forEach((c, n) => { CODES['Digit' + c] = 2 + n; });
[['QWERTYUIOP', 16], ['ASDFGHJKL', 30], ['ZXCVBNM', 44]].forEach(([row, at]) => row.split('').forEach((c, n) => { CODES['Key' + c] = at + n; }));
const key = globalThis.emulator.key = (name, down) => { const code = CODES[name]; if (code) kernel.postMessage({op: 'key', code, value: down ? 1 : 0}); return !!code; };
addEventListener('keydown', e => { if (!e.metaKey && key(e.code, true)) e.preventDefault(); });
addEventListener('keyup', e => { if (key(e.code, false)) e.preventDefault(); });
if (matchMedia('(pointer: coarse)').matches) document.body.classList.add('touch');
for (const b of document.querySelectorAll('[data-key]')) {
  const press = down => e => { e.preventDefault(); b.classList.toggle('down', down); key(b.dataset.key, down); };
  b.addEventListener('pointerdown', press(true)); for (const n of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(n, press(false));
}

// What to run: a small JSON file, {files: {guest path: address}, args, env, screen, warm} (warm: how often code is interpreted
// before it is compiled).
const list = new URL(query.get('program') ?? 'programs/doom.json', location.href), program = await fetch(list).then(r => r.json());
$('about').textContent = program.about ?? ''; document.title = program.title ?? document.title;
if (program.screen === 'opengl') await openGraphics();
kernel.postMessage({op: 'start', ...program, check: query.has('check'), warm: Number(query.get('warm') ?? program.warm ?? 0), names: query.has('names'), reportMs: Number(query.get('numbers') ?? 0), folder: program.folder ? {list: new URL(program.folder.list, list).href} : null, fromPage: query.has('page-threads'), files: Object.fromEntries(Object.entries(program.files ?? {}).map(([to, from]) => [to, new URL(from, list).href]))});

// A program that draws with OpenGL: the player has the canvas and reads the calls from the shared piece of memory. It lives in a Worker of its own, or in
// the page where the browser gives a Worker no WebGL 2 (?page-player=1 asks for that).
async function openGraphics() {
  const {attach} = await import('../player/page.js');
  graphics = ({buffer, address}) => {
    const g = attach(canvas, {buffer, offset: address, debug: query.has('debug'), only: query.get('only'), onlyPage: query.has('page-player'),
      say: t => { log.textContent = (log.textContent + t + '\n').slice(-20000); },
      ready: r => { stats.renderer = r; $('state').textContent = 'Drawing with ' + r; setInterval(told, 1000); }});
    const told = () => {
      const m = g.stats, p = stats.player ?? {}, d = n => Math.round((m[n] ?? 0) - (p[n] ?? 0)); g.ask(); if (!m || m === stats.player) return;
      if (query.has('numbers')) (stats.playerPerSecond ??= []).push([d('frames'), d('draws'), d('questions'), d('busy')]); stats.player = m;
    };
    drawing = new Int32Array(buffer, address, 1024);
  };
}
if (query.has('drive')) import('./drive.mjs');
if (query.has('seconds')) setTimeout(() => { stats.seconds = (performance.now() - started) / 1000; stats.startedAt = Date.now() - (performance.now() - started); report(); }, 1000 * query.get('seconds'));
