// Fingers for games that know only mouse and keys: a stick under the left thumb walks, any other finger looks around, round buttons press keys or mouse buttons.
// Where the program shows a pointer (menus), a finger is the mouse and the controls are hidden. Everything drawn here lets touches through: places are worked out from the picture's size.
const KEY = { w: 26, a: 4, s: 22, d: 7 };
/** key: HID code, or mouse: button. at: place from the lower right corner (right of the picture for x < 0 from the left), in parts of the picture's shorter side. */
export const BUTTONS = [
	{ name: 'first', mouse: 1, at: [0.17, 0.42], r: 0.085, color: '#4aa8ff', icon: '<ellipse cx="50" cy="50" rx="17" ry="27"/>' },
	{ name: 'second', mouse: 3, at: [0.40, 0.42], r: 0.085, color: '#ff9b3d', icon: '<ellipse cx="50" cy="50" rx="17" ry="27"/>' },
	{ name: 'jump', key: 44, at: [0.17, 0.17], r: 0.085, color: '#e8ecef', icon: '<path d="M30 56 50 34 70 56M50 36V70"/>' },
	{ name: 'use', key: 8, at: [0.40, 0.17], r: 0.07, color: '#e8ecef', icon: '<path d="M32 42V32H42M58 32H68V42M68 58V68H58M42 68H32V58"/><circle cx="50" cy="50" r="6"/>' },
	{ name: 'menu', key: 41, at: [0.09, 0.92], r: 0.045, color: '#e8ecef', icon: '<path d="M30 38H70M30 50H70M30 62H70"/>' },
];
import { picture } from './input.js';
export function fingers(canvas, send, { view, buttons = BUTTONS, look = 1.5, now = false } = {}) {
	const layer = document.createElement('div'), svg = (inner, color) => `<svg viewBox="0 0 100 100" width="100%" height="100%" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><circle cx="50" cy="50" r="46" stroke-width="2.5" fill="rgba(12,16,22,.28)" stroke-opacity=".75"/>${inner}</svg>`;
	layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;display:none;z-index:5;user-select:none;-webkit-user-select:none'; canvas.style.touchAction = 'none'; document.body.append(layer);
	const probe = document.createElement('div'); probe.style.cssText = 'position:fixed;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)'; document.body.append(probe);
	const part = (inner, color) => { const e = document.createElement('div'); e.style.cssText = 'position:absolute;transform:translate(-50%,-50%);transition:opacity .12s'; e.innerHTML = svg(inner, color); e.style.opacity = '.6'; layer.append(e); return e; };
	const ring = part('', '#e8ecef'), knob = part('', ''), drawn = buttons.map(b => ({ b, e: part(b.icon, b.color), x: 0, y: 0, r: 0 }));
	knob.innerHTML = '<svg viewBox="0 0 100 100" width="100%" height="100%"><circle cx="50" cy="50" r="26" fill="rgba(232,236,239,.45)"/></svg>';
	const down = new Map(), held = new Set(); let used = now, rest = null, unit = 1;
	const put = (e, x, y, r) => { e.style.left = `${x}px`; e.style.top = `${y}px`; e.style.width = e.style.height = `${r * 2}px`; };
	const place = () => {
		const c = canvas.getBoundingClientRect(), s = getComputedStyle(probe), pad = n => parseFloat(s[`padding${n}`]) || 0, L = Math.max(c.left, pad('Left')), R = Math.min(c.right, innerWidth - pad('Right')), Bo = Math.min(c.bottom, innerHeight - pad('Bottom')), T = Math.max(c.top, pad('Top')); unit = Math.min(R - L, Bo - T);
		for (const d of drawn) { d.x = R - d.b.at[0] * unit; d.y = Bo - d.b.at[1] * unit; d.r = d.b.r * unit; put(d.e, d.x, d.y, d.r); }
		rest = { x: L + unit * 0.24, y: Bo - unit * 0.26, half: (L + R) / 2 }; stick(null);
	};
	const stick = s => { const r = unit * 0.13, a = s || rest; put(ring, a.x, a.y, r); put(knob, a.x + (s ? s.dx : 0), a.y + (s ? s.dy : 0), r); ring.style.opacity = knob.style.opacity = s ? '.95' : '.5'; };
	const press = (k, on) => { if (on === held.has(k)) return; if (on) held.add(k); else held.delete(k); send([1, k, on ? 1 : 0, 0]); };
	const walk = (x, y) => { const l = Math.hypot(x, y), on = l > unit * 0.035, a = 0.38 * l; press(KEY.w, on && -y > a); press(KEY.s, on && y > a); press(KEY.a, on && -x > a); press(KEY.d, on && x > a); };
	const button = (d, on) => { d.e.style.opacity = on ? '1' : '.6'; if (d.b.mouse) send([3, d.b.mouse, on ? 1 : 0, 0, 0]); else press(d.b.key, on); };
	const point = e => { const v = view(), c = picture(canvas, v.width, v.height); return [Math.round((e.clientX - c.left) * v.width / c.width), Math.round((e.clientY - c.top) * v.height / c.height)]; };
	const show = () => { const on = used && view().lock; if ((layer.style.display === 'none') === on) { layer.style.display = on ? '' : 'none'; if (on) place(); else for (const id of [...down.keys()]) up(id); } };
	const up = id => { const f = down.get(id); if (!f) return; down.delete(id); if (f.kind === 'stick') { walk(0, 0); stick(null); } if (f.button) button(f.button, false); if (f.kind === 'mouse') send([3, 1, 0, ...f.last]); };
	addEventListener('resize', () => { if (layer.style.display !== 'none') place(); });
	return {
		show,
		/** The program's wish has changed. */
		changed: show,
		/** Takes a pointer event of a finger. */
		take(e) {
			const id = e.pointerId;
			if (e.type === 'pointerdown') {
				if (!used) used = true; show(); canvas.focus(); try { canvas.setPointerCapture(id); } catch {}
				if (!view().lock) { const p = point(e); down.set(id, { kind: 'mouse', last: p }); send([2, ...p, 0, 0]); send([3, 1, 1, ...p]); return; }
				const b = drawn.find(d => Math.hypot(e.clientX - d.x, e.clientY - d.y) < d.r * 1.25);
				if (!b && e.clientX < rest.half && ![...down.values()].some(f => f.kind === 'stick')) { const f = { kind: 'stick', x: e.clientX, y: e.clientY, dx: 0, dy: 0 }; down.set(id, f); stick(f); return; }
				down.set(id, { kind: 'look', x: e.clientX, y: e.clientY, button: b, left: [0, 0] }); if (b) button(b, true);
			} else if (e.type === 'pointermove') {
				const f = down.get(id); if (!f) return;
				if (f.kind === 'mouse') { const p = f.last = point(e); send([2, ...p, 0, 0]); }
				else if (f.kind === 'stick') { const x = e.clientX - f.x, y = e.clientY - f.y, l = Math.hypot(x, y), m = unit * 0.1, k = l > m ? m / l : 1; f.dx = x * k; f.dy = y * k; stick(f); walk(x, y); }
				else {      // steps in points of the picture; what is lost by rounding comes with the next one
					const v = view(), c = picture(canvas, v.width, v.height), k = look * v.height / c.height, x = (e.clientX - f.x) * k + f.left[0], y = (e.clientY - f.y) * k + f.left[1], a = Math.round(x), b = Math.round(y); f.left = [x - a, y - b]; f.x = e.clientX; f.y = e.clientY; if (a || b) send([2, 0, 0, a, b]);
				}
			} else up(id);
		},
	};
}
