// Desktop pixel formats to what WebGL 2 takes: a table for the internal formats and conversions of the pixels.
const RED = 0x1903, RG = 0x8227, RGB = 0x1907, RGBA = 0x1908, DEPTH = 0x1902, DS = 0x84F9, UB = 0x1401, US = 0x1403, UI = 0x1405, FL = 0x1406, HF = 0x140B, UI248 = 0x84FA, LUM = 0x1909, LA = 0x190A, ALPHA = 0x1906;
// kind: what the shader sees. [internal format of ES, format, type, how pixels are laid out in the converted array]
const N = { rgba8: [0x8058, RGBA, UB, 4, 1], rgb8: [0x8058, RGBA, UB, 4, 1, 'opaque'], srgba8: [0x8C43, RGBA, UB, 4, 1], srgb8: [0x8C43, RGBA, UB, 4, 1, 'opaque'],
	rgba16: [0x881A, RGBA, HF, 4, 2], rgb16: [0x881A, RGBA, HF, 4, 2, 'opaque'],
	rgb5a1: [0x8057, RGBA, UB, 4, 1], rgba4: [0x8056, RGBA, UB, 4, 1],
	lum: [LUM, LUM, UB, 1, 1, 'l'], la: [LA, LA, UB, 2, 1, 'la'], alpha: [ALPHA, ALPHA, UB, 1, 1, 'a'], intensity: [0x8058, RGBA, UB, 4, 1, 'i'], r8: [0x8229, RED, UB, 1, 1, 'r'], rg8: [0x822B, RG, UB, 2, 1, 'rg'],
	rgba16f: [0x881A, RGBA, HF, 4, 2], rgba32f: [0x8814, RGBA, FL, 4, 4], r32f: [0x822E, RED, FL, 1, 4, 'r'], r16f: [0x822D, RED, HF, 1, 2, 'r'], rg16f: [0x822F, RG, HF, 2, 2, 'rg'], rg32f: [0x8230, RG, FL, 2, 4, 'rg'], r11: [0x8C3A, RGB, 0x8C3B, 1, 4, 'packed'],
	rgb10a2: [0x8059, RGBA, 0x8368, 1, 4, 'packed'], d16: [0x81A5, DEPTH, US, 1, 2, 'd'], d24: [0x81A6, DEPTH, UI, 1, 4, 'd'], d32f: [0x8CAC, DEPTH, FL, 1, 4, 'd'], d24s8: [0x88F0, DS, UI248, 1, 4, 'ds'] };
const MAP = { 1: 'lum', 2: 'la', 3: 'rgb8', 4: 'rgba8', [RGBA]: 'rgba8', 0x8058: 'rgba8', 0x8056: 'rgba4', 0x8057: 'rgb5a1', 0x8055: 'rgba8', 0x805B: 'rgba16', 0x805A: 'rgba16', 0x80E1: 'rgba8', 0x84EE: 'rgba8',
	[RGB]: 'rgb8', 0x8051: 'rgb8', 0x2A10: 'rgb8', 0x804F: 'rgb8', 0x8050: 'rgb8', 0x8D62: 'rgb8', 0x8054: 'rgb16', 0x8052: 'rgb8', 0x8053: 'rgb16', 0x84ED: 'rgb8',
	0x8C40: 'srgb8', 0x8C41: 'srgb8', 0x8C42: 'srgba8', 0x8C43: 'srgba8', 0x8C46: 'srgb8', 0x8C47: 'srgb8', 0x8C44: 'srgba8', 0x8C45: 'srgba8',
	[LUM]: 'lum', 0x8040: 'lum', 0x803F: 'lum', 0x8042: 'rgba16', 0x8041: 'rgba16', [LA]: 'la', 0x8045: 'la', 0x8043: 'la', 0x8048: 'rgba16', [ALPHA]: 'alpha', 0x803C: 'alpha', 0x803B: 'alpha', 0x803E: 'alpha', 0x8049: 'intensity', 0x804B: 'intensity', 0x804D: 'intensity',
	[RED]: 'r8', 0x8229: 'r8', 0x822A: 'rgba16', [RG]: 'rg8', 0x822B: 'rg8', 0x822C: 'rgba16', 0x881A: 'rgba16f', 0x881B: 'rgba16f', 0x8814: 'rgba32f', 0x8815: 'rgba32f', 0x822D: 'r16f', 0x822E: 'r32f', 0x822F: 'rg16f', 0x8230: 'rg32f', 0x8C3A: 'r11', 0x8059: 'rgb10a2',
	[DEPTH]: 'd24', 0x81A5: 'd16', 0x81A6: 'd24', 0x81A7: 'd24', 0x8CAC: 'd32f', [DS]: 'd24s8', 0x88F0: 'd24s8', 0x8CAD: 'd24s8',
	0x818B: 'rgba8', 0x8819: 'lum', 0x881E: 'lum', 0x8818: 'lum' };
/** [bytes in a block, kind, 1 = sRGB, the same blocks without or with sRGB] */
export const S3TC = { 0x83F0: [8, 0], 0x83F1: [8, 1], 0x83F2: [16, 3], 0x83F3: [16, 5], 0x8C4C: [8, 0, 1, 0x83F0], 0x8C4D: [8, 1, 1, 0x83F1], 0x8C4E: [16, 3, 1, 0x83F2], 0x8C4F: [16, 5, 1, 0x83F3] };

/** 16 bits a channel: with the extension exactly, else as half floats (11 bits, more towards black). 8 bits are too few for light maps that a shader scales up. */
export function exact16(has) { if (has) { N.rgba16 = [0x805B, RGBA, US, 4, 2]; N.rgb16 = [0x805B, RGBA, US, 4, 2, 'opaque']; } }

/** Without EXT_color_buffer_float nothing with 32 bits can be drawn into: half floats then, which are also filtered everywhere. */
export function halfTargets() { N.rgba32f = [0x881A, RGBA, FL, 4, 4]; N.r32f = [0x822D, RED, FL, 1, 4, 'r']; N.rg32f = [0x822F, RG, FL, 2, 4, 'rg']; }

/** raw: the same bytes without sRGB */
export function format(internal, raw) { let k = MAP[internal]; if (!k) return null; if (raw && k[0] === 's') k = k.slice(1); const n = N[k]; return { kind: k, internal: n[0], format: n[1], type: n[2], comps: n[3], bytes: n[4], lay: n[5] || 'rgba', depth: k[0] === 'd' }; }

const half = new Float32Array(1), halfI = new Int32Array(half.buffer);
export function toHalf(v) {
	half[0] = v; const x = halfI[0], s = x >> 16 & 0x8000; let e = (x >> 23 & 255) - 112, m = x & 0x7fffff;
	if (e >= 31) return s | (((x >> 23 & 255) === 255 && m) ? 0x7e00 : 0x7c00);
	if (e <= 0) { if (e < -10) return s; m = (m | 0x800000) >> (1 - e); return s | (m + 0x1000 >> 13); }
	return s | (e << 10) + (m + 0x1000 >> 13);
}
export function fromHalf(h) { const s = h & 0x8000 ? -1 : 1, e = h >> 10 & 31, m = h & 1023; return e === 0 ? s * m * 2 ** -24 : e === 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15); }

/** Reads any desktop pixel layout into RGBA numbers: get(i, out) fills out[0..3] with 0..1 (or floats). */
function reader(fmt, type, buf, at, count) {
	const need = { 0x1401: 1, 0x1400: 1, 0x1403: 2, 0x1402: 2, 0x140B: 2, 0x1405: 4, 0x1404: 4, 0x1406: 4 }[type];
	const PACK = { 0x8033: [US, [4, 4, 4, 4], 0], 0x8034: [US, [5, 5, 5, 1], 0], 0x8035: [UI, [8, 8, 8, 8], 0], 0x8036: [UI, [10, 10, 10, 2], 0], 0x8363: [US, [5, 6, 5], 0], 0x8364: [US, [5, 6, 5], 1], 0x8365: [US, [4, 4, 4, 4], 1], 0x8366: [US, [5, 5, 5, 1], 1], 0x8367: [UI, [8, 8, 8, 8], 1], 0x8368: [UI, [10, 10, 10, 2], 1], 0x8032: [UB, [3, 3, 2], 0], 0x8362: [UB, [3, 3, 2], 1] };
	const order = { [RED]: [0], 0x1904: [1], 0x1905: [2], [ALPHA]: [3], [LUM]: [-1], 0x8049: [-2], [LA]: [-1, 3], [RG]: [0, 1], [RGB]: [0, 1, 2], 0x80E0: [2, 1, 0], [RGBA]: [0, 1, 2, 3], 0x80E1: [2, 1, 0, 3], [DEPTH]: [0] }[fmt];
	if (!order) return null;
	const view = (T, n) => (at % T.BYTES_PER_ELEMENT === 0 ? new T(buf, at, n) : new T(buf.slice(at, at + n * T.BYTES_PER_ELEMENT)));
	const spread = (o, k, v) => { if (k >= 0) o[k] = v; else { o[0] = o[1] = o[2] = v; if (k === -2) o[3] = v; } };
	if (PACK[type]) {
		const [T, bits, rev] = PACK[type], a = view(T === US ? Uint16Array : T === UB ? Uint8Array : Uint32Array, count), total = T === US ? 16 : T === UB ? 8 : 32; let s = rev ? 0 : total; const sh = bits.map(b => rev ? (s += b, s - b) : (s -= b));
		return (i, o) => { o[0] = o[1] = o[2] = 0; o[3] = 1; const v = a[i]; for (let c = 0; c < bits.length; c++) { const m = 2 ** bits[c] - 1; spread(o, order[c], (v >>> sh[c] & m) / m); } };
	}
	if (!need) return null;
	const n = order.length, T = { 0x1401: Uint8Array, 0x1400: Int8Array, 0x1403: Uint16Array, 0x1402: Int16Array, 0x140B: Uint16Array, 0x1405: Uint32Array, 0x1404: Int32Array, 0x1406: Float32Array }[type], a = view(T, count * n);
	const f = { 0x1401: x => x / 255, 0x1400: x => Math.max(-1, x / 127), 0x1403: x => x / 65535, 0x1402: x => Math.max(-1, x / 32767), 0x140B: fromHalf, 0x1405: x => x / 4294967295, 0x1404: x => Math.max(-1, x / 2147483647), 0x1406: x => x }[type];
	return (i, o) => { o[0] = o[1] = o[2] = 0; o[3] = 1; for (let c = 0; c < n; c++) spread(o, order[c], f(a[i * n + c])); };
}

/** Pixels at `at` in `buf` as the array that WebGL wants for format f. The common cases (BGRA and RGBA bytes) have loops of their own. */
export function convert(f, fmt, type, buf, at, count) {
	const bytes = type === UB || type === 0x8367;
	if (f.bytes === 1 && f.comps === 4 && f.lay !== 'i') {
		const opaque = f.lay === 'opaque' ? 0xff000000 : 0;
		if (fmt === RGBA && bytes && !opaque) return new Uint8Array(buf, at, count * 4);
		if ((fmt === 0x80E1 || fmt === RGBA) && bytes) {
			const s = new Uint32Array(buf, at, count), d = new Uint32Array(count);
			if (fmt === RGBA) for (let i = 0; i < count; i++) d[i] = s[i] | opaque;
			else for (let i = 0; i < count; i++) { const v = s[i]; d[i] = v & 0xff00ff00 | v >>> 16 & 255 | (v & 255) << 16 | opaque; }
			return new Uint8Array(d.buffer);
		}
		if ((fmt === RGB || fmt === 0x80E0) && type === UB) {
			const s = new Uint8Array(buf, at, count * 3), d = new Uint8Array(count * 4), r = fmt === RGB ? 0 : 2;
			for (let i = 0, j = 0; i < count; i++, j += 3) { d[i * 4] = s[j + r]; d[i * 4 + 1] = s[j + 1]; d[i * 4 + 2] = s[j + 2 - r]; d[i * 4 + 3] = 255; }
			return d;
		}
	}
	if (f.depth) {
		const n = count;
		if (f.kind === 'd24s8') return type === UI248 ? new Uint32Array(buf.slice(at, at + n * 4)) : new Uint32Array(n);
		const src = type === US ? new Uint16Array(buf.slice(at, at + n * 2)) : type === FL ? new Float32Array(buf.slice(at, at + n * 4)) : new Uint32Array(buf.slice(at, at + n * 4)), k = type === US ? 1 / 65535 : type === FL ? 1 : 1 / 4294967295;
		if (f.kind === 'd16') return type === US ? src : Uint16Array.from(src, v => v * k * 65535 + 0.5);
		if (f.kind === 'd32f') return Float32Array.from(src, v => v * k);
		return type === UI ? src : Uint32Array.from(src, v => v * k * 4294967295);
	}
	if (f.lay === 'packed') return new Uint32Array(buf.slice(at, at + count * 4));
	if (f.type === US && f.lay === 'rgba' && fmt === RGBA && type === US) return new Uint16Array(buf, at, count * 4);
	if (f.kind === 'rgba16f' && fmt === RGBA && type === HF) return new Uint16Array(buf, at, count * 4);
	const get = reader(fmt, type, buf, at, count);
	if (!get) return null;
	const c = f.comps, out = f.type === UB ? new Uint8Array(count * c) : f.type === US ? new Uint16Array(count * c) : f.type === HF ? new Uint16Array(count * c) : new Float32Array(count * c), px = [0, 0, 0, 1];
	const pick = { l: [0], la: [0, 3], a: [3], r: [0], rg: [0, 1], i: [0, 0, 0, 0] }[f.lay] || [0, 1, 2, 3], put = f.type === UB ? v => Math.min(255, Math.max(0, v * 255 + 0.5)) : f.type === US ? v => Math.min(65535, Math.max(0, v * 65535 + 0.5)) : f.type === HF ? toHalf : v => v;
	for (let i = 0; i < count; i++) { get(i, px); if (f.lay === 'opaque') px[3] = 1; for (let k = 0; k < c; k++) out[i * c + k] = put(px[pick[k]]); }
	return out;
}

/** S3TC blocks to RGBA8, for browsers without them and for sizes that WebGL refuses. */
export function unpackS3TC(kind, src, w, h) {
	const out = new Uint8Array(w * h * 4), px = new Uint32Array(out.buffer), col = new Uint32Array(4), al = new Uint8Array(8), step = kind < 2 ? 8 : 16; let p = 0;
	const c565 = v => { const r = v >> 11 & 31, g = v >> 5 & 63, b = v & 31; return [r << 3 | r >> 2, g << 2 | g >> 4, b << 3 | b >> 2]; };
	for (let y = 0; y < h; y += 4) for (let x = 0; x < w; x += 4, p += step) {
		const q = p + step - 8, a = src[q] | src[q + 1] << 8, b = src[q + 2] | src[q + 3] << 8, A = c565(a), B = c565(b), mix = (m, n, d) => A.map((v, i) => (v * m + B[i] * n) / d | 0), pack = (c, alpha) => (c[0] | c[1] << 8 | c[2] << 16 | alpha << 24) >>> 0;
		col[0] = pack(A, 255); col[1] = pack(B, 255);
		if (a > b || kind > 1) { col[2] = pack(mix(2, 1, 3), 255); col[3] = pack(mix(1, 2, 3), 255); } else { col[2] = pack(mix(1, 1, 2), 255); col[3] = kind === 1 ? 0 : 0xff000000; }
		if (kind === 5) {
			const s = al[0] = src[p], t = al[1] = src[p + 1];
			if (s > t) for (let i = 1; i < 7; i++) al[i + 1] = ((7 - i) * s + i * t) / 7 | 0; else { for (let i = 1; i < 5; i++) al[i + 1] = ((5 - i) * s + i * t) / 5 | 0; al[6] = 0; al[7] = 255; }
		}
		for (let j = 0; j < 4 && y + j < h; j++) for (let i = 0; i < 4 && x + i < w; i++) {
			let c = col[src[q + 4 + j] >> i * 2 & 3]; const k = j * 4 + i;
			if (kind === 3) { const v = src[p + (k >> 1)] >> (k & 1) * 4 & 15; c = (c & 0xffffff | v * 17 << 24) >>> 0; }
			else if (kind === 5) { const bit = k * 3, byte = p + 2 + (bit >> 3), v = (src[byte] | (src[byte + 1] || 0) << 8) >> (bit & 7) & 7; c = (c & 0xffffff | al[v] << 24) >>> 0; }
			px[(y + j) * w + x + i] = c;
		}
	}
	return out;
}

/** RGBA numbers (bytes 0..255 in a Uint8Array, or floats) as the pixels that a desktop program asked for. null: not known. */
export function packPixels(px, n, fmt, type) {
	const order = { [RGBA]: [0, 1, 2, 3], 0x80E1: [2, 1, 0, 3], [RGB]: [0, 1, 2], 0x80E0: [2, 1, 0], [RG]: [0, 1], [RED]: [0], 0x1904: [1], 0x1905: [2], [ALPHA]: [3], [LUM]: [0], [LA]: [0, 3], [DEPTH]: [0], 0x1901: [0] }[fmt]; if (!order) return null;
	const bytes = px instanceof Uint8Array, c = order.length, lim = (v, a, b) => (v < a ? a : v > b ? b : v), r = Math.round;
	if (type === 0x8035 || type === 0x8367) type = type === 0x8035 ? 'reversed' : UB;
	if (bytes && (type === UB || type === 'reversed')) {
		if (c === 4 && type === UB && fmt === RGBA) return px; const o = new Uint8Array(n * c);
		for (let i = 0, k = 0; i < n; i++) for (let j = 0; j < c; j++) o[k++] = px[i * 4 + order[type === UB ? j : 3 - j]]; return o;
	}
	const PACK = { 0x8033: [4, 4, 4, 4], 0x8034: [5, 5, 5, 1], 0x8036: [10, 10, 10, 2], 0x8363: [5, 6, 5], 0x8364: [5, 6, 5, 'r'], 0x8365: [4, 4, 4, 4, 'r'], 0x8366: [5, 5, 5, 1, 'r'], 0x8368: [10, 10, 10, 2, 'r'] }[type], k = bytes ? 1 / 255 : 1;
	if (PACK) {
		const rev = PACK[PACK.length - 1] === 'r', bits = rev ? PACK.slice(0, -1) : PACK, all = bits.reduce((a, b) => a + b), o = all === 16 ? new Uint16Array(n) : new Uint32Array(n);
		for (let i = 0; i < n; i++) { let v = 0, s = rev ? 0 : all; bits.forEach((b, j) => { const m = 2 ** b - 1, x = r(lim(px[i * 4 + order[j]] * k, 0, 1) * m); if (!rev) s -= b; v += x * 2 ** s; if (rev) s += b; }); o[i] = v; } return o;
	}
	const put = { [UB]: [Uint8Array, v => r(lim(v, 0, 1) * 255)], 0x1400: [Int8Array, v => r(lim(v, -1, 1) * 127)], [US]: [Uint16Array, v => r(lim(v, 0, 1) * 65535)], 0x1402: [Int16Array, v => r(lim(v, -1, 1) * 32767)], [UI]: [Uint32Array, v => r(lim(v, 0, 1) * 4294967295)], 0x1404: [Int32Array, v => r(lim(v, -1, 1) * 2147483647)], [FL]: [Float32Array, v => v], [HF]: [Uint16Array, toHalf], reversed: [Uint8Array, v => r(lim(v, 0, 1) * 255)] }[type]; if (!put) return null;
	const o = new put[0](n * c), f = put[1]; for (let i = 0, q = 0; i < n; i++) for (let j = 0; j < c; j++) o[q++] = f(px[i * 4 + order[type === 'reversed' ? 3 - j : j]] * k); return o;
}
