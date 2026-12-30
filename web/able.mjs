// What this browser has to have. stop: without it nothing runs; slow: it runs with less; page: the pictures are drawn in the page instead of a Worker.
const bytes = (...b) => new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, ...b]);
const SIMD = bytes(1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11);                       // i8x16.splat, i8x16.popcnt
const inWorker = () => new Promise(answer => {
  const code = `let a = false; try { a = !!new OffscreenCanvas(1, 1).getContext('webgl2'); } catch {} postMessage(a);`; let w;
  const end = a => { clearTimeout(late); w?.terminate(); answer(a); }, late = setTimeout(end, 4000, false);
  try { w = new Worker(URL.createObjectURL(new Blob([code], {type: 'text/javascript'}))); w.onmessage = e => end(e.data); w.onerror = () => end(false); } catch { end(false); }
});
export async function missing() {
  const stop = [], slow = [];
  if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') stop.push(globalThis.isSecureContext === false ? 'Memory that several threads share is missing: browsers give it only to pages from this computer or over https.' : 'Memory that several threads share is missing: the server has to send Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp.');
  else try { new WebAssembly.Memory({initial: 1, maximum: 65536, shared: true}); } catch (e) { stop.push('This browser does not give 4 GB of address space to WebAssembly (' + e.message + ').'); }
  if (!WebAssembly.validate(SIMD)) stop.push('WebAssembly\'s vector instructions (SIMD) are missing: the browser is too old.');
  let page = false; const c = document.createElement('canvas').getContext('webgl2');
  if (!c) stop.push('WebGL 2 is missing: no pictures can be drawn. It may be switched off in the browser\'s settings.');
  else { c.getExtension('WEBGL_lose_context')?.loseContext(); page = !await inWorker(); if (page) slow.push('This browser draws WebGL only in the page itself, which is slower.'); }
  return {stop, slow, page};
}
