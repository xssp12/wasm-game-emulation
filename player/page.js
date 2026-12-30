// Everything the page needs, in one call: the player (in a worker, or in the page where a worker has no WebGL 2), mouse, keys, fingers, sound.
//   const g = attach(canvas, { buffer, offset });      the shared piece of a guest in this page
// known: sums of shader texts that were right in an earlier start; learned(sums): new ones (known.js keeps them).
// Further options: say(text), changed(view), ready(renderer), onlyPage, tap(samples), and debug, verbose, interval, only for the player.
import { listen } from './input.js';
import { listenTo } from './sound.js';
import { fingers } from './touch.js';
export function attach(canvas, { say = console.log, changed, ready, learned = null, onlyPage = false, tap = null, touchFirst = false, ...player } = {}) {
	const g = { view: { width: canvas.width, height: canvas.height, lock: false, pointer: true }, sound: null, stats: null, inPage: false, drawn: canvas };
	let post = () => {}, worker = null;
	const take = m => {
		if (m.log) say(m.log);
		if (m.known) learned?.(m.known);
		if (m.stats) g.stats = m.stats;
		if (m.view) { g.view = m.view; canvas.style.cursor = m.view.pointer ? 'default' : 'none'; if (!m.view.lock && document.pointerLockElement === canvas) document.exitPointerLock(); touch.changed(); changed?.(m.view); }
		if (m.noWebGL && !g.inPage) here();
		if (m.ready) { g.sound = listenTo(m.buffer, m.offset, { tap }); ready?.(m.renderer + (g.inPage ? ' (in the page)' : '')); }
	};
	/** On a canvas of its own that lies under the first one, because the first one has been given away; that one still takes the input. */
	const here = async () => {
		g.inPage = true; worker?.terminate(); const { host } = await import('./host.js'), c = g.drawn = document.createElement('canvas'), under = () => { const r = canvas.getBoundingClientRect(); c.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;pointer-events:none`; };
		canvas.before(c); canvas.style.background = 'transparent'; canvas.style.position ||= 'relative'; under(); new ResizeObserver(under).observe(canvas); addEventListener('resize', under); addEventListener('scroll', under);
		const t = host(take); post = m => t(m); t({ canvas: c, ...player });
	};
	const send = input => post({ input }), size = () => [g.view.width || canvas.width, g.view.height || canvas.height], touch = fingers(canvas, send, { view: () => { const [width, height] = size(); return { width, height, lock: g.view.lock }; }, now: touchFirst });
	if (!canvas.hasAttribute('tabindex')) canvas.tabIndex = 0;
	listen(canvas, send, { touch, size, wantsLock: () => g.view.lock });
	g.ask = () => post({ stats: true });
	if (onlyPage || !canvas.transferControlToOffscreen) here();
	else {
		worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); worker.onmessage = ({ data }) => take(data); worker.onerror = e => say(`player: ${e.message} ${e.filename || ''}:${e.lineno || ''}`);
		const off = canvas.transferControlToOffscreen(); post = m => worker.postMessage(m); worker.postMessage({ canvas: off, ...player }, [off]);
	}
	return g;
}
