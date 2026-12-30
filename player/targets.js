// Colour targets with an sRGB format. Desktop OpenGL switches encoding and decoding on and off between draws, on the same bytes (GL_FRAMEBUFFER_SRGB,
// GL_TEXTURE_SRGB_DECODE). In WebGL the storage decides. So such a target may have two storages of which one is current:
//   's': SRGB8_ALPHA8, the hardware encodes, and blends light;  'l': RGBA8, it writes and blends the bytes.
// A draw without blending can use either (the shader converts). A draw that blends needs the right one, and the contents move over first.
import { format, S3TC } from './formats.js';
const T2D = 0x0DE1, COLOR0 = 0x8CE0;

const methods = {
	/** May this attachment have two storages? A renderbuffer or a plain 2D texture with one level. */
	twoWays(f) { const c = f.color; return !!c && c.srgb === true && (c.rb ? true : c.k === 1 && !c.mips && !c.s3tc && f.level === 0 && !(c.top > 0)); },
	/** Does the hardware encode what is written into target f? */
	encodes(f) { const c = f.color; return !!c && c.srgb === true && c.store === 's'; },
	/** What the shader has to do with its colour: 0 nothing, 'd' decode (the hardware would encode although the program does not want it), 'e' encode. */
	outMode(f) { const c = f.color; if (!c || c.srgb !== true) return 0; const on = this.enabled.has(0x8DB9); return on === (c.store === 's') ? 0 : on ? 'e' : 'd'; },

	/** Before a draw into f. */
	fit(f) {
		const c = f.color; if (!c || c.srgb !== true) return; const want = this.enabled.has(0x8DB9) ? 's' : 'l';
		if (c.store !== want && this.twoWays(f)) {
			if (c.fresh || c.clear) this.change(c, want, false); else if (this.enabled.has(0x0BE2) && !this.blendCopies) this.change(c, want, true);
		}
		c.fresh = false; c.clear = null;
	},
	/** Makes `want` the current storage. copy: the contents move along; otherwise they are nothing, or one colour (c.clear). */
	change(c, want, copy) {
		const gl = this.gl, old = c.rb || c.t, k = want === 's' ? gl.SRGB8_ALPHA8 : gl.RGBA8, sc = this.enabled.has(gl.SCISSOR_TEST); this.stats.moves = (this.stats.moves || 0) + 1;
		if (!c.twin) {
			if (c.rb) { c.twin = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, c.twin); if (c.samples) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, c.samples, k, c.w, c.h); else gl.renderbufferStorage(gl.RENDERBUFFER, k, c.w, c.h); }
			else { c.twin = gl.createTexture(); this.editBind(1, c.twin); gl.texImage2D(T2D, 0, k, c.w, c.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); for (const [p, v] of c.params) this.applyParam(c, p, v); }
		}
		const now = c.twin; c.twin = old; if (c.rb) c.rb = now; else c.t = now; c.store = want; if (c.asked !== undefined) c.fmt = format(S3TC[c.asked] ? 0x8C43 : c.asked, want === 'l');
		const set = (target, x) => (c.rb ? gl.framebufferRenderbuffer(target, COLOR0, gl.RENDERBUFFER, x) : gl.framebufferTexture2D(target, COLOR0, T2D, x, 0));
		for (const f of c.users || []) { gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, f.fb); set(gl.DRAW_FRAMEBUFFER, now); }
		if (copy || c.clear) {
			let from = c.rb ? null : { t: old, w: c.w, h: c.h }; if (sc) gl.disable(gl.SCISSOR_TEST);
			if (copy && c.rb) {      // several samples can only be read through a copy
				from = this.copyTex(want === 's' ? gl.RGBA8 : gl.SRGB8_ALPHA8, c.w, c.h); const a = this.readFbo ||= gl.createFramebuffer(); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a); set(gl.READ_FRAMEBUFFER, old);
				gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, from.fb); gl.blitFramebuffer(0, 0, c.w, c.h, 0, 0, c.w, c.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
			}
			const b = this.drawFbo ||= gl.createFramebuffer(); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, b); set(gl.DRAW_FRAMEBUFFER, now);
			if (copy) this.copyDraw(from, want === 's' ? 'wge_dec' : 'wge_enc', 0, 0, c.w, c.h, 1, 1, false, false);
			else { const m = this.maskNow; gl.colorMask(true, true, true, true); gl.clearBufferfv(gl.COLOR, 0, this.clearFor(c.clear.color, c.clear.on, want === 's')); gl.colorMask(...m); }
			gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, COLOR0, gl.RENDERBUFFER, null); if (sc) gl.enable(gl.SCISSOR_TEST);
		}
		this.real.draw = this.real.read = undefined; this.fbDirty = true; this.keyDirty = this.bindDirty = this.clearDirty = true;
	},
	/** The clear colour for a storage: on = the program wants it encoded, hw = the hardware does it. */
	clearFor(col, on, hw) {
		if (on === hw) return col; const lim = x => Math.min(1, Math.max(0, x));
		return col.map((x, i) => (i === 3 ? x : on ? (x = lim(x)) <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055 : (x = lim(x)) <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
	},
	clearColor() {
		this.clearDirty = false; const f = this.fb(this.drawFb), c = f.color, v = c && c.srgb === true ? this.clearFor(this.clearCol, this.enabled.has(0x8DB9), c.store === 's') : this.clearCol; this.gl.clearColor(v[0], v[1], v[2], v[3]);
	},
	op_F_Clear(i) {
		const mask = this.w[i + 1] & 0x4500, c = this.fb(this.drawFb).color; this.syncFb(); if (this.clearDirty) this.clearColor(); this.gl.clear(mask);
		if (c && c.srgb === true && mask & 0x4000) { c.fresh = false; c.clear = !this.enabled.has(0x0C11) && this.maskNow.every(x => x) ? { color: this.clearCol.slice(), on: this.enabled.has(0x8DB9) } : null; }
	},

	/** Copies between targets. The bytes stay as they are; where points are averaged (several samples, another size), light is averaged with encoding on, bytes with it off.
	 * WebGL converts between sRGB and other targets, and cannot turn or scale one with several samples: those go through a texture and a draw. */
	op_F_BlitFramebuffer(i) {
		const w = this.w, gl = this.gl, s = this.fb(this.readFb), d = this.fb(this.drawFb), [x0, y0, x1, y1, a0, b0, a1, b1] = w.subarray(i + 1, i + 9), mask = w[i + 9], linear = w[i + 10] !== 0x2600, W = Math.abs(x1 - x0), Ht = Math.abs(y1 - y0), D = d.color, sc = this.enabled.has(gl.SCISSOR_TEST);
		const plain = x1 - x0 === a1 - a0 && y1 - y0 === b1 - b0;
		if (mask & 0x4000 && D && D.srgb === true) {
			const all = !sc && Math.min(a0, a1) <= 0 && Math.min(b0, b1) <= 0 && Math.max(a0, a1) >= D.w && Math.max(b0, b1) >= D.h, want = plain && s.color?.srgb === true ? s.color.store : this.enabled.has(0x8DB9) ? 's' : 'l';
			if (D.store !== want && all && D !== s.color && this.twoWays(d)) this.change(D, want, false); D.fresh = false; D.clear = null;
		}
		this.syncFb(); if (mask & 0x500) gl.blitFramebuffer(x0, y0, x1, y1, a0, b0, a1, b1, mask & 0x500, gl.NEAREST);
		if (!(mask & 0x4000)) return;
		const es = this.encodes(s), ed = this.encodes(d);
		if (es === ed && (!s.samples || (plain && x1 > x0 && y1 > y0 && a1 > a0 && b1 > b0 && this.kindOf(s) === this.kindOf(d)))) { gl.blitFramebuffer(x0, y0, x1, y1, a0, b0, a1, b1, gl.COLOR_BUFFER_BIT, linear ? gl.LINEAR : gl.NEAREST); return; }
		const c = this.copyTex(es ? gl.SRGB8_ALPHA8 : this.kindOf(s), W, Ht), lx = Math.min(x0, x1), ly = Math.min(y0, y1); if (sc) gl.disable(gl.SCISSOR_TEST);
		gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, c.fb); gl.blitFramebuffer(lx, ly, lx + W, ly + Ht, 0, 0, W, Ht, gl.COLOR_BUFFER_BIT, gl.NEAREST); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, d.fb); if (sc) gl.enable(gl.SCISSOR_TEST);
		this.copyDraw(c, es ? (ed ? '' : 'wge_enc') : (ed ? 'wge_dec' : ''), Math.min(a0, a1), Math.min(b0, b1), Math.abs(a1 - a0), Math.abs(b1 - b0), (x1 < x0) !== (a1 < a0) ? -1 : 1, (y1 < y0) !== (b1 < b0) ? -1 : 1, linear);
	},
	/** The storage's format: what a texture for a copy of it must have. */
	kindOf(f) { const c = f.color, gl = this.gl; if (!c) return gl.RGBA8; if (c.srgb === true) return c.store === 's' ? gl.SRGB8_ALPHA8 : gl.RGBA8; return c.k2 || c.fmt?.internal || gl.RGBA8; },

	/** From the target that is read into a part of texture t (bound for editing). */
	copyInto(t, face, level, x, y, sx, sy, W, Ht) {
		const gl = this.gl, s = this.fb(this.readFb), es = this.encodes(s), et = t.srgb && t.store === 's'; if (t.srgb) { t.fresh = false; t.clear = null; } this.syncFb();
		if (es === !!et && !s.samples) { gl.copyTexSubImage2D(face, level, x, y, sx, sy, W, Ht); return; }
		const c = this.copyTex(es ? gl.SRGB8_ALPHA8 : this.kindOf(s), W, Ht), sc = this.enabled.has(gl.SCISSOR_TEST), b = this.drawFbo ||= gl.createFramebuffer(); if (sc) gl.disable(gl.SCISSOR_TEST);
		gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, c.fb); gl.blitFramebuffer(sx, sy, sx + W, sy + Ht, 0, 0, W, Ht, gl.COLOR_BUFFER_BIT, gl.NEAREST); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, b); gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, COLOR0, face, t.t, level);
		this.copyDraw(c, es ? (et ? '' : 'wge_enc') : (et ? 'wge_dec' : ''), x, y, W, Ht, 1, 1, false, false); gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, COLOR0, gl.RENDERBUFFER, null); if (sc) gl.enable(gl.SCISSOR_TEST); this.real.draw = undefined; this.fbDirty = true;
	},
	/** Target f gets colour c (a texture, a renderbuffer or null). */
	colorOf(target, c, level = 0) {
		for (const id of target === 0x8D40 ? [this.drawFb] : [target === 0x8CA8 ? this.readFb : this.drawFb]) { const f = this.fb(id); if (f.color !== c) { f.color?.users?.delete(f); if (c) (c.users ||= new Set()).add(f); } f.color = c; f.level = level; f.hasColor = !!c; f.samples = c?.rb ? c.samples | 0 : 0; }
		this.clearDirty = this.keyDirty = true;
	},
};
export function install(P) { for (const n in methods) P.prototype[n] = methods[n]; }
