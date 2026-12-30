// Shaders, programs, uniforms and draws: the part of the player that brings the kept state together at each draw.
import { told } from './shared.js';
import { H } from './shared.js';
import { carried } from './fixed.js';
import { translate, finish, flatten, GlslError, base, dims, MAT, GLTYPE, VARY } from './glsl.js';

const T2D = 0x0DE1, REAL_KIND = { sampler2D: 1, sampler3D: 2, samplerCube: 3, sampler1D: 0, sampler2DRect: 4, sampler2DArray: 5, sampler2DShadow: 1, sampler1DShadow: 0, sampler2DRectShadow: 4, samplerCubeShadow: 3, sampler2DArrayShadow: 5, sampler1DArray: 5 };
const REAL = [T2D, T2D, 0x806F, 0x8513, T2D, 0x8C1A, T2D, T2D];
const SIZEOF = { 0x1400: 1, 0x1401: 1, 0x1402: 2, 0x1403: 2, 0x140B: 2, 0x1404: 4, 0x1405: 4, 0x1406: 4, 0x8368: 4, 0x8D9F: 4 };
const SETTER = {};    // GLSL type -> [name of the WebGL call, numbers in one place, array kind]
for (const [n, k] of [['float', 'f'], ['int', 'i'], ['bool', 'i'], ['uint', 'ui']]) for (let d = 1; d <= 4; d++) SETTER[d === 1 ? n : (n === 'float' ? '' : n[0]) + 'vec' + d] = [`uniform${d}${k}v`, d, k];
for (const t in MAT) { const [c, r] = MAT[t]; SETTER[t] = [`uniformMatrix${c === r ? c : c + 'x' + r}fv`, c * r, 'm']; }

/** One finished WebGL program for one state of alpha test, clip planes and so on. */
class Variant {
	constructor(p, key, prog) { this.p = p; this.key = key; this.prog = prog; this.dirty = []; this.lo = new Int32Array(p.uni.length).fill(0x7fffffff); this.hi = new Int32Array(p.uni.length); this.locs = p.uni.map(() => []); this.own = {}; this.ver = { matrix: 0, planes: 0, light: 0 }; }
	mark(k, lo, hi) { if (this.lo[k] === 0x7fffffff) this.dirty.push(k); if (lo < this.lo[k]) this.lo[k] = lo; if (hi > this.hi[k]) this.hi[k] = hi; }
}

class Program {
	constructor(id) { this.id = id; this.shaders = new Set(); this.binds = new Map(); this.frags = new Map(); this.blockBinds = []; this.clear(); }
	clear() { this.ok = false; this.log = ''; this.uni = []; this.places = []; this.attrs = []; this.variants = new Map(); this.variantList = []; this.samplers = []; this.last = null; this.v = this.f = null; this.builtins = []; this.blocks = []; }
	free(gl) { for (const v of this.variantList) gl.deleteProgram(v.prog); this.clear(); }
}

const methods = {
	program(id) { return this.programs[id] || (this.programs[id] = new Program(id)); },
	op_PROGRAM_NEW(i) { const id = this.w[i + 1]; this.programs[id]?.free(this.gl); this.programs[id] = new Program(id); },
	/** Only takes the text: games load thousands of shaders and use few of them. compiled() translates it when a program or a question needs it. */
	op_SHADER_COMPILE(i) { Object.assign(this.shader(this.w[i + 2]), { type: this.w[i + 3], src: this.text(i + 5, this.w[i + 4]), ok: true, log: '', out: null, fresh: true, sum: undefined }); },
	compiled(s) {
		if (!s?.fresh) return s; s.fresh = false;
		try { s.out = translate(s.src, s.type === 0x8B31 ? 'vertex' : 'fragment'); this.known.add(s); }
		catch (e) { s.ok = false; s.log = e.message + '\n'; if (!(e instanceof GlslError)) this.log(`translator failed: ${told(e)}`); this.opts.onshader?.(s); }
		return s;
	},
	shader(id) { return this.shaders[id] || (this.shaders[id] = { id, type: 0, src: '', ok: false, log: 'not compiled\n', out: null }); },
	/** A text that was right in an earlier start is right now; it is translated when a program is linked with it. */
	op_SHADER_INFO(i) { let s = this.shaders[this.w[i + 2]]; if (!s?.fresh || !this.known.has(s)) s = this.compiled(s); this.putInfo(this.w[i + 1], [s?.ok ? 1 : 0], s?.log || ''); },
	putInfo(q, words, log) { const at = this.ansW, b = new TextEncoder().encode(log); words.forEach((v, k) => { this.w[at + k] = v; }); this.w[at + words.length] = b.length; this.b.set(b, (at + words.length + 1) * 4); this.answer(q, (words.length + 1) * 4 + (b.length + 3 & ~3)); },
	op_F_AttachShader(i) { this.program(this.w[i + 1]).shaders.add(this.shader(this.w[i + 2])); },     // a shader that is deleted while attached lives on in the program
	op_F_DetachShader(i) { this.program(this.w[i + 1]).shaders.delete(this.shaders[this.w[i + 2]]); },
	op_F_ValidateProgram() {},
	op_BIND_ATTRIB(i) { this.program(this.w[i + 1]).binds.set(this.text(i + 4, this.w[i + 3]), this.w[i + 2]); },
	op_BIND_FRAG(i) { this.program(this.w[i + 1]).frags.set(this.text(i + 4, this.w[i + 3]), this.w[i + 2]); },
	op_PROGRAM_LINK(i) {
		const p = this.program(this.w[i + 1]); p.free(this.gl); this.stats.links++; this.keyDirty = true;
		const sh = [...p.shaders].map(s => this.compiled(s)), v = sh.find(s => s.type === 0x8B31), f = sh.find(s => s.type === 0x8B30);
		// Several shaders of one kind would have to be joined; no program we want does that.
		if (sh.some(s => !s.ok)) { p.log = 'a shader was not compiled\n'; return; }
		if (sh.length > 2) this.once('more than one shader of a kind in a program');
		this.setup(p, v?.out || translate('void main() { gl_Position = ftransform(); gl_FrontColor = gl_Color; gl_TexCoord[0] = gl_MultiTexCoord0; }', 'vertex'), f?.out || translate('uniform sampler2D wgetex; void main() { gl_FragColor = gl_Color; }', 'fragment'));
	},
	/** Everything the guest may ask about a program comes from our own translation, so nobody waits for the browser's compiler. */
	setup(p, v, f) {
		if (!v.hasMain || !f.hasMain) { p.log = `${v.hasMain ? 'fragment' : 'vertex'} shader without main\n`; return; }
		p.v = v; p.f = f;
		for (const n of f.reads) { const a = v.varyings.get(n), b = f.varyings.get(n); if (a && (a.t !== b.t)) { p.log = `varying ${n}: ${a.t} in the vertex shader, ${b.t} in the fragment shader\n`; return; } }
		const seen = new Map(); let place = 0;
		for (const s of [v, f]) for (const u of s.uniforms) {
			if (!u.active) continue;
			for (const x of flatten(u, s.structs)) {
				const old = seen.get(x.name);
				if (old) { if (old.t !== x.t) { p.log = `uniform ${x.name}: two types\n`; return; } if (x.size > old.size) old.size = x.size; continue; }
				seen.set(x.name, Object.assign(x, { builtin: u.builtin, init: u.init }));
			}
		}
		for (const x of seen.values()) {
			const smp = x.t.includes('sampler'), [set, n, kind] = SETTER[x.t] || ['uniform1iv', 1, 'i'], k = p.uni.length;
			x.k = k; x.set = set; x.n = n; x.kind = kind; x.smp = smp; x.data = kind === 'f' || kind === 'm' ? new Float32Array(n * x.size) : kind === 'ui' ? new Uint32Array(n * x.size) : new Int32Array(n * x.size);
			if (x.init) x.data.set(x.init.slice(0, x.data.length));
			x.loc = x.builtin ? -1 : place; if (!x.builtin) { for (let e = 0; e < x.size; e++) p.places.push([k, e]); place += x.size; }
			if (smp) for (let e = 0; e < x.size; e++) p.samplers.push({ k, e, kind: REAL_KIND[x.t.replace(/^[iu]s/, 's')] ?? 1, shadow: x.t.endsWith('Shadow') });
			p.uni.push(x);
		}
		p.builtins = p.uni.filter(u => u.builtin);
		// Places of the vertex attributes: bound ones first, then the free ones in order.
		const taken = new Map(), list = v.attributes.filter(a => a.active).map(a => ({ name: a.name, real: a.real, t: a.t, slots: MAT[a.t] ? MAT[a.t][0] : 1, size: a.n || 1, want: a.location ?? p.binds.get(a.name), swap: a.swap, slot: 0 }));
		for (const a of list) if (a.want !== undefined) { a.at = a.want; for (let s = 0; s < a.slots * a.size; s++) taken.set(a.at + s, 1); }
		const freeAt = n => { for (let l = 0; l <= 16 - n; l++) { let ok = true; for (let s = 0; s < n; s++) if (taken.has(l + s)) ok = false; if (ok) { for (let s = 0; s < n; s++) taken.set(l + s, 1); return l; } } return -1; };
		for (const a of list) if (a.at === undefined) { a.at = freeAt(a.slots * a.size); if (a.at < 0) { p.log = 'too many attributes\n'; return; } }
		p.attrs = list; p.map = [];
		for (const a of list) for (let s = 0; s < a.slots * a.size; s++) p.map.push({ at: a.at + s, slot: a.at + s, swap: a.swap, int: base(a.t) !== 'float', n: dims(a.t) || MAT[a.t][1] });
		for (const u of v.used) if (u.startsWith('in ')) { const n = u.slice(3), [t, slot] = v.inputs[n], at = freeAt(1); if (at < 0) { p.log = 'too many attributes\n'; return; } p.attrs.push({ name: n, real: 'wgeA_' + n.slice(3), t, at, builtin: true, slots: 1, size: 1 }); p.map.push({ at, slot, n: dims(t) }); }
		// Generic attribute 0 and glVertex are one and the same.
		for (const s of [v, f]) for (const b of s.blocks) if (!p.blocks.some(x => x.name === b.name)) p.blocks.push(b);
		p.ok = true;
	},
	op_PROGRAM_INFO(i) {
		const p = this.program(this.w[i + 2]), w = this.w, at0 = this.ansW, enc = new TextEncoder(), log = enc.encode(p.log), u = p.uni.filter(x => !x.builtin), a = p.attrs.filter(x => !x.builtin); let at = at0;
		w[at++] = p.ok ? 1 : 0; w[at++] = u.length; w[at++] = a.length; w[at++] = p.blocks.length; w[at++] = log.length; this.b.set(log, at * 4); at += log.length + 3 >> 2;
		for (const x of [...u.map(x => [x.type, x.size, x.loc, x.name]), ...a.map(x => [GLTYPE[x.t], x.size, x.at, x.name])]) { const n = enc.encode(x[3]); w[at++] = x[0]; w[at++] = x[1]; w[at++] = x[2]; w[at++] = n.length; this.b.set(n, at * 4); at += n.length + 3 >> 2; }
		this.answer(w[i + 1], (at - at0) * 4);
	},
	/** Places that the guest has chosen itself, so that it need not wait for a link. */
	op_UNIFORM_NAME(i) {
		const p = this.program(this.w[i + 1]), n = this.text(i + 4, this.w[i + 3]), u = p.uni.find(u => u.name === n || u.name === n + '[0]');
		if (u) for (let e = 0; e < u.size; e++) p.places[this.w[i + 2] + e] = [u.k, e];
	},
	op_UNIFORM_BLOCK(i) {
		const w = this.w, p = this.program(w[i + 2]);
		if (w[i + 1]) { const n = this.text(i + 5, w[i + 4]); w[this.ansW] = p.blocks.findIndex(b => b.name === n); this.answer(w[i + 1], 4); return; }
		p.blockBinds[w[i + 3]] = w[i + 4]; for (const v of p.variantList) this.bindBlocks(p, v);
	},
	bindBlocks(p, v) { const gl = this.gl; p.blocks.forEach((b, k) => { const x = gl.getUniformBlockIndex(v.prog, b.out); if (x !== gl.INVALID_INDEX) gl.uniformBlockBinding(v.prog, x, p.blockBinds[k] || 0); }); },
	op_F_UseProgram(i) { const id = this.w[i + 1], p = id ? this.programs[id] : null; this.progId = id; this.prog = p || null; this.keyDirty = this.attrDirty = true; },
	op_UNIFORM_GET(i) {
		const w = this.w, p = this.program(w[i + 2]), pl = p.places[w[i + 3]]; if (!pl) { this.answer(w[i + 1], 0); return; }
		const u = p.uni[pl[0]], d = u.data.subarray(pl[1] * u.n, (pl[1] + 1) * u.n); this.f.set(d, this.ansW); this.answer(w[i + 1], d.length * 4);
	},

	/** Values wait in our own copy until a draw needs them; several variants of a program get the same ones. */
	setUniform(i, len, src, per) {
		const p = this.prog, pl = p?.places[this.w[i + 1]]; if (!pl) return;
		const u = p.uni[pl[0]], e = pl[1], room = u.size - e; let n = (len - 2) / per; if (n > room) n = room;
		if (u.n !== per) { this.once(`uniform ${u.name}: ${per} values for ${u.t}`); return; }
		const d = u.data, to = e * per, from = i + 2, c = n * per;
		if (c <= 16) for (let k = 0; k < c; k++) d[to + k] = src[from + k]; else d.set(src.subarray(from, from + c), to);
		if (u.smp) { let same = true; for (let k = 0; k < c; k++) if (u.was?.[to + k] !== d[to + k]) same = false; if (same) return; u.was = d.slice(); this.bindDirty = true; }
		for (const v of p.variantList) v.mark(u.k, e, e + n);
	},
	variant() {
		const p = this.prog, en = this.enabled; let alpha = 0, bgra = 0, clip = 0;
		if (en.has(0x0BC0) && this.alphaFunc !== 0x207) alpha = this.alphaFunc;
		for (let k = 0; k < 6; k++) if (en.has(0x3000 + k)) clip |= 1 << k;
		const fb = this.fb(this.drawFb);
		for (const m of p.map) if (m.swap !== undefined) { const a = this.vao.a[m.slot]; if (a.on && a.size === 0x80E1) bgra |= 1 << m.swap; }
		const out = this.outMode(fb);
		const buffers = p.f.used.has('fragcolor') ? Math.max(1, fb.buffers || 1) : 0;
		const k = `${alpha} ${bgra ? 1 : 0} ${clip} ${out} ${buffers} ${this.convBits} ${this.convMore}`; this.bgra = bgra;
		let v = p.variants.get(k);
		if (!v) { v = this.build(p, { alpha, bgra: bgra !== 0, clip, out, buffers, conv: this.convMap(p) }); p.variants.set(k, v); if (v.prog) p.variantList.push(v); }
		return v;
	},
	build(p, key) {
		const gl = this.gl, [vt, ft] = finish(p.v, p.f, key, p.frags), prog = gl.createProgram(), sh = [];
		for (const [type, text] of [[gl.VERTEX_SHADER, vt], [gl.FRAGMENT_SHADER, ft]]) { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(prog, s); sh.push([s, text]); }
		for (const a of p.attrs) gl.bindAttribLocation(prog, a.at, a.real);
		gl.linkProgram(prog);
		if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
			const why = sh.map(([s]) => gl.getShaderInfoLog(s)).join('') + gl.getProgramInfoLog(prog);
			this.log(`program ${p.id}: the browser refuses our translation: ${why}`); this.opts.onfailure?.({ id: p.id, why, vt, ft });
			for (const [s] of sh) gl.deleteShader(s); gl.deleteProgram(prog); return { bad: true };
		}
		for (const [s] of sh) gl.deleteShader(s);
		const v = new Variant(p, key, prog); for (const u of p.uni) if (!u.builtin) v.mark(u.k, 0, u.size);
		this.bindBlocks(p, v);
		for (const n of ['wge_bgra', 'wge_alphaRef', 'wge_pointSize', 'wge_plane', 'wge_depthRange']) v.own[n] = gl.getUniformLocation(prog, n === 'wge_plane' ? 'wge_plane[0]' : n);
		v.seen = { bgra: 0, alphaRef: 0, pointSize: 0 };
		return v;
	},
	flush(v) {
		const gl = this.gl, p = v.p;
		for (const k of v.dirty) {
			const u = p.uni[k], lo = v.lo[k], hi = v.hi[k], locs = v.locs[k]; v.lo[k] = 0x7fffffff; v.hi[k] = 0;
			let loc = locs[lo]; if (loc === undefined) loc = locs[lo] = gl.getUniformLocation(v.prog, u.array ? u.out.slice(0, -3) + `[${lo}]` : u.out);
			if (loc === null) continue;
			if (u.kind === 'm') gl[u.set](loc, false, u.data, lo * u.n, (hi - lo) * u.n); else gl[u.set](loc, u.data, lo * u.n, (hi - lo) * u.n);
		}
		v.dirty.length = 0;
	},

	/** Brings the browser to the state that this draw needs. False = nothing can be drawn. */
	sync(mode) {
		const gl = this.gl, r = this.real, p = this.prog;
		if (!p || !p.ok) { if (!this.fixed?.()) { this.once(p ? `draw with a program that is not linked: ${p.log}` : this.enabled.has(0x8620) || this.enabled.has(0x8804) ? 'draw with an assembly program: not translated, nothing is drawn' : 'draw without a program'); return false; } return this.sync(mode); }
		const tg = this.fb(this.drawFb); if (tg.color) this.fit(tg);
		if (this.fbDirty) this.syncFb();
		let v = this.cur;
		if (this.bindDirty || this.keyDirty || !v || v.p !== p) this.textureUse(p);
		if (this.keyDirty || !v || v.p !== p) {
			v = this.cur = this.variant(); this.keyDirty = false; if (v.bad) return false;
			if (r.prog !== v) { gl.useProgram(v.prog); r.prog = v; }
		}
		if (v.bad) return false;
		if (v.dirty.length) this.flush(v);
		const s = v.seen, o = v.own;
		if (o.wge_bgra !== null && s.bgra !== this.bgra) gl.uniform1i(o.wge_bgra, s.bgra = this.bgra);
		if (o.wge_alphaRef !== null && s.alphaRef !== this.alphaRef) gl.uniform1f(o.wge_alphaRef, s.alphaRef = this.alphaRef);
		if (mode === 0 && o.wge_pointSize !== null && s.pointSize !== this.pointSize) gl.uniform1f(o.wge_pointSize, s.pointSize = this.pointSize);
		if (o.wge_plane !== null) {
			// Without gl_ClipVertex only gl_Position is known, which lies behind the projection: the planes go there too (as Mesa does; OpenGL leaves it open).
			const n = 32 - Math.clz32(v.key.clip), behind = !p.v.used.has('clipvertex'), ver = behind ? `${this.planeVer} ${this.matrixVer}` : this.planeVer;
			if (v.ver.planes !== ver) { let q = this.planes.subarray(0, 4 * n); if (behind) { q = new Float32Array(4 * n); for (let k = 0; k < n; k++) q.set(carried(this.planes.subarray(k * 4, k * 4 + 4), this.pj.at(-1)), k * 4); } gl.uniform4fv(o.wge_plane, q); v.ver.planes = ver; }
		}
		if (p.builtins.length) this.builtinUniforms(v);
		for (const x of this.used) {
			const id = x.unit < 32 ? this.units[x.unit][x.kind] : 0, t = id ? this.textures[id] : this.blank(x), k = REAL[x.kind] === T2D ? 1 : x.kind;
			if (t && r.tex[x.unit][k] !== t.t) { if (r.unit !== x.unit) { gl.activeTexture(gl.TEXTURE0 + x.unit); r.unit = x.unit; } gl.bindTexture(REAL[x.kind], t.t); r.tex[x.unit][k] = t.t; }
		}
		return true;
	},
	/** Which textures the program reads, and whether their storage fits the way they are to be read. */
	textureUse(p) {
		this.bindDirty = false; const l = p.samplers, used = p.used ||= l.map(s => ({ unit: 0, kind: s.kind, shadow: s.shadow })); this.used = used; let conv = 0, more = '';
		for (let k = 0; k < l.length; k++) {
			const s = l[k], unit = p.uni[s.k].data[s.e], id = unit < 32 ? this.units[unit][s.kind] : 0, t = id ? this.textures[id] : null; let c = 0; used[k].unit = unit;
			if (t && t.srgb) { const so = this.unitSampler[unit], dec = so ? this.sampler(so).decode : t.decode; if (t.store === null) this.realize(t, dec ? 's' : 'l'); if (dec !== (t.store === 's')) { c = dec ? 2 : 1; this.stats.converted = (this.stats.converted || 0) + 1; this.opts.onconvert?.(t, dec ? 'd' : 'e', s); } }
			if (k < 15) conv |= c << k * 2; else more += c;
		}
		if (conv !== this.convBits || more !== this.convMore) { this.convBits = conv; this.convMore = more; this.keyDirty = true; }
	},
	/** 0 = as stored, 1 = to sRGB, 2 = from sRGB, for sampler k of the program in use */
	convOf(k) { return k < 15 ? this.convBits >> k * 2 & 3 : +(this.convMore[k - 15] || 0); },
	convMap(p) { const m = {}; p.samplers.forEach((s, k) => { const c = this.convOf(k); if (c) m[p.uni[s.k].out] = c === 2 ? 'dec' : 'enc'; }); return m; },
	/** Texture 0 is black here and not an error. */
	blank(x) {
		const gl = this.gl, key = x.kind + (x.shadow ? 's' : ''); this.blanks ||= {}; if (this.blanks[key]) return this.blanks[key];
		const t = this.newTexture(0, REAL[x.kind]); t.k = x.kind; const real = this.editBind(x.kind, t.t), px = new Uint8Array([0, 0, 0, 255]);
		if (x.shadow && real === T2D) { gl.texImage2D(real, 0, gl.DEPTH_COMPONENT16, 1, 1, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_SHORT, null); gl.texParameteri(real, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(real, gl.TEXTURE_MAG_FILTER, gl.NEAREST); }
		else if (real === 0x8513) for (let f = 0; f < 6; f++) gl.texImage2D(0x8515 + f, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
		else if (real === T2D) gl.texImage2D(real, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, px); else gl.texImage3D(real, 0, gl.RGBA, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
		gl.texParameteri(real, gl.TEXTURE_MIN_FILTER, gl.NEAREST); return this.blanks[key] = t;
	},
	/** Vertex arrays: only those that the program reads are switched on. `first` moves all of them (base vertex). */
	arrays(first, client) {
		if (!this.attrDirty && this.first === first && !client) return;
		const gl = this.gl, r = this.real, p = this.prog, used = this.usedAttrs || (this.usedAttrs = new Uint8Array(16)); used.fill(0);
		for (const m of p.map) {
			const at = m.at, x = r.attrs[at], a = this.vao.a[m.slot]; let on = a.on, c = client?.get(m.slot);
			// gl_Vertex (16) and generic attribute 0 are the same thing; where both arrays are on, the generic one counts.
			let src = a; const twin = m.slot === 16 ? 0 : 16; if ((m.slot === 16 || (m.slot === 0 && !on && !c)) && (this.vao.a[twin].on || client?.has(twin))) { src = this.vao.a[twin]; on = src.on; c = client?.get(twin); }
			used[at] = 1;
			if (c || (on && src.buffer)) {
				const b = c ? c.buffer : this.asData(this.buffer(src.buffer)), q = c || src, size = q.size === 0x80E1 ? 4 : q.size, off = c ? q.off : q.off + (q.divisor ? 0 : first * q.stride), int = m.int && q.int;
				if (!x.on) { gl.enableVertexAttribArray(at); x.on = true; }
				if (x.buffer !== b || x.off !== off || x.stride !== q.stride || x.size !== size || x.type !== q.type || x.norm !== q.norm || x.int !== int) {
					if (r.array !== b) { gl.bindBuffer(gl.ARRAY_BUFFER, b); r.array = b; }
					if (q.type === 0x140A) { this.once('double vertices are not there'); continue; }
					if (int) gl.vertexAttribIPointer(at, size, q.type, q.stride, off); else gl.vertexAttribPointer(at, size, q.type, q.norm, q.stride, off);
					x.buffer = b; x.off = off; x.stride = q.stride; x.size = size; x.type = q.type; x.norm = q.norm; x.int = int;
				}
				const div = q.divisor | 0; if ((x.div | 0) !== div) { gl.vertexAttribDivisor(at, div); x.div = div; }
			} else {
				if (x.on) { gl.disableVertexAttribArray(at); x.on = false; x.buffer = null; }
				const val = this.values[m.slot]; if (x.val !== val || x.valVer !== this.valuesVer) { if (m.int) gl.vertexAttribI4iv(at, new Int32Array(val)); else gl.vertexAttrib4fv(at, val); x.val = val; x.valVer = this.valuesVer; }
			}
		}
		for (let k = 0; k < 16; k++) if (!used[k] && r.attrs[k].on) { gl.disableVertexAttribArray(k); r.attrs[k].on = false; r.attrs[k].buffer = null; }
		this.attrDirty = !!client; this.first = first;
	},
	elements(b) { const r = this.real, e = this.asIndex(b); if (r.element !== e) { this.gl.bindBuffer(this.gl.ELEMENT_ARRAY_BUFFER, e); r.element = e; } },
	/** Index buffer that turns four-cornered faces into triangles. */
	quads(n) {
		const gl = this.gl, q = this.quadBuf || (this.quadBuf = { b: gl.createBuffer(), n: 0 }); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, q.b); this.real.element = q.b;
		if (q.n < n) { q.n = Math.max(n, 1024, q.n * 2); const a = new Uint32Array(q.n * 6); for (let k = 0, v = 0; k < q.n; k++, v += 4) a.set([v, v + 1, v + 3, v + 1, v + 2, v + 3], k * 6); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, a, gl.STATIC_DRAW); }
	},
	op_DRAW_ARRAYS(i) {
		const w = this.w, gl = this.gl; let mode = w[i + 1]; const first = w[i + 2], n = w[i + 3], inst = w[i + 4];
		if (!this.sync(mode)) return; this.stats.draws++;
		if (mode === 7) { this.arrays(first); const k = n >> 2; this.quads(k); if (inst > 1) gl.drawElementsInstanced(4, k * 6, gl.UNSIGNED_INT, 0, inst); else gl.drawElements(4, k * 6, gl.UNSIGNED_INT, 0); return; }
		if (mode === 8) mode = 5; else if (mode === 9) mode = 6;
		this.arrays(0);
		if (inst > 1) gl.drawArraysInstanced(mode, first, n, inst); else gl.drawArrays(mode, first, n);
	},
	op_DRAW_ELEMENTS(i) {
		const w = this.w, gl = this.gl; let mode = w[i + 1]; const n = w[i + 2], type = w[i + 3], off = this.u[i + 4], first = w[i + 5], inst = w[i + 6];
		if (!this.sync(mode)) return; this.stats.draws++;
		this.arrays(first);
		const b = this.buffer(this.vao.element);
		if (mode === 7) { this.quadElements(b, n, type, off, inst); return; }
		this.elements(b);
		if (mode === 8) mode = 5; else if (mode === 9) mode = 6;
		if (inst > 1) gl.drawElementsInstanced(mode, n, type, off, inst); else gl.drawElements(mode, n, type, off);
	},
	quadElements(b, n, type, off, inst) {
		const gl = this.gl, T = type === 0x1401 ? Uint8Array : type === 0x1403 ? Uint16Array : Uint32Array, a = new T(n), o = new Uint32Array((n >> 2) * 6); this.once('quads with an index buffer: slow');
		gl.bindBuffer(gl.COPY_READ_BUFFER, this.asIndex(b)); gl.getBufferSubData(gl.COPY_READ_BUFFER, off, a); this.drawQuads(a, n, o, inst);
	},
	drawQuads(a, n, o, inst) {
		const gl = this.gl; for (let q = 0; q < n >> 2; q++) { const v = q * 4; o.set([a[v], a[v + 1], a[v + 3], a[v + 1], a[v + 2], a[v + 3]], q * 6); }
		const t = this.tmpIndex || (this.tmpIndex = gl.createBuffer()); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, t); this.real.element = t; gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, o, gl.STREAM_DRAW);
		if (inst > 1) gl.drawElementsInstanced(4, o.length, gl.UNSIGNED_INT, 0, inst); else gl.drawElements(4, o.length, gl.UNSIGNED_INT, 0);
	},
	/** Vertices that came with the draw go into a buffer that is written round and round. */
	op_DRAW_CLIENT(i, len) {
		const w = this.w, gl = this.gl; let mode = w[i + 2]; const n = w[i + 3], itype = w[i + 4], ioff = w[i + 5], inst = w[i + 6], first = w[i + 7], na = w[i + 8], head = 9 + na * 5;
		if (!this.sync(mode)) return; this.stats.draws++;
		const vb = (itype ? ioff : len * 4) - head * 4, s = this.stream || (this.stream = { b: gl.createBuffer(), size: 4 << 20, at: 0 });
		if (this.real.array !== s.b) { gl.bindBuffer(gl.ARRAY_BUFFER, s.b); this.real.array = s.b; }
		if (s.at === 0 || s.at + vb > s.size) { if (vb > s.size) s.size = vb * 2; gl.bufferData(gl.ARRAY_BUFFER, s.size, gl.STREAM_DRAW); s.at = 0; }
		const at = s.at; gl.bufferSubData(gl.ARRAY_BUFFER, at, this.b, (i + head) * 4, vb); s.at = at + vb + 15 & ~15;
		const c = new Map();
		for (let k = 0; k < na; k++) { const q = i + 9 + k * 5, t = w[q + 2]; c.set(w[q] & 255, { buffer: s.b, size: w[q + 1], type: t & 0xffff, norm: (t & 0x10000) !== 0, int: (t & 0x20000) !== 0, stride: w[q + 3], off: at + w[q + 4] - head * 4, divisor: w[q] >> 8 }); }
		this.arrays(first, c);
		if (!itype) {
			if (mode === 7) { const k = n >> 2; this.quads(k); gl.drawElementsInstanced(4, k * 6, gl.UNSIGNED_INT, 0, inst); return; }
			gl.drawArraysInstanced(mode === 8 ? 5 : mode === 9 ? 6 : mode, 0, n, inst); return;
		}
		const isz = itype === 0x1403 ? 2 : 4;
		if (mode === 7) { const T = isz === 2 ? Uint16Array : Uint32Array; this.drawQuads(new T(this.buf, this.base + i * 4 + ioff, n), n, new Uint32Array((n >> 2) * 6), inst); return; }
		const x = this.streamI || (this.streamI = { b: gl.createBuffer(), size: 1 << 20, at: 0 }), ib = n * isz; gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, x.b); this.real.element = x.b;
		if (x.at === 0 || x.at + ib > x.size) { if (ib > x.size) x.size = ib * 2; gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, x.size, gl.STREAM_DRAW); x.at = 0; }
		gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, x.at, this.b, i * 4 + ioff, ib); const io = x.at; x.at = io + ib + 15 & ~15;
		gl.drawElementsInstanced(mode === 8 ? 5 : mode === 9 ? 6 : mode, n, itype, io, inst);
	},
};

for (const [n, per] of [['F1', 1], ['F2', 2], ['F3', 3], ['F4', 4], ['M2', 4], ['M3', 9], ['M4', 16], ['M23', 6], ['M32', 6], ['M24', 8], ['M42', 8], ['M34', 12], ['M43', 12]]) methods['op_U_' + n] = function (i, len) { this.setUniform(i, len, this.f, per); };
for (const [n, per] of [['I1', 1], ['I2', 2], ['I3', 3], ['I4', 4]]) methods['op_U_' + n] = function (i, len) { this.setUniform(i, len, this.w, per); };
for (const [n, per] of [['U1', 1], ['U2', 2], ['U3', 3], ['U4', 4]]) methods['op_U_' + n] = function (i, len) { this.setUniform(i, len, this.u, per); };

export function install(P) { for (const k in methods) P.prototype[k] = methods[k]; }
