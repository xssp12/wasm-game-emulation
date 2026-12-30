// Runs the player, in a worker or in the page itself. { buffer, offset, canvas } from the page: the piece of memory that the program's graphics library shares with it.
import { Player } from './player.js';
import { H, SIZE, LISTS, initShared, sendInput, told } from './shared.js';
/** post(message) goes to the page; the result takes the page's messages. */
export function host(post) {
let player, say = t => post({ log: t });
addEventListener('error', e => say(`player stopped: ${e.error ? told(e.error) : e.message}`));
addEventListener('unhandledrejection', e => say(`player stopped: ${told(e.reason)}`));
return async m => {
	if (m.input) { if (player) sendInput(player.w, ...m.input); return; }
	if (m.stats) { const s = player.stats; post({ stats: { ...s }, renderer: player.renderer }); if (m.stats === 'reset') Object.assign(s, { draws: 0, frames: 0, questions: 0, bytes: 0, busy: 0 }); return; }
	if (!m.canvas) return;
	// Asked before anything is connected: Safari's engine has WebGL in the page, but not everywhere in workers.
	if (typeof document === 'undefined' && !new OffscreenCanvas(1, 1).getContext('webgl2')) { post({ noWebGL: true }); return; }
	const buffer = m.buffer || new SharedArrayBuffer(SIZE), offset = m.offset || 0;
	if (!m.buffer) initShared(buffer);
	try {
		player = new Player(buffer, offset, m.canvas, { log: say, known: m.known, debug: m.debug, only: LISTS[m.only], onfailure: f => say(`refused\n--- vertex\n${f.vt}\n--- fragment\n${f.ft}`), onshader: s => say(`shader ${s.id}: ${s.log}${m.verbose ? s.src : ''}`), onframe: n => { if (m.frames) post({ frame: n }); } });
		if (m.interval !== undefined) Object.defineProperty(player, 'interval', { get: () => m.interval, set() {} });
		player.start();
		// What the page's input has to know: the picture's size, whether the program wants the mouse for itself, whether the pointer is shown.
		let seen = ''; setInterval(() => { const v = { width: player.width, height: player.height, lock: player.w[H.LOCK] !== 0, pointer: player.w[H.POINTER] !== 0 }, k = JSON.stringify(v); if (k !== seen) { seen = k; post({ view: v }); } }, 60);
		setInterval(() => { const known = player.known.take(); if (known.length) post({ known }); }, 3000);
		post({ ready: true, renderer: player.renderer, buffer, offset });
	} catch (e) { say('player: ' + told(e)); }
};
}
