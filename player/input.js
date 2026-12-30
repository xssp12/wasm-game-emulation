// Mouse, keys and touch of the page as entries for the input ring (docs/protocol.md). send([kind, a, b, c, d])
const HID = { Enter: 40, Escape: 41, Backspace: 42, Tab: 43, Space: 44, Minus: 45, Equal: 46, BracketLeft: 47, BracketRight: 48, Backslash: 49, Semicolon: 51, Quote: 52, Backquote: 53, Comma: 54, Period: 55, Slash: 56, CapsLock: 57,
	PrintScreen: 70, ScrollLock: 71, Pause: 72, Insert: 73, Home: 74, PageUp: 75, Delete: 76, End: 77, PageDown: 78, ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82, NumLock: 83, NumpadDivide: 84, NumpadMultiply: 85, NumpadSubtract: 86, NumpadAdd: 87, NumpadEnter: 88, NumpadDecimal: 99, IntlBackslash: 100, ContextMenu: 101,
	ControlLeft: 224, ShiftLeft: 225, AltLeft: 226, MetaLeft: 227, ControlRight: 228, ShiftRight: 229, AltRight: 230, MetaRight: 231 };
for (let i = 0; i < 26; i++) HID['Key' + String.fromCharCode(65 + i)] = 4 + i;
for (let i = 0; i < 10; i++) { HID['Digit' + i] = i ? 29 + i : 39; HID['Numpad' + i] = i ? 88 + i : 98; }
for (let i = 1; i <= 12; i++) HID['F' + i] = 57 + i;

/** Where a picture of w x h really is inside its element: with object-fit: contain the element is larger. */
export function fitted(r, fit, w, h) {
	if (fit !== 'contain' || !(w > 0 && h > 0)) return { left: r.left, top: r.top, width: r.width, height: r.height };
	const k = Math.min(r.width / w, r.height / h); return { left: r.left + (r.width - w * k) / 2, top: r.top + (r.height - h * k) / 2, width: w * k, height: h * k };
}
export const picture = (canvas, w, h) => fitted(canvas.getBoundingClientRect(), getComputedStyle(canvas).objectFit, w, h);
const within = (v, n) => Math.min(n - 1, Math.max(0, v));

/** size() = width and height of the program's picture; wantsLock() = the program wants the mouse for itself. */
export function listen(canvas, send, { size = () => [canvas.width, canvas.height], wantsLock = () => false, touch = null } = {}) {
	const place = e => { const [w, h] = size(), r = picture(canvas, w, h); return [within(Math.round((e.clientX - r.left) * w / r.width), w), within(Math.round((e.clientY - r.top) * h / r.height), h)]; };
	const button = b => [1, 2, 3, 4, 5][b] || 1, down = new Set(), locked = () => document.pointerLockElement === canvas;
	const finger = e => { if (e.pointerType !== 'touch' || !touch) return false; touch.take(e); e.preventDefault(); return true; };       // touch: from touch.js; without it the program gets SDL's own touch events
	canvas.addEventListener('pointercancel', e => { if (!finger(e)) send([3, button(e.button), 0, ...place(e)]); });
	canvas.addEventListener('pointermove', e => { if (finger(e)) return; if (e.pointerType === 'touch') { const r = canvas.getBoundingClientRect(); send([9, e.pointerId, 2, (e.clientX - r.left) / r.width * 65536 | 0, (e.clientY - r.top) / r.height * 65536 | 0]); } for (const m of locked() && e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) { const p = place(m); send([2, p[0], p[1], m.movementX, m.movementY]); } });
	canvas.addEventListener('pointerdown', e => { if (finger(e)) return; canvas.focus(); const p = place(e); if (wantsLock() && !locked() && e.pointerType === 'mouse') canvas.requestPointerLock?.({ unadjustedMovement: true })?.catch?.(() => canvas.requestPointerLock()); else canvas.setPointerCapture?.(e.pointerId); send([2, p[0], p[1], 0, 0]); send([3, button(e.button), 1, ...p]); e.preventDefault(); });
	canvas.addEventListener('pointerup', e => { if (finger(e)) return; send([3, button(e.button), 0, ...place(e)]); });
	canvas.addEventListener('mousedown', e => e.preventDefault()); canvas.addEventListener('contextmenu', e => e.preventDefault());
	canvas.addEventListener('wheel', e => { const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1; send([4, Math.round(e.deltaX * k * 1.2), Math.round(-e.deltaY * k * 1.2)]); e.preventDefault(); }, { passive: false });
	addEventListener('keydown', e => { const k = HID[e.code]; if (!k) return; send([1, k, 1, e.repeat ? 1 : 0]); down.add(k); if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) send([8, e.key.codePointAt(0)]); if (!(e.metaKey || (e.ctrlKey && e.shiftKey))) e.preventDefault(); });
	addEventListener('keyup', e => { const k = HID[e.code]; if (!k) return; down.delete(k); send([1, k, 0]); });
	// A key that is held while the window loses the focus would stay down for ever.
	addEventListener('blur', () => { for (const k of down) send([1, k, 0]); down.clear(); send([6, 0]); });
	addEventListener('focus', () => send([6, 1]));
}
