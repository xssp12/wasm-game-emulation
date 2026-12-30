// Reads the call ring and draws with WebGL 2. State is kept here and given to the browser only where a draw needs it,
// so that a program's many redundant calls cost little and the things that WebGL lacks can be put into the shaders.
import { Known } from './known.js';
import { OPS } from './ops.js';
import { H, CAP, told } from './shared.js';
import { format, convert, unpackS3TC, S3TC, toHalf, fromHalf, exact16, halfTargets, packPixels } from './formats.js';
import { SRGB } from './glsl.js';
import { install as programs } from './programs.js';
import { install as targets } from './targets.js';
import { install as fixed } from './fixed.js';

const K = { TEXTURE: 0, BUFFER: 1, RENDERBUFFER: 2, FRAMEBUFFER: 3, VAO: 4, SHADER: 5, PROGRAM: 6, QUERY: 7, ARB: 8, SAMPLER: 9 };
const T2D = 0x0DE1, T3D = 0x806F, CUBE = 0x8513, T2DA = 0x8C1A, T1D = 0x0DE0, RECT = 0x84F5;
const tindex = t => t === T2D ? 1 : t === CUBE ? 3 : t === T1D ? 0 : t === T3D ? 2 : t === RECT ? 4 : t === T2DA ? 5 : t >= 0x8515 && t <= 0x851A ? 3 : 1;
const REAL = [T2D, T2D, T3D, CUBE, T2D, T2DA, T2D, T2D];             // what each of them is in WebGL
const UNITS = 32, ATTRS = 32;
const SIZEOF = { 0x1400: 1, 0x1401: 1, 0x1402: 2, 0x1403: 2, 0x140B: 2, 0x1404: 4, 0x1405: 4, 0x1406: 4, 0x140A: 8 };

class Vao { constructor() { this.a = Array.from({ length: ATTRS }, () => ({ on: false, buffer: 0, size: 4, type: 0x1406, norm: false, int: false, stride: 16, off: 0, divisor: 0 })); this.element = 0; } }

export class Player {
	/** @param {{log?: Function, wake?: (word:number)=>void, context?: object}} opts wake: called after a word was changed for the guest, for kernels whose guests do not sleep in Atomics.wait */
	constructor(buffer, offset, canvas, opts = {}) {
		this.buf = buffer; this.base = offset; this.canvas = canvas; this.opts = opts;
		this.log = opts.log || (m => console.log('wge: ' + m));
		this.w = new Int32Array(buffer, offset, 0x2100000 >> 2); this.u = new Uint32Array(this.w.buffer, offset, this.w.length); this.f = new Float32Array(this.w.buffer, offset, this.w.length); this.b = new Uint8Array(buffer, offset, this.w.length * 4);
		this.ring = this.w[H.RING] >> 2; this.mask = (this.w[H.RING_SIZE] >> 2) - 1;
		const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'high-performance', ...(opts.context || {}) });
		if (!gl) throw new Error('no WebGL 2');
		this.ext = {};
		for (const n of ['EXT_texture_norm16', 'WEBGL_compressed_texture_s3tc', 'WEBGL_compressed_texture_s3tc_srgb', 'EXT_texture_filter_anisotropic', 'EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'OES_texture_float_linear', 'EXT_float_blend', 'OES_draw_buffers_indexed', 'EXT_depth_clamp', 'WEBGL_polygon_mode', 'WEBGL_debug_renderer_info', 'EXT_disjoint_timer_query_webgl2', 'KHR_parallel_shader_compile']) this.ext[n] = this.opts.only && !this.opts.only.includes(n) ? null : gl.getExtension(n);
		if (!this.ext.EXT_color_buffer_float) halfTargets();
		exact16(!!this.ext.EXT_texture_norm16 && !this.opts?.half16);
		this.stats = { draws: 0, frames: 0, questions: 0, links: 0, bytes: 0, busy: 0 };
		this.warned = new Set(); this.pendingQueries = [];
		this.textures = []; this.buffers = []; this.rbs = []; this.fbs = []; this.vaos = []; this.shaders = []; this.programs = []; this.queries = []; this.samplers = []; this.arbs = [];
		this.edit = gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) - 1;    // unit for uploads: no program uses it
		this.real = { tex: Array.from({ length: this.edit + 1 }, () => [null, null, null, null, null, null, null, null]), unit: 0, prog: null, attrs: Array.from({ length: 16 }, () => ({ on: false, key: '', buffer: null, value: null })), element: null, array: null, draw: undefined, read: undefined };
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
		this.width = 640; this.height = 480; this.interval = 1;
		this.screen = null; this.resize(640, 480);
		this.reset();
		this.known = new Known(opts.known);
		this.asks = OPS.map(n => /^(BUFFER_GET|SHADER_INFO|PROGRAM_INFO|UNIFORM_BLOCK|UNIFORM_GET|ARB_INFO|READ_PIXELS|TEX_GET|FB_STATUS)$/.test(n));
		this.handlers = OPS.map((n, i) => this['op_' + n] ? this['op_' + n].bind(this) : () => this.once(`${n} is not there`));
		if (opts.debug) this.handlers = this.handlers.map((h, n) => (at, len) => { h(at, len); const e = gl.getError(); if (e) this.log(`WebGL error 0x${e.toString(16)} after ${OPS[n]} ${Array.from(this.w.subarray(at + 1, at + Math.min(len, 12))).join(' ')}`); });
		this.abilities();
	}
	once(m) { if (this.warned.has(m)) return; this.warned.add(m); this.log(m); }
	abilities() {
		const gl = this.gl, g = p => gl.getParameter(p), c = H.CAPS, w = this.w, e = this.ext;
		const put = (i, v) => { w[c + i] = v; };
		put(CAP.TEX_SIZE, g(gl.MAX_TEXTURE_SIZE)); put(CAP.TEX_3D, g(gl.MAX_3D_TEXTURE_SIZE)); put(CAP.CUBE, g(gl.MAX_CUBE_MAP_TEXTURE_SIZE)); put(CAP.UNITS, Math.min(16, g(gl.MAX_TEXTURE_IMAGE_UNITS))); put(CAP.VUNITS, Math.min(16, g(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS)));
		put(CAP.ALL_UNITS, Math.min(UNITS, this.edit)); put(CAP.VUNIFORMS, g(gl.MAX_VERTEX_UNIFORM_VECTORS)); put(CAP.FUNIFORMS, g(gl.MAX_FRAGMENT_UNIFORM_VECTORS)); put(CAP.VARYINGS, g(gl.MAX_VARYING_VECTORS)); put(CAP.ATTRIBS, 16);
		put(CAP.SAMPLES, g(gl.MAX_SAMPLES)); put(CAP.COLOR_ATT, g(gl.MAX_COLOR_ATTACHMENTS)); put(CAP.DRAW_BUFFERS, g(gl.MAX_DRAW_BUFFERS)); put(CAP.ANISO, e.EXT_texture_filter_anisotropic ? g(0x84FF) : 1); put(CAP.RB_SIZE, g(gl.MAX_RENDERBUFFER_SIZE));
		put(CAP.UBO_SIZE, g(gl.MAX_UNIFORM_BLOCK_SIZE)); put(CAP.UBO_BINDINGS, g(gl.MAX_UNIFORM_BUFFER_BINDINGS)); put(CAP.LAYERS, g(gl.MAX_ARRAY_TEXTURE_LAYERS));
		put(CAP.FLAGS, 1 | 2 /* S3TC: unpacked here if the browser cannot */ | (e.EXT_color_buffer_float || e.EXT_color_buffer_half_float ? 4 : 0) | (e.OES_texture_float_linear || !e.EXT_color_buffer_float ? 8 : 0));
		const r = e.WEBGL_debug_renderer_info; this.renderer = r ? g(r.UNMASKED_RENDERER_WEBGL) : '?';
	}

	// ------------------------------------------------------------ The loop
	/** Tells the guest that a word has changed. */
	tell(word) { Atomics.notify(this.w, word); this.opts.wake?.(word); }
	set(word, v) { Atomics.store(this.w, word, v); this.tell(word); }
	/** Runs until the ring is empty or a picture ends. Returns the picture's number or 0. */
	exec(until) {
		const w = this.w, u = this.u, h = this.handlers, ring = this.ring, mask = this.mask;
		let pos = (this.pos ?? (this.pos = Atomics.load(w, H.TAIL))) >>> 0, head = Atomics.load(w, H.HEAD) >>> 0, told = pos;
		this.swapped = 0;
		while (pos !== head) {
			const at = ring + (pos >>> 2 & mask), op = u[at] & 0xffff, len = u[at] >>> 16 || u[at + 1];
			if (!len || (head - pos >>> 0) < len * 4) { this.log(`the ring is out of step at ${pos} (operation ${op}, ${len} words, head ${head}): going on at the head`); pos = head; break; }
			// A record that fails must not stop the picture: the guest would wait for ever.
			try { h[op](at, len); } catch (e) { this.once(`${OPS[op] || op}: ${told(e)}`); if (!h[op] || !len) throw e; }
			// The same for a question that nothing has answered: 0 bytes mean "nothing to say".
			if (this.asks[op] && w[H.ANSWERED] !== w[at + 1]) { this.once(`${OPS[op]} got an empty answer`); w.fill(0, this.ansW, this.ansW + 64); this.answer(w[at + 1], 0); }
			pos = pos + len * 4 >>> 0;
			if ((pos - told >>> 0) >= 0x100000) { told = pos; this.set(H.TAIL, pos | 0); }
			if (this.swapped || (until && performance.now() > until)) break;
			if (pos === head) head = Atomics.load(w, H.HEAD) >>> 0;
		}
		this.stats.bytes += pos - this.pos >>> 0;
		this.pos = pos;
		this.set(H.TAIL, pos | 0);
		return this.swapped;
	}
	start() {
		Atomics.store(this.w, H.TAIL, Atomics.load(this.w, H.TAIL));
		const mc = new MessageChannel(); let next = null;
		mc.port1.onmessage = () => { const n = next; next = null; n?.(); };
		const turn = f => { next = f; mc.port2.postMessage(0); };
		const raf = globalThis.requestAnimationFrame ? f => requestAnimationFrame(f) : f => setTimeout(f, 16);
		const step = () => {
			const t = performance.now(), frame = this.exec();
			this.stats.busy += performance.now() - t;
			if (this.pendingQueries.length) this.pollQueries();
			if (frame) {
				this.present(); this.stats.frames++; this.opts.onframe?.(frame);
				// The picture goes to the screen when this task ends; the guest hears of it at the next one.
				const shown = () => { this.set(H.SHOWN, frame); step(); };
				if (this.interval > 0) raf(shown); else turn(shown);
				return;
			}
			sleep();
		};
		const w = this.w;
		const sleep = () => {
			if (this.pendingQueries.length) { turn(step); return; }
			Atomics.store(w, H.PLAYER_SLEEPS, 1);
			const head = this.pos | 0, r = Atomics.waitAsync?.(w, H.HEAD, head, 100);
			if (Atomics.load(w, H.HEAD) !== head || !r) { Atomics.store(w, H.PLAYER_SLEEPS, 0); if (r) turn(step); else setTimeout(step, 1); return; }
			if (!r.async) { turn(step); return; }
			r.value.then(() => { Atomics.store(w, H.PLAYER_SLEEPS, 0); step(); });
		};
		this.set(H.READY, 1);
		turn(step);
	}
	answer(q, bytes) { this.stats.questions++; this.w[H.ANSWER_LEN] = bytes; this.set(H.ANSWERED, q); }
	get ansW() { return this.w[H.ANSWER] >> 2; }
	text(at, n) { return new TextDecoder().decode(this.b.slice(at * 4, at * 4 + n)); }

	op_PAD() {}
	// Assembly shaders are taken and not translated: only programs that never draw with them are right.
	/** Loading one is harmless: games try out what the driver takes. The draw says so when one would really be needed. */
	op_ARB_STRING() {}
	op_ARB_BIND() {}
	op_ARB_INFO(i) { this.w[this.ansW] = -1; this.w[this.ansW + 1] = 0; this.answer(this.w[i + 1], 8); }
	op_FLUSH() {}
	op_CONTEXT() {}
	op_RESET(i) { if (this.w[i + 1]) this.dropObjects(); this.reset(); }
	op_SWAP(i) { this.swapped = this.w[i + 1]; }
	op_SWAP_INTERVAL(i) { this.interval = this.w[i + 1]; }
	op_RESIZE(i) { this.resize(this.w[i + 1], this.w[i + 2]); }
	/** The whole state as OpenGL has it at the start; objects stay. */
	reset() {
		const gl = this.gl;
		this.enabled = new Set([0x0BD0, 0x809D]);
		for (const c of [gl.BLEND, gl.CULL_FACE, gl.DEPTH_TEST, gl.STENCIL_TEST, gl.SCISSOR_TEST, gl.POLYGON_OFFSET_FILL, gl.SAMPLE_ALPHA_TO_COVERAGE, gl.SAMPLE_COVERAGE, gl.RASTERIZER_DISCARD]) gl.disable(c);
		gl.enable(gl.DITHER);
		gl.blendFunc(gl.ONE, gl.ZERO); gl.blendEquation(gl.FUNC_ADD); gl.colorMask(true, true, true, true); gl.depthMask(true); gl.depthFunc(gl.LESS); gl.depthRange(0, 1); gl.cullFace(gl.BACK); gl.frontFace(gl.CCW);
		gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.clearStencil(0); gl.stencilFunc(gl.ALWAYS, 0, ~0); gl.stencilMask(~0); gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP); gl.polygonOffset(0, 0);
		gl.viewport(0, 0, this.width, this.height); gl.scissor(0, 0, this.width, this.height);
		this.units = Array.from({ length: UNITS }, () => [0, 0, 0, 0, 0, 0, 0, 0]); this.active = 0; this.unitSampler = new Array(UNITS).fill(0);
		this.vao = this.vao0 = new Vao(); this.values = Array.from({ length: ATTRS }, () => new Float32Array([0, 0, 0, 1])); this.values[18].fill(1); this.values[17][2] = 1; this.valuesVer = 1;
		this.prog = null; this.progId = 0; this.drawFb = this.readFb = 0; this.clearCol = [0, 0, 0, 0]; this.maskNow = [true, true, true, true]; this.viewNow = [0, 0, this.width, this.height]; this.clearDirty = true; this.bindDirty = true; this.alphaFunc = 0x207; this.alphaRef = 0; this.pointSize = 1; this.planes = new Float32Array(32); this.planeVer = 1; this.attrDirty = true; this.keyDirty = true;
		this.bindFb(0x8D40, 0);
		this.stateReset?.();
	}
	/** A new program has the ring: textures, buffers and programs of the last one go. */
	dropObjects() {
		const gl = this.gl, r = this.real;
		for (const t of this.textures) if (t) { gl.deleteTexture(t.t); if (t.twin) gl.deleteTexture(t.twin); } for (const b of this.buffers) if (b) this.each(b, x => gl.deleteBuffer(x)); for (const x of this.rbs) if (x) { gl.deleteRenderbuffer(x.rb); if (x.twin) gl.deleteRenderbuffer(x.twin); } for (const f of this.fbs) if (f) gl.deleteFramebuffer(f.fb);
		for (const p of this.programs) if (p) p.free(gl); for (const s of this.samplers) if (s) gl.deleteSampler(s.s); for (const q of this.queries) if (q) for (const x of q.free) gl.deleteQuery(x);
		this.textures = []; this.buffers = []; this.rbs = []; this.fbs = []; this.vaos = []; this.shaders = []; this.programs = []; this.queries = []; this.samplers = []; this.arbs = []; this.pendingQueries = []; this.warned.clear(); this.waiting = 0; this.waiters?.clear();
		this.cur = null; r.prog = null; r.element = null; r.array = null; r.draw = r.read = undefined; for (const u of r.tex) u.fill(null); for (const a of r.attrs) { a.buffer = null; a.key = ''; a.val = null; }
		for (let k = 0; k < 16; k++) gl.bindSampler(k, null);
	}
	resize(w, h) {
		const gl = this.gl;
		if (this.screen && this.width === w && this.height === h) return;
		this.width = w; this.height = h;
		if (!this.screen) this.screen = { fb: gl.createFramebuffer(), color: gl.createTexture(), depth: gl.createRenderbuffer(), attach: {}, isScreen: true };
		const s = this.screen;
		this.editBind(1, s.color);
		gl.texImage2D(T2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); gl.texParameteri(T2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.bindRenderbuffer(gl.RENDERBUFFER, s.depth); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, w, h);
		gl.bindFramebuffer(gl.FRAMEBUFFER, s.fb); this.real.draw = this.real.read = s.fb;
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, T2D, s.color, 0); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, s.depth);
		gl.viewport(0, 0, w, h);
		this.fbDirty = true;
	}
	present() {
		const gl = this.gl, c = this.canvas;
		if (this.opts.fit !== false && (c.width !== this.width || c.height !== this.height)) { c.width = this.width; c.height = this.height; }
		gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.screen.fb); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
		const sc = this.enabled.has(gl.SCISSOR_TEST); if (sc) gl.disable(gl.SCISSOR_TEST);
		gl.blitFramebuffer(0, 0, this.width, this.height, 0, 0, c.width, c.height, gl.COLOR_BUFFER_BIT, c.width === this.width && c.height === this.height ? gl.NEAREST : gl.LINEAR);
		if (sc) gl.enable(gl.SCISSOR_TEST);
		this.real.draw = this.real.read = undefined; this.fbDirty = true;
	}

	// ------------------------------------------------------------ Plain state
	op_ENABLE(i) { this.enable(this.w[i + 1], this.w[i + 2] !== 0); }
	enable(c, on) {
		const gl = this.gl;
		if (on) this.enabled.add(c); else this.enabled.delete(c);
		switch (c) {
			case 0x0BE2: this.keyDirty = true; // falls through
			case 0x0B44: case 0x0B71: case 0x0B90: case 0x0C11: case 0x0BD0: case 0x8037: case 0x809E: case 0x80A0: case 0x8C89: if (on) gl.enable(c); else gl.disable(c); return;
			case 0x0BC0: case 0x8DB9: this.clearDirty = true; // falls through
			case 0x3000: case 0x3001: case 0x3002: case 0x3003: case 0x3004: case 0x3005: this.keyDirty = true; return;
			case 0x864F: { const e = this.ext.EXT_depth_clamp; if (e) { if (on) gl.enable(0x864F); else gl.disable(0x864F); } else if (on) this.once('no depth clamp in this browser'); return; }
			case 0x809D: case 0x884F: case 0x8642: case 0x8861: case 0x8620: case 0x8804: this.keyDirty = true; return;
		}
		this.fixedChanged?.(c, on);
	}
	op_ENABLE_I(i) {
		const c = this.w[i + 1], n = this.w[i + 2], on = this.w[i + 3] !== 0, e = this.ext.OES_draw_buffers_indexed;
		if (e) { if (on) e.enableiOES(c, n); else e.disableiOES(c, n); } else if (n === 0) this.enable(c, on);
	}
	op_F_AlphaFunc(i) { this.alphaFunc = this.w[i + 1]; this.alphaRef = this.f[i + 2]; this.keyDirty = true; }
	op_F_BlendColor(i) { const f = this.f; this.gl.blendColor(f[i + 1], f[i + 2], f[i + 3], f[i + 4]); }
	op_F_BlendEquation(i) { this.gl.blendEquation(this.w[i + 1]); }
	op_F_BlendEquationSeparate(i) { this.gl.blendEquationSeparate(this.w[i + 1], this.w[i + 2]); }
	op_F_BlendFunc(i) { this.blendCopies = this.w[i + 1] === 1 && this.w[i + 2] === 0; this.keyDirty = true; this.gl.blendFunc(this.w[i + 1], this.w[i + 2]); }
	op_F_BlendFuncSeparate(i) { const w = this.w; this.blendCopies = w[i + 1] === 1 && w[i + 2] === 0; this.keyDirty = true; this.gl.blendFuncSeparate(w[i + 1], w[i + 2], w[i + 3], w[i + 4]); }
	op_F_ClearColor(i) { this.clearCol = Array.from(this.f.subarray(i + 1, i + 5)); this.clearDirty = true; }
	op_F_ClearDepth(i) { this.gl.clearDepth(this.f[i + 1]); }
	op_F_ClearDepthf(i) { this.gl.clearDepth(this.f[i + 1]); }
	op_F_ClearStencil(i) { this.gl.clearStencil(this.w[i + 1]); }
	op_F_ColorMask(i) { const w = this.w, m = this.maskNow = [w[i + 1] !== 0, w[i + 2] !== 0, w[i + 3] !== 0, w[i + 4] !== 0]; this.gl.colorMask(m[0], m[1], m[2], m[3]); }
	op_F_ColorMaski(i) { const w = this.w, e = this.ext.OES_draw_buffers_indexed; if (e) e.colorMaskiOES(w[i + 1], w[i + 2] !== 0, w[i + 3] !== 0, w[i + 4] !== 0, w[i + 5] !== 0); else if (w[i + 1] === 0) this.op_F_ColorMask(i + 1); }
	op_F_CullFace(i) { this.gl.cullFace(this.w[i + 1]); }
	op_F_DepthFunc(i) { this.gl.depthFunc(this.w[i + 1]); }
	op_F_DepthMask(i) { this.gl.depthMask(this.w[i + 1] !== 0); }
	op_F_DepthRange(i) { this.gl.depthRange(Math.min(1, Math.max(0, this.f[i + 1])), Math.min(1, Math.max(0, this.f[i + 2]))); }
	op_F_DepthRangef(i) { this.op_F_DepthRange(i); }
	op_F_FrontFace(i) { this.gl.frontFace(this.w[i + 1]); }
	op_F_Hint() {}
	op_F_LineWidth(i) { this.gl.lineWidth(Math.max(1, this.f[i + 1])); }
	op_F_LogicOp() { this.once('logic operations are not there'); }
	op_F_PointSize(i) { this.pointSize = this.f[i + 1]; }
	op_F_PolygonMode(i) { const e = this.ext.WEBGL_polygon_mode; if (e) e.polygonModeWEBGL(0x408, this.w[i + 2] === 0x1B01 ? 0x1B01 : 0x1B02); else if (this.w[i + 2] !== 0x1B02) this.once('glPolygonMode: filled only'); }
	op_F_PolygonOffset(i) { this.gl.polygonOffset(this.f[i + 1], this.f[i + 2]); }
	op_F_SampleCoverage(i) { this.gl.sampleCoverage(this.f[i + 1], this.w[i + 2] !== 0); }
	op_F_Scissor(i) { const w = this.w; this.gl.scissor(w[i + 1], w[i + 2], w[i + 3], w[i + 4]); }
	op_F_ShadeModel() {}
	op_F_StencilFunc(i) { const w = this.w; this.gl.stencilFunc(w[i + 1], w[i + 2], w[i + 3]); }
	op_F_StencilFuncSeparate(i) { const w = this.w; this.gl.stencilFuncSeparate(w[i + 1], w[i + 2], w[i + 3], w[i + 4]); }
	op_F_StencilMask(i) { this.gl.stencilMask(this.w[i + 1]); }
	op_F_StencilMaskSeparate(i) { this.gl.stencilMaskSeparate(this.w[i + 1], this.w[i + 2]); }
	op_F_StencilOp(i) { const w = this.w; this.gl.stencilOp(w[i + 1], w[i + 2], w[i + 3]); }
	op_F_StencilOpSeparate(i) { const w = this.w; this.gl.stencilOpSeparate(w[i + 1], w[i + 2], w[i + 3], w[i + 4]); }
	op_F_Viewport(i) { const w = this.w; this.viewNow = [w[i + 1], w[i + 2], w[i + 3], w[i + 4]]; this.gl.viewport(w[i + 1], w[i + 2], w[i + 3], w[i + 4]); }
	op_F_ProvokingVertex() {}
	op_F_PrimitiveRestartIndex(i) { const v = this.u[i + 1]; if (v !== 0xffff && v !== 0xffffffff) this.once(`primitive restart at ${v}: only at the highest index`); }
	op_F_ClampColor() {}
	op_F_BeginConditionalRender() {}
	op_F_EndConditionalRender() {}
	op_F_ActiveStencilFaceEXT() { this.once('ActiveStencilFaceEXT is not there'); }

	// ------------------------------------------------------------ Names that go away
	op_DELETE(i) {
		const id = this.w[i + 2], gl = this.gl;
		switch (this.w[i + 1]) {
			case K.TEXTURE: { const t = this.textures[id]; if (!t) return; if (t.wait) { this.waiting -= t.waiting || 0; this.waiters?.delete(t); } this.bindDirty = true; for (const u of this.units) for (let k = 0; k < 8; k++) if (u[k] === id) u[k] = 0; for (const r of this.real.tex) for (let k = 0; k < 8; k++) if (r[k] === t.t) r[k] = null; gl.deleteTexture(t.t); if (t.twin) { for (const r of this.real.tex) for (let k = 0; k < 8; k++) if (r[k] === t.twin) r[k] = null; gl.deleteTexture(t.twin); } this.textures[id] = undefined; return; }
			case K.BUFFER: { const b = this.buffers[id]; if (!b) return; if (b.e && this.real.element === b.e) this.real.element = null; for (const a of this.real.attrs) if (b.v && a.buffer === b.v) { a.buffer = null; a.key = ''; } this.each(b, x => gl.deleteBuffer(x)); this.buffers[id] = undefined; for (const a of this.vao.a) if (a.buffer === id) a.buffer = 0; this.attrDirty = true; return; }
			case K.RENDERBUFFER: { const r = this.rbs[id]; if (r) { gl.deleteRenderbuffer(r.rb); if (r.twin) gl.deleteRenderbuffer(r.twin); } this.rbs[id] = undefined; return; }
			case K.FRAMEBUFFER: { const f = this.fbs[id]; if (!f) return; if (this.drawFb === id) this.bindFb(0x8CA9, 0); if (this.readFb === id) this.bindFb(0x8CA8, 0); gl.deleteFramebuffer(f.fb); f.color?.users?.delete(f); this.fbs[id] = undefined; this.real.draw = this.real.read = undefined; this.fbDirty = true; return; }
			case K.VAO: this.vaos[id] = undefined; return;
			case K.SHADER: this.shaders[id] = undefined; return;
			case K.PROGRAM: { const p = this.programs[id]; if (!p) return; if (this.progId !== id) p.free(gl); this.programs[id] = undefined; return; }
			case K.QUERY: { const q = this.queries[id]; if (q) { for (const x of q.free) gl.deleteQuery(x); this.queries[id] = undefined; } return; }
			case K.SAMPLER: { const s = this.samplers[id]; if (s) { gl.deleteSampler(s.s); this.samplers[id] = undefined; } return; }
			case K.ARB: this.arbs[id] = undefined;
		}
	}

	// ------------------------------------------------------------ Buffers
	buffer(id) { return this.buffers[id] || (this.buffers[id] = { v: null, e: null, size: 0, usage: 0x88E4 }); }
	/** WebGL keeps index buffers (e) apart from all others (v), and Chromium takes the very first bind as the decision. So the first target decides; a buffer that is used as both gets two copies. */
	make(index) { const gl = this.gl, x = gl.createBuffer(); if (index) { gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, x); this.real.element = x; } else gl.bindBuffer(gl.COPY_WRITE_BUFFER, x); return x; }
	asIndex(b) { return b.e || (b.e = this.twin(b, b.v, true)); }
	asData(b) { return b.v || (b.v = this.twin(b, b.e, false)); }
	twin(b, from, index) {
		const gl = this.gl, n = this.make(index); if (!from) return n;
		const data = new Uint8Array(b.size); this.once('a buffer is used for vertices and indices: two copies');
		gl.bindBuffer(gl.COPY_READ_BUFFER, from); gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, data); gl.bindBuffer(gl.COPY_WRITE_BUFFER, n); gl.bufferData(gl.COPY_WRITE_BUFFER, data, b.usage); return n;
	}
	each(b, f) { if (b.v) f(b.v); if (b.e) f(b.e); }
	op_BUFFER_DATA(i) { const b = this.buffer(this.w[i + 2]), gl = this.gl; b.size = this.w[i + 3]; b.usage = this.w[i + 4]; if (!b.v && !b.e) { if (this.w[i + 1] === 0x8893) b.e = this.make(true); else b.v = this.make(false); } this.each(b, x => { gl.bindBuffer(gl.COPY_WRITE_BUFFER, x); gl.bufferData(gl.COPY_WRITE_BUFFER, b.size, b.usage); }); }
	op_BUFFER_SUB(i) { const b = this.buffer(this.w[i + 2]), gl = this.gl, off = this.w[i + 3], n = this.w[i + 4]; this.each(b, x => { gl.bindBuffer(gl.COPY_WRITE_BUFFER, x); gl.bufferSubData(gl.COPY_WRITE_BUFFER, off, this.b, (i + 5) * 4, n); }); }
	op_BUFFER_COPY(i) { const w = this.w, gl = this.gl, a = this.buffer(w[i + 1]), b = this.buffer(w[i + 2]); gl.bindBuffer(gl.COPY_READ_BUFFER, b.v ? this.asData(a) : this.asIndex(a)); this.each(b, x => { gl.bindBuffer(gl.COPY_WRITE_BUFFER, x); gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, w[i + 3], w[i + 4], w[i + 5]); }); }
	op_BUFFER_GET(i) { const w = this.w, gl = this.gl, b = this.buffer(w[i + 2]), n = w[i + 4], tmp = new Uint8Array(n); gl.bindBuffer(gl.COPY_READ_BUFFER, b.v || b.e); gl.getBufferSubData(gl.COPY_READ_BUFFER, w[i + 3], tmp); this.b.set(tmp, w[H.ANSWER]); this.answer(w[i + 1], n); }
	op_BIND_BUFFER(i) { this.vao.element = this.w[i + 2]; }
	op_BIND_BUFFER_RANGE(i) {
		const w = this.w, gl = this.gl; if (w[i + 1] !== 0x8A11) return;
		if (!w[i + 3]) { gl.bindBufferBase(0x8A11, w[i + 2], null); return; }
		const b = this.asData(this.buffer(w[i + 3])); if (w[i + 5]) gl.bindBufferRange(0x8A11, w[i + 2], b, w[i + 4], w[i + 5]); else gl.bindBufferBase(0x8A11, w[i + 2], b);
	}
	op_BIND_VAO(i) { const id = this.w[i + 1]; this.vao = id ? this.vaos[id] || (this.vaos[id] = new Vao()) : this.vao0; this.attrDirty = true; }
	op_ATTRIB_POINTER(i) { const w = this.w, a = this.vao.a[w[i + 1]]; a.buffer = w[i + 2]; a.size = w[i + 3]; a.type = w[i + 4]; a.norm = (w[i + 5] & 1) !== 0; a.int = (w[i + 5] & 2) !== 0; a.stride = w[i + 6]; a.off = this.u[i + 7]; this.attrDirty = true; }
	op_ATTRIB_ENABLE(i) { this.vao.a[this.w[i + 1]].on = this.w[i + 2] !== 0; this.attrDirty = true; }
	op_F_VertexAttribDivisor(i) { this.vao.a[this.w[i + 1]].divisor = this.w[i + 2]; this.attrDirty = true; }
	op_ATTRIB_VALUE(i) { this.values[this.w[i + 1]].set(this.f.subarray(i + 2, i + 6)); this.valuesVer++; this.attrDirty = true; }

	// ------------------------------------------------------------ Textures
	texture(id, target) { return this.textures[id] || (this.textures[id] = this.newTexture(id, target)); }
	newTexture(id, target) { return { id, t: this.gl.createTexture(), k: tindex(target), params: new Map(), srgb: null, store: null, wait: null, decode: true, target: false, fmt: null, w: 0, h: 0, mips: false, levels: 1 }; }
	editBind(k, tex) {
		const gl = this.gl, r = this.real, u = this.edit; if (r.unit !== u) { gl.activeTexture(gl.TEXTURE0 + u); r.unit = u; }
		const real = REAL[k], s = real === T2D ? 1 : k; if (r.tex[u][s] !== tex) { gl.bindTexture(real, tex); r.tex[u][s] = tex; }
		return real;
	}
	/** The texture bound to a target, ready for an upload; null for name 0. */
	bound(target) {
		const k = tindex(target), id = this.units[this.active][k];
		if (!id) { this.once('upload into texture 0'); return null; }
		const t = this.texture(id, target); this.editBind(t.k, t.t); return t;
	}
	face(target, t) { return target >= 0x8515 && target <= 0x851A ? target : REAL[t.k]; }
	op_ACTIVE_TEXTURE(i) { this.active = this.w[i + 1]; }
	op_BIND_TEXTURE(i) { const t = this.w[i + 1], id = this.w[i + 2]; this.bindDirty = true; this.units[this.active][tindex(t)] = id; if (id && !this.textures[id]) this.texture(id, t); }
	/** Uploads. Desktop OpenGL can read an sRGB texture with or without decoding, WebGL cannot: its storage decides. So a texture with an sRGB format waits,
	 *  its uploads kept, until a draw shows how it is read; then it gets the storage that needs no conversion in the shader. */
	uploader(name, target, i, len) {
		const t = this.bound(target); if (!t) return;
		const src = { w: this.w, buf: this.buf, base: this.base };
		if (name === 'image' && t.srgb !== null && this.w[i + 2] === 0 && !t.target) { if (t.wait) { this.waiting -= t.waiting || 0; t.waiting = 0; } t.srgb = null; t.store = null; t.wait = []; }      // new contents: decide anew
		if (t.srgb === null) { const f = name === 'image' ? this.w[i + 3] : name === 'cimage' ? this.w[i + 4] : 0; if (!f) return; t.srgb = S3TC[f] ? !!S3TC[f][2] : !!format(f)?.kind.startsWith('s'); t.store = t.srgb ? null : 'l'; t.wait = []; }
		if (t.store === null) { this.keep(t, [name, this.w.slice(i, i + len)]); return; }
		this[name](t, src, i);
	}
	keep(t, u) {
		t.wait.push(u); const n = u[1] ? u[1].length * 4 : 0; t.waiting = (t.waiting || 0) + n; this.waiting = (this.waiting || 0) + n; (this.waiters ||= new Set()).add(t);
		// What waits here is counted to the page, and a phone ends a page that has too much: beyond 48 MB the oldest ones are taken for colours.
		if (this.waiting > 48 << 20) for (const x of this.waiters) { if (this.waiting < 40 << 20) break; this.realize(x, 's', 'room'); }
	}
	realize(t, store, why = 'use') {
		if (t.store !== null || t.srgb === null) return; t.store = store; t.why = why; const l = t.wait; t.wait = null; this.waiting -= t.waiting || 0; t.waiting = 0; this.waiters?.delete(t);
		this.editBind(t.k, t.t); for (const [name, w] of l) if (name === 'mips') this.gl.generateMipmap(REAL[t.k]); else this[name](t, { w, buf: w.buffer, base: w.byteOffset }, 0);
	}
	image(t, s, i) {
		const w = s.w, gl = this.gl, target = w[i + 1], level = w[i + 2], W = w[i + 4], Ht = w[i + 5], D = w[i + 6], raw = t.store === 'l';
		let f = format(w[i + 3], raw);
		if (S3TC[w[i + 3]]) f = format(S3TC[w[i + 3]][2] ? 0x8C43 : 0x8058, raw);     // the program lets the driver compress: not needed here
		if (!f) { this.once(`texture format 0x${w[i + 3].toString(16)}: RGBA8 instead`); f = format(0x8058); }
		if (t.twin && level === 0) { for (const r of this.real.tex) if (r[1] === t.twin) r[1] = null; gl.deleteTexture(t.twin); t.twin = null; }
		if (level === 0) { t.fresh = !w[i + 9]; t.clear = null; } else t.top = Math.max(t.top | 0, level);
		t.fmt = f; t.s3tc = null; t.asked = w[i + 3]; if (level === 0) { t.w = W; t.h = Ht; t.d = D; }
		const face = this.face(target, t); if (t.k === 3) (t.sides ||= [])[level] |= 1 << target - 0x8515;
		if (t.k === 2 || t.k === 5) gl.texImage3D(face, level, f.internal, W, Ht, D, 0, f.format, f.type, null); else gl.texImage2D(face, level, f.internal, W, Ht, 0, f.format, f.type, null);
		if (f.type === gl.FLOAT && this.ext.EXT_color_buffer_float && !this.ext.OES_texture_float_linear) this.once('float textures cannot be filtered in this browser');
	}
	sub(t, s, i) {
		const w = s.w, gl = this.gl, target = w[i + 2], level = w[i + 3]; if (!t.fmt) return; t.fresh = false; t.clear = null;
		const W = w[i + 7], Ht = w[i + 8], n = W * Ht, face = this.face(target, t), f = t.fmt;
		if (t.s3tc) { this.once('plain pixels into a compressed texture'); return; }
		const px = convert(f, w[i + 10], w[i + 11], s.buf, s.base + (i + 12) * 4, n);
		if (!px) { this.once(`pixels: format 0x${w[i + 10].toString(16)}, type 0x${w[i + 11].toString(16)} not there`); return; }
		if (t.k === 2 || t.k === 5) gl.texSubImage3D(face, level, w[i + 4], w[i + 5], w[i + 6], W, Ht, 1, f.format, f.type, px); else gl.texSubImage2D(face, level, w[i + 4], w[i + 5], W, Ht, f.format, f.type, px);
		if (t.mips && level === 0) { gl.generateMipmap(REAL[t.k]); }
	}
	cimage(t, s, i) {
		const w = s.w, gl = this.gl, target = w[i + 2], level = w[i + 3], W = w[i + 8], Ht = w[i + 9]; let fmt = w[i + 4];
		const q = S3TC[fmt]; if (!q) { this.once(`compressed format 0x${fmt.toString(16)} is not there`); return; }
		const face = this.face(target, t), size = w[i + 11], has = w[i + 12], coded = q[2] && t.store !== 'l'; if (q[2] && !coded) fmt = q[3];
		const e = coded ? this.ext.WEBGL_compressed_texture_s3tc_srgb : this.ext.WEBGL_compressed_texture_s3tc, src = has ? new Uint8Array(s.buf, s.base + (i + 13) * 4, size) : new Uint8Array(size);
		if (level === 0) { t.w = W; t.h = Ht; t.unpack = !e || (W & 3) !== 0 || (Ht & 3) !== 0; }
		t.fmt = format(coded ? 0x8C43 : 0x8058); t.s3tc = fmt; t.asked = w[i + 4]; t.top = Math.max(t.top | 0, level);
		this.stats.packed = (this.stats.packed || 0) + size; if (t.unpack) this.stats.unpacked = (this.stats.unpacked || 0) + W * Ht * 4;
		if (t.unpack) gl.texImage2D(face, level, t.fmt.internal, W, Ht, 0, gl.RGBA, gl.UNSIGNED_BYTE, unpackS3TC(q[1], src, W, Ht));
		else gl.compressedTexImage2D(face, level, fmt, W, Ht, 0, src);
	}
	csub(t, s, i) {
		const w = s.w, gl = this.gl, target = w[i + 2], level = w[i + 3], W = w[i + 8], Ht = w[i + 9], q = S3TC[w[i + 4]]; if (!q || !w[i + 12]) return;
		const src = new Uint8Array(s.buf, s.base + (i + 13) * 4, w[i + 11]), face = this.face(target, t), fmt = q[2] && t.store === 'l' ? q[3] : w[i + 4];
		if (t.unpack) gl.texSubImage2D(face, level, w[i + 5], w[i + 6], W, Ht, gl.RGBA, gl.UNSIGNED_BYTE, unpackS3TC(q[1], src, W, Ht)); else gl.compressedTexSubImage2D(face, level, w[i + 5], w[i + 6], W, Ht, fmt, src);
	}
	op_TEX_IMAGE(i, len) { this.uploader('image', this.w[i + 1], i, len); }
	op_TEX_SUB(i, len) { this.uploader('sub', this.w[i + 2], i, len); }
	op_TEX_CIMAGE(i, len) { this.uploader('cimage', this.w[i + 2], i, len); }
	op_TEX_CSUB(i, len) { this.uploader('csub', this.w[i + 2], i, len); }
	param(target, p, v) {
		const t = this.bound(target); if (!t) return;
		if (t.params.get(p) === v) return;
		t.params.set(p, v);
		if (this.applyParam(t, p, v) && t.twin) { this.editBind(t.k, t.twin); this.applyParam(t, p, v); this.editBind(t.k, t.t); }
	}
	/** To the texture that is bound for editing. */
	applyParam(t, p, v) {
		const gl = this.gl;
		switch (p) {
			case 0x2801: case 0x2800: case 0x2802: case 0x2803: case 0x8072: { if (v === 0x2900 || v === 0x812D) { if (v === 0x812D) this.once('CLAMP_TO_BORDER: clamped to the edge'); v = 0x812F; } if (t.k === 4 && p === 0x2801 && v >= 0x2700) v = 0x2601; gl.texParameteri(REAL[t.k], p, v); return true; }
			case 0x813C: case 0x813D: case 0x884C: case 0x884D: gl.texParameteri(REAL[t.k], p, v); return true;
			case 0x813A: case 0x813B: gl.texParameterf(REAL[t.k], p, v); return true;
			case 0x84FE: if (this.ext.EXT_texture_filter_anisotropic) gl.texParameterf(REAL[t.k], p, Math.max(1, v)); return true;
			case 0x8191: t.mips = v !== 0; return true;
			case 0x8501: if (v) this.once('texture level bias is not there'); return true;
			case 0x8A48: t.decode = v !== 0x8A4A; this.bindDirty = true; return true;
			case 0x884B: case 0x8066: return true;
		}
		this.once(`texture parameter 0x${p.toString(16)}`);
	}
	op_F_TexParameteri(i) { this.param(this.w[i + 1], this.w[i + 2], this.w[i + 3]); }
	op_F_TexParameterf(i) { this.param(this.w[i + 1], this.w[i + 2], this.f[i + 3]); }
	op_TEX_PARAM_V() {}
	op_F_TexEnvi(i) { this.texEnv?.(this.w[i + 1], this.w[i + 2], this.w[i + 3]); }
	op_F_TexEnvf(i) { this.texEnv?.(this.w[i + 1], this.w[i + 2], this.f[i + 3]); }
	op_F_GenerateMipmap(i) { const t = this.bound(this.w[i + 1]); if (!t) return; if (t.store === null) { if (t.srgb) this.keep(t, ['mips']); } else this.gl.generateMipmap(REAL[t.k]); }
	op_F_CopyTexImage2D(i) {
		const w = this.w, gl = this.gl, t = this.bound(w[i + 1]); if (!t) return; const f = format(w[i + 3]) || format(0x8058), level = w[i + 2], W = w[i + 6], Ht = w[i + 7], face = this.face(w[i + 1], t); if (f.depth) { this.copyDepth(t, w, i, f); return; }
		if (t.wait) this.realize(t, 's'); t.srgb = f.kind[0] === 's'; t.store = !t.srgb ? 'l' : this.encodes(this.fb(this.readFb)) ? 's' : 'l'; t.asked = w[i + 3]; t.s3tc = null; const g = t.fmt = f.comps === 4 ? format(w[i + 3], t.store === 'l') : format(0x8058); if (level === 0) { t.w = W; t.h = Ht; }
		if (t.twin) { gl.deleteTexture(t.twin); t.twin = null; } gl.texImage2D(face, level, g.internal, W, Ht, 0, g.format, g.type, null); this.copyInto(t, face, level, 0, 0, w[i + 4], w[i + 5], W, Ht);
	}
	op_F_CopyTexSubImage2D(i) { const w = this.w, t = this.bound(w[i + 1]); if (!t) return; this.realize(t, 's'); this.copyInto(t, this.face(w[i + 1], t), w[i + 2], w[i + 3], w[i + 4], w[i + 5], w[i + 6], w[i + 7], w[i + 8]); }
	op_F_CopyTexSubImage3D(i) { const w = this.w, t = this.bound(w[i + 1]); if (!t) return; this.syncRead(); this.gl.copyTexSubImage3D(REAL[t.k], w[i + 2], w[i + 3], w[i + 4], w[i + 5], w[i + 6], w[i + 7], w[i + 8], w[i + 9]); }
	copyDepth() { this.once('copying depth into a texture is not there'); }
	sampler(id) { return this.samplers[id] || (this.samplers[id] = { s: this.gl.createSampler(), decode: true }); }
	op_F_BindSampler(i) { const id = this.w[i + 2], u = this.w[i + 1]; if (this.unitSampler[u] === id) return; this.unitSampler[u] = id; this.gl.bindSampler(u, id ? this.sampler(id).s : null); this.bindDirty = true; }
	op_F_SamplerParameteri(i) { let v = this.w[i + 3]; const p = this.w[i + 2]; if (v === 0x2900 || v === 0x812D) v = 0x812F; const s = this.sampler(this.w[i + 1]); if (p === 0x8A48) { s.decode = v !== 0x8A4A; this.bindDirty = true; return; } if (p === 0x8501) return; if (p === 0x84FE && !this.ext.EXT_texture_filter_anisotropic) return; this.gl.samplerParameteri(s.s, p, v); }
	op_F_SamplerParameterf(i) { const p = this.w[i + 2]; if (p === 0x8501) return; if (p === 0x84FE && !this.ext.EXT_texture_filter_anisotropic) return; this.gl.samplerParameterf(this.sampler(this.w[i + 1]).s, p, this.f[i + 3]); }

	// ------------------------------------------------------------ Framebuffers
	fb(id) { return id ? this.fbs[id] || (this.fbs[id] = { fb: this.gl.createFramebuffer(), attach: {}, draw: null, srgb: false, samples: 0 }) : this.screen; }
	bindFb(target, id) { if (target !== 0x8CA8) this.drawFb = id; if (target !== 0x8CA9) this.readFb = id; this.fbDirty = true; this.keyDirty = true; this.clearDirty = true; }
	op_FB_BIND(i) { this.bindFb(this.w[i + 1], this.w[i + 2]); }
	syncFb() {
		if (!this.fbDirty) return; this.fbDirty = false;
		const gl = this.gl, d = this.fb(this.drawFb).fb, r = this.fb(this.readFb).fb, x = this.real;
		if (x.draw !== d) { gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, d); x.draw = d; }
		if (x.read !== r) { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, r); x.read = r; }
	}
	syncRead() { this.syncFb(); }
	attach(target, att, f) { this.syncFb(); const fb = this.fb(target === 0x8CA8 ? this.readFb : this.drawFb); if (fb.isScreen) return; f(target); fb.known = false; }
	op_F_FramebufferTexture2D(i) {
		const w = this.w, gl = this.gl, id = w[i + 4], t = id ? this.texture(id, w[i + 3]) : null; if (t) { if (t.store === null && t.srgb) t.fresh = !t.wait.some(u => u[0] !== 'image'); this.realize(t, 's'); t.target = true; }
		this.attach(w[i + 1], w[i + 2], tg => {
			const real = t ? this.face(w[i + 3], t) : T2D; let a = w[i + 2];
			if (t?.fmt?.kind === 'd24s8' && a === gl.DEPTH_ATTACHMENT) a = gl.DEPTH_STENCIL_ATTACHMENT; else if (t?.fmt?.kind === 'd24s8' && a === gl.STENCIL_ATTACHMENT) return;
			gl.framebufferTexture2D(tg, a, real, t ? t.t : null, w[i + 5]);
			if (a === gl.COLOR_ATTACHMENT0) this.colorOf(tg, t, w[i + 5]);
		});
	}
	op_F_FramebufferTexture1D(i) { this.op_F_FramebufferTexture2D(i); }
	op_F_FramebufferTexture3D(i) { const w = this.w, t = w[i + 4] ? this.texture(w[i + 4], w[i + 3]) : null; this.attach(w[i + 1], w[i + 2], tg => this.gl.framebufferTextureLayer(tg, w[i + 2], t ? t.t : null, w[i + 5], w[i + 6])); }
	op_F_FramebufferTextureLayer(i) { const w = this.w, t = w[i + 3] ? this.texture(w[i + 3], T2DA) : null; this.attach(w[i + 1], w[i + 2], tg => this.gl.framebufferTextureLayer(tg, w[i + 2], t ? t.t : null, w[i + 4], w[i + 5])); }
	rb(id) { return this.rbs[id] || (this.rbs[id] = { rb: this.gl.createRenderbuffer(), k2: 0, fmt: null }); }
	op_F_BindRenderbuffer(i) { this.curRb = this.w[i + 2]; }
	storage(samples, fmt, w, h) {
		const gl = this.gl, r = this.rb(this.curRb), f = format(fmt) || format(0x8058); let k = f.internal; if (fmt === 0x1901 || (fmt >= 0x8D46 && fmt <= 0x8D49)) k = gl.STENCIL_INDEX8; else if (f.lay === 'l' || f.lay === 'la' || f.lay === 'a') k = gl.RGBA8;
		gl.bindRenderbuffer(gl.RENDERBUFFER, r.rb); if (samples > 0) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, Math.min(samples, gl.getParameter(gl.MAX_SAMPLES)), k, w, h); else gl.renderbufferStorage(gl.RENDERBUFFER, k, w, h);
		if (r.twin) { gl.deleteRenderbuffer(r.twin); r.twin = null; } r.k2 = k; r.asked = fmt; r.srgb = f.kind[0] === 's'; r.store = r.srgb ? 's' : 'l'; r.fmt = f; r.samples = samples > 0 ? Math.min(samples, gl.getParameter(gl.MAX_SAMPLES)) : 0; r.w = w; r.h = h; r.fresh = true; r.clear = null; this.keyDirty = this.clearDirty = true;
	}
	op_F_RenderbufferStorage(i) { const w = this.w; this.storage(0, w[i + 2], w[i + 3], w[i + 4]); }
	op_F_RenderbufferStorageMultisample(i) { const w = this.w; this.storage(w[i + 2], w[i + 3], w[i + 4], w[i + 5]); }
	op_F_FramebufferRenderbuffer(i) {
		const w = this.w, gl = this.gl, r = w[i + 4] ? this.rb(w[i + 4]) : null;
		this.attach(w[i + 1], w[i + 2], tg => {
			let a = w[i + 2]; if (r?.k2 === gl.DEPTH24_STENCIL8) { if (a === gl.DEPTH_ATTACHMENT) a = gl.DEPTH_STENCIL_ATTACHMENT; else if (a === gl.STENCIL_ATTACHMENT) return; }
			gl.framebufferRenderbuffer(tg, a, gl.RENDERBUFFER, r ? r.rb : null);
			if (a === gl.COLOR_ATTACHMENT0) this.colorOf(tg, r);
		});
	}
	op_FB_STATUS(i) { this.syncFb(); this.w[this.ansW] = this.gl.checkFramebufferStatus(this.w[i + 2]); this.answer(this.w[i + 1], 4); }
	op_DRAW_BUFFERS(i, len) {
		this.syncFb(); const gl = this.gl, l = [], scr = !this.drawFb;
		for (let k = 1; k < len; k++) { const v = this.w[i + k]; l.push(v === 0 ? 0 : scr ? gl.COLOR_ATTACHMENT0 : v); }
		gl.drawBuffers(scr ? [l[0] ?? 0] : l); this.fb(this.drawFb).buffers = l.filter(x => x).length; this.keyDirty = true;
	}
	op_F_ReadBuffer(i) { this.syncFb(); const v = this.w[i + 1]; this.gl.readBuffer(v === 0 ? 0 : this.readFb ? v : this.gl.COLOR_ATTACHMENT0); }
	copyTex(k, W, Ht) {
		const gl = this.gl, l = this.copies ||= []; let c = l.find(c => c.k === k && c.w === W && c.h === Ht); if (c) return c;
		if (l.length > 5) { const o = l.shift(); gl.deleteTexture(o.t); gl.deleteFramebuffer(o.fb); for (const r of this.real.tex) if (r[1] === o.t) r[1] = null; }
		c = { k, w: W, h: Ht, t: gl.createTexture(), fb: gl.createFramebuffer() }; l.push(c); this.editBind(1, c.t); gl.texStorage2D(T2D, 1, k, W, Ht); gl.texParameteri(T2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(T2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, c.fb); gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, T2D, c.t, 0); return c;
	}
	/** A small program of our own: fs is the fragment shader's text, names its uniforms. The sampler c is on the unit for uploads. */
	ownProgram(key, fs, names) {
		const all = this.ownProgs ||= {}; let p = all[key]; if (p) return p; const gl = this.gl; p = all[key] = { p: gl.createProgram() };
		const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, '#version 300 es\nprecision highp float; precision highp int; precision highp sampler2D; precision highp sampler3D; precision highp samplerCube; precision highp sampler2DArray;\n' + s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) this.once(`own program ${key}: ${gl.getShaderInfoLog(o)}`); gl.attachShader(p.p, o); gl.deleteShader(o); };
		sh(gl.VERTEX_SHADER, 'uniform vec2 s; out vec2 t; void main() { vec2 v = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0; t = (s.x < 0.0 ? 1.0 - v.x : v.x) * vec2(1, 0) + (s.y < 0.0 ? 1.0 - v.y : v.y) * vec2(0, 1); gl_Position = vec4(v * 2.0 - 1.0, 0, 1); }');
		sh(gl.FRAGMENT_SHADER, fs); gl.linkProgram(p.p); gl.useProgram(p.p); this.real.prog = null; this.keyDirty = true; for (const n of ['s', ...names]) p[n] = gl.getUniformLocation(p.p, n); gl.uniform1i(gl.getUniformLocation(p.p, 'c'), this.edit); return p;
	}
	/** One triangle over a part of the current target with program p, past all state of the program that is being played. */
	ownDraw(p, x, y, W, Ht, scissor) {
		const gl = this.gl, r = this.real, off = [gl.BLEND, gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE, gl.POLYGON_OFFSET_FILL, gl.SAMPLE_ALPHA_TO_COVERAGE, gl.RASTERIZER_DISCARD, ...(scissor ? [] : [gl.SCISSOR_TEST])].filter(c => this.enabled.has(c)); for (const c of off) gl.disable(c);
		gl.colorMask(true, true, true, true); gl.viewport(x, y, W, Ht);
		for (let k = 0; k < 16; k++) if (r.attrs[k].on) { gl.disableVertexAttribArray(k); r.attrs[k].on = false; r.attrs[k].buffer = null; } this.attrDirty = true;
		gl.drawArrays(gl.TRIANGLES, 0, 3); r.prog = null; this.keyDirty = true;
		for (const c of off) gl.enable(c); gl.colorMask(...this.maskNow); gl.viewport(...this.viewNow);
	}
	/** Draws a texture over a part of the current target. */
	copyDraw(c, f, x, y, W, Ht, sx, sy, linear, scissor = true) {
		const gl = this.gl, p = this.ownProgram('copy ' + f, `${SRGB}uniform sampler2D c; in vec2 t; out vec4 o; void main() { o = ${f}(texture(c, t)); }`, []);
		gl.useProgram(p.p); gl.uniform2f(p.s, sx, sy); this.editBind(1, c.t); gl.bindSampler(this.edit, this.ownSampler(linear)); this.ownDraw(p, x, y, W, Ht, scissor); gl.bindSampler(this.edit, null);
	}
	ownSampler(linear) {
		const gl = this.gl, l = this.ownSamplers ||= {}; if (l[linear]) return l[linear]; const s = l[linear] = gl.createSampler(), f = linear ? gl.LINEAR : gl.NEAREST;
		for (const [a, v] of [[gl.TEXTURE_MIN_FILTER, f], [gl.TEXTURE_MAG_FILTER, f], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]]) gl.samplerParameteri(s, a, v); return s;
	}
	/** A target of our own that holds whole numbers (exact floats without any extension) or bytes. */
	ownTarget(bits, W, Ht) {
		const gl = this.gl, l = this.ownTargets ||= {}, k = bits ? 'bits' : 'bytes'; let c = l[k];
		if (!c || c.w < W || c.h < Ht) { if (c) { gl.deleteRenderbuffer(c.rb); gl.deleteFramebuffer(c.fb); } c = l[k] = { rb: gl.createRenderbuffer(), fb: gl.createFramebuffer(), w: Math.max(W, c?.w | 0), h: Math.max(Ht, c?.h | 0) }; gl.bindRenderbuffer(gl.RENDERBUFFER, c.rb); gl.renderbufferStorage(gl.RENDERBUFFER, bits ? gl.RGBA32UI : gl.RGBA8, c.w, c.h); gl.bindFramebuffer(gl.FRAMEBUFFER, c.fb); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, c.rb); this.rbBack?.(); }
		gl.bindFramebuffer(gl.FRAMEBUFFER, c.fb); this.real.draw = this.real.read = undefined; this.fbDirty = true; return c;
	}
	/** Reads W x n texels of a texture's level from row y on, as bytes or floats. Drawing it out works for every format, also for those that cannot be a target. */
	readTexels(t, target, level, z, y, W, n, floats) {
		const gl = this.gl, k = t.k, real = REAL[k], enc = t.srgb && t.store === 's' ? 'wge_enc' : '', c = this.ownTarget(floats, W, n);
		const kind = k === 3 ? 'samplerCube' : k === 2 ? 'sampler3D' : k === 5 ? 'sampler2DArray' : 'sampler2D', at = 'ivec2(gl_FragCoord.xy) + ivec2(0, a.x)';
		const get = k === 3 ? `vec2 q = (vec2(${at}) + 0.5) / float(a.z) * 2.0 - 1.0; vec3 d = a.y == 0 ? vec3(1, -q.y, -q.x) : a.y == 1 ? vec3(-1, -q.y, q.x) : a.y == 2 ? vec3(q.x, 1, q.y) : a.y == 3 ? vec3(q.x, -1, -q.y) : a.y == 4 ? vec3(q.x, -q.y, 1) : vec3(-q.x, -q.y, -1); vec4 v = textureLod(c, d, 0.0);`
			: `vec4 v = texelFetch(c, ${k === 2 || k === 5 ? `ivec3(${at}, a.y)` : at}, 0);`;
		const p = this.ownProgram(`read ${kind} ${enc} ${floats}`, `${SRGB}uniform ${kind} c; uniform ivec3 a; out ${floats ? 'uvec4' : 'vec4'} o; void main() { ${get} o = ${floats ? `floatBitsToUint(${enc}(v))` : `${enc}(v)`}; }`, ['a']);
		// A cube can only be read when all six faces of the level are there.
		if (k === 3 && !t.s3tc && t.sides?.[level] !== 63) { this.editBind(k, t.t); for (let s = 0; s < 6; s++) if (!(t.sides?.[level] >> s & 1)) gl.texImage2D(0x8515 + s, level, t.fmt.internal, W, W, 0, t.fmt.format, t.fmt.type, null); (t.sides ||= [])[level] = 63; }
		gl.useProgram(p.p); gl.uniform2f(p.s, 1, 1); gl.uniform3i(p.a, y, k === 3 ? target - 0x8515 : z, W); this.editBind(k, t.t); gl.bindSampler(this.edit, this.ownSampler(false));
		// Only this level counts: a texture may lack its other levels.
		gl.texParameteri(real, gl.TEXTURE_MAX_LEVEL, Math.max(level, 1000)); gl.texParameteri(real, gl.TEXTURE_BASE_LEVEL, level); gl.texParameteri(real, gl.TEXTURE_MAX_LEVEL, level);
		this.ownDraw(p, 0, 0, W, n, false);
		const top = t.params.get(gl.TEXTURE_MAX_LEVEL) ?? 1000; gl.texParameteri(real, gl.TEXTURE_BASE_LEVEL, 0); gl.texParameteri(real, gl.TEXTURE_MAX_LEVEL, top); gl.texParameteri(real, gl.TEXTURE_BASE_LEVEL, t.params.get(gl.TEXTURE_BASE_LEVEL) ?? 0); gl.bindSampler(this.edit, null);
		if (!floats) { const px = new Uint8Array(W * n * 4); gl.readPixels(0, 0, W, n, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; }
		const px = new Uint32Array(W * n * 4); gl.readPixels(0, 0, W, n, gl.RGBA_INTEGER, gl.UNSIGNED_INT, px); return new Float32Array(px.buffer);
	}
	op_TEX_GET(i) {
		const w = this.w, target = w[i + 2], t = this.bound(target); if (!t || !t.t) { this.answer(w[i + 1], 0); return; } if (t.store === null) this.realize(t, 's');
		const W = w[i + 6], n = w[i + 7], type = w[i + 9], bytes = !t.fmt?.depth && t.fmt?.bytes === 1 && (type === 0x1401 || type === 0x8367 || type === 0x8035), px = this.readTexels(t, target, w[i + 3], w[i + 4], w[i + 5], W, n, !bytes);
		// A luminance level reads as (L, 0, 0, 1) or (L, 0, 0, A), WebGL's as (L, L, L, ...).
		const a = t.asked, lum = a === 1 || a === 2 || a === 0x1909 || a === 0x190A || (a >= 0x803F && a <= 0x804D && a !== 0x8049) || (a >= 0x8C44 && a <= 0x8C47) || [0x8818, 0x8819, 0x881E, 0x881F].includes(a);
		if (lum && ![0x1909, 0x190A].includes(w[i + 8])) for (let k = 0; k < W * n; k++) px[k * 4 + 1] = px[k * 4 + 2] = 0;
		this.reply(w[i + 1], packPixels(px, W * n, w[i + 8], type));
	}
	op_READ_PIXELS(i) {
		this.syncFb(); const w = this.w, gl = this.gl, W = w[i + 6], n = w[i + 7], x = w[i + 4], y = w[i + 5], fmt = w[i + 8], type = w[i + 9], s = this.fb(this.readFb), f = s.isScreen ? null : s.color?.fmt, float = f && (f.type === gl.FLOAT || f.type === gl.HALF_FLOAT || f.kind === 'r11');
		if (fmt === 0x1902 || fmt === 0x1901 || fmt === 0x84F9) { this.once('reading depth back is not there'); this.reply(w[i + 1], packPixels(new Float32Array(W * n * 4), W * n, fmt, type)); return; }
		let px, at = [x, y];
		if (s.samples) { const c = this.copyTex(this.kindOf(s), W, n); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, c.fb); const sc = this.enabled.has(gl.SCISSOR_TEST); if (sc) gl.disable(gl.SCISSOR_TEST); this.resolve(s, c, x, y, W, n); if (sc) gl.enable(gl.SCISSOR_TEST); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, c.fb); this.real.draw = this.real.read = undefined; this.fbDirty = true; at = [0, 0]; }
		if (float) { px = new Float32Array(W * n * 4); gl.readPixels(...at, W, n, gl.RGBA, gl.FLOAT, px); }
		else if (f && f.type === gl.UNSIGNED_SHORT && f.kind.endsWith('16')) { const v = new Uint16Array(W * n * 4); gl.readPixels(...at, W, n, gl.RGBA, gl.UNSIGNED_SHORT, v); px = Float32Array.from(v, a => a / 65535); }
		else { px = new Uint8Array(W * n * 4); gl.readPixels(...at, W, n, gl.RGBA, gl.UNSIGNED_BYTE, px); }
		this.reply(w[i + 1], packPixels(px, W * n, fmt, type));
	}
	resolve(s, c, x, y, W, n) { const gl = this.gl; gl.blitFramebuffer(x, y, x + W, y + n, 0, 0, W, n, gl.COLOR_BUFFER_BIT, gl.NEAREST); }
	reply(q, out) {
		if (!out) { this.once('pixels cannot be given in this format'); this.answer(q, 0); return; }
		this.b.set(new Uint8Array(out.buffer, out.byteOffset, out.byteLength), this.w[H.ANSWER]); this.answer(q, out.byteLength);
	}

	// ------------------------------------------------------------ Queries: answers go into a table that the guest reads without asking
	op_QUERY_BEGIN(i) {
		const w = this.w, gl = this.gl, id = w[i + 2], target = w[i + 1], q = this.queries[id] || (this.queries[id] = { free: [] });
		// WebGL only says whether anything was drawn, not how much.
		const real = target === 0x8914 || target === 0x8C2F ? 0x8C2F : target === 0x8C88 ? 0x8C88 : 0;
		const x = { q: null, slot: w[i + 3], gen: w[i + 4], owner: q, target, any: target === 0x8C2F };
		if (real) { x.q = q.free.pop() || gl.createQuery(); gl.beginQuery(real, x.q); }
		this[target === 0x88BF ? 'curTime' : 'curQuery'] = x; x.real = real;
	}
	op_QUERY_END(i) { const k = this.w[i + 1] === 0x88BF ? 'curTime' : 'curQuery', x = this[k]; if (!x) return; this[k] = null; if (x.real) { this.gl.endQuery(x.real); this.pendingQueries.push(x); } else this.queryDone(x, 1000000); }
	queryDone(x, v) { const at = (this.w[H.QUERY] >> 2) + x.slot * 2; this.w[at + 1] = v; this.set(at, x.gen); }
	pollQueries() {
		const gl = this.gl;
		if (!this.queryFlushed) { gl.flush(); }
		this.pendingQueries = this.pendingQueries.filter(x => {
			if (!gl.getQueryParameter(x.q, gl.QUERY_RESULT_AVAILABLE)) return true;
			const r = gl.getQueryParameter(x.q, gl.QUERY_RESULT);
			this.queryDone(x, x.target === 0x8914 ? (r ? this.width * this.height : 0) : Number(r)); x.owner.free.push(x.q); return false;
		});
	}
}
programs(Player); fixed(Player); targets(Player);
