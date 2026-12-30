// Matrices, lights and fog of old OpenGL, as far as shaders read them (gl_ModelViewProjectionMatrix ...).
const id = () => { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; };
export function mul(a, b) { const r = new Float32Array(16); for (let c = 0; c < 4; c++) for (let l = 0; l < 4; l++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + l] * b[c * 4 + k]; r[c * 4 + l] = s; } return r; }
function transpose(m) { const r = new Float32Array(16); for (let c = 0; c < 4; c++) for (let l = 0; l < 4; l++) r[c * 4 + l] = m[l * 4 + c]; return r; }
export function inverse(m) {      // Gauss with the largest pivot
	const a = Array.from({ length: 4 }, (_, l) => [m[l], m[4 + l], m[8 + l], m[12 + l], ...[0, 1, 2, 3].map(c => +(c === l))]);
	for (let c = 0; c < 4; c++) {
		let p = c; for (let l = c + 1; l < 4; l++) if (Math.abs(a[l][c]) > Math.abs(a[p][c])) p = l; [a[c], a[p]] = [a[p], a[c]]; const d = a[c][c]; if (!d) return id();
		for (let k = 0; k < 8; k++) a[c][k] /= d; for (let l = 0; l < 4; l++) if (l !== c) { const f = a[l][c]; if (f) for (let k = 0; k < 8; k++) a[l][k] -= f * a[c][k]; }
	}
	const r = new Float32Array(16); for (let c = 0; c < 4; c++) for (let l = 0; l < 4; l++) r[c * 4 + l] = a[l][4 + c]; return r;
}
/** A plane is a row: carried by m it becomes plane * m^-1. */
export function carried(p, m) { const n = inverse(m), r = new Float32Array(4); for (let c = 0; c < 4; c++) r[c] = p[0] * n[c * 4] + p[1] * n[c * 4 + 1] + p[2] * n[c * 4 + 2] + p[3] * n[c * 4 + 3]; return r; }
const methods = {
	/** The plane is meant in the coordinates of the moment it is given; from then on it stands in the eye's. */
	op_CLIP_PLANE(i) { const n = this.w[i + 1]; if (n < 8) { this.planes.set(carried(this.f.subarray(i + 2, i + 6), this.mv.at(-1)), n * 4); this.planeVer++; } },
	stateReset() { this.mv = [id()]; this.pj = [id()]; this.tm = Array.from({ length: 8 }, () => [id()]); this.mode = 0x1700; this.matrixVer = 1; this.lightVer = 1; this.fog = { mode: 0x800, density: 1, start: 0, end: 1, color: new Float32Array(4) }; this.derived = null; this.lights = Array.from({ length: 8 }, (_, k) => ({ 0x1200: [0, 0, 0, 1], 0x1201: k ? [0, 0, 0, 1] : [1, 1, 1, 1], 0x1202: k ? [0, 0, 0, 1] : [1, 1, 1, 1], 0x1203: [0, 0, 1, 0], 0x1204: [0, 0, -1, 0], 0x1205: [0], 0x1206: [180], 0x1207: [1], 0x1208: [0], 0x1209: [0] })); this.material = { 0x1600: [0, 0, 0, 1], 0x1200: [.2, .2, .2, 1], 0x1201: [.8, .8, .8, 1], 0x1202: [0, 0, 0, 1], 0x1601: [0] }; this.sceneAmbient = [.2, .2, .2, 1]; },
	stack() { return this.mode === 0x1701 ? this.pj : this.mode === 0x1702 ? this.tm[this.active & 7] : this.mv; },
	op_F_MatrixMode(i) { this.mode = this.w[i + 1]; },
	put(m) { const s = this.stack(); s[s.length - 1] = m; this.matrixVer++; this.derived = null; },
	by(m) { const s = this.stack(); this.put(mul(s.at(-1), m)); },
	op_F_LoadIdentity() { this.put(id()); },
	op_MATRIX(i) { const m = this.f.slice(i + 2, i + 18); if (this.w[i + 1]) this.by(m); else this.put(m); },
	op_F_PushMatrix() { const s = this.stack(); if (s.length < 64) s.push(s.at(-1)); },
	op_F_PopMatrix() { const s = this.stack(); if (s.length > 1) { s.pop(); this.matrixVer++; this.derived = null; } },
	op_F_Translatef(i) { const m = id(); m.set(this.f.subarray(i + 1, i + 4), 12); this.by(m); },
	op_F_Scalef(i) { const m = id(); m[0] = this.f[i + 1]; m[5] = this.f[i + 2]; m[10] = this.f[i + 3]; this.by(m); },
	op_F_Rotatef(i) { let [a, x, y, z] = this.f.subarray(i + 1, i + 5); const l = Math.hypot(x, y, z); if (!l) return; x /= l; y /= l; z /= l; a *= Math.PI / 180; const c = Math.cos(a), s = Math.sin(a), d = 1 - c; this.by(new Float32Array([x * x * d + c, y * x * d + z * s, x * z * d - y * s, 0, x * y * d - z * s, y * y * d + c, y * z * d + x * s, 0, x * z * d + y * s, y * z * d - x * s, z * z * d + c, 0, 0, 0, 0, 1])); },
	op_F_Ortho(i) { const [l, r, b, t, n, f] = this.f.subarray(i + 1, i + 7); this.by(new Float32Array([2 / (r - l), 0, 0, 0, 0, 2 / (t - b), 0, 0, 0, 0, -2 / (f - n), 0, -(r + l) / (r - l), -(t + b) / (t - b), -(f + n) / (f - n), 1])); },
	op_F_Frustum(i) { const [l, r, b, t, n, f] = this.f.subarray(i + 1, i + 7); this.by(new Float32Array([2 * n / (r - l), 0, 0, 0, 0, 2 * n / (t - b), 0, 0, (r + l) / (r - l), (t + b) / (t - b), -(f + n) / (f - n), -1, 0, 0, -2 * f * n / (f - n), 0])); },
	op_F_ColorMaterial() {},
	op_LIGHT(i) {
		const w = this.w, kind = w[i + 1], a = w[i + 2], p = w[i + 3], v = Array.from(this.f.subarray(i + 4, i + 8)); this.lightVer++;
		if (kind === 3) { const f = this.fog; if (p === 0x0B62) f.density = v[0]; else if (p === 0x0B63) f.start = v[0]; else if (p === 0x0B64) f.end = v[0]; else if (p === 0x0B65) f.mode = v[0]; else if (p === 0x0B66) f.color.set(v); }
		else if (kind === 0 && a < 8) { if (p === 0x1203 || p === 0x1204) { const m = this.mv.at(-1), q = p === 0x1204 ? [v[0], v[1], v[2], 0] : v; this.lights[a][p] = [0, 1, 2, 3].map(l => m[l] * q[0] + m[4 + l] * q[1] + m[8 + l] * q[2] + m[12 + l] * q[3]); } else this.lights[a][p] = v; }
		else if (kind === 2) { if (p === 0x1602) this.material[0x1200] = this.material[0x1201] = v; else this.material[p] = v; }
		else if (kind === 1 && p === 0x0B53) this.sceneAmbient = v;
	},
	matrices() {
		if (this.derived) return this.derived;
		const mv = this.mv.at(-1), pj = this.pj.at(-1), mvp = mul(pj, mv), d = {}; for (const [n, m] of [['ModelViewMatrix', mv], ['ProjectionMatrix', pj], ['ModelViewProjectionMatrix', mvp]]) { d[n] = m; d[n + 'Transpose'] = transpose(m); d[n + 'Inverse'] = inverse(m); d[n + 'InverseTranspose'] = transpose(d[n + 'Inverse']); }
		const it = d.ModelViewMatrixInverseTranspose; d.NormalMatrix = new Float32Array([it[0], it[1], it[2], it[4], it[5], it[6], it[8], it[9], it[10]]);
		for (const s of ['', 'Transpose', 'Inverse', 'InverseTranspose']) { const a = new Float32Array(128); this.tm.forEach((t, k) => { let m = t.at(-1); if (s.startsWith('Inverse')) m = inverse(m); if (s.endsWith('Transpose')) m = transpose(m); a.set(m, k * 16); }); d['TextureMatrix' + s] = a; }
		return this.derived = d;
	},
	/** Values for a shader's gl_* uniforms, only when something about them has changed. */
	builtinUniforms(v) {
		if (v.ver.matrix === this.matrixVer && v.ver.light === this.lightVer && v.ver.plane2 === this.planeVer) return;
		v.ver.matrix = this.matrixVer; v.ver.light = this.lightVer; v.ver.plane2 = this.planeVer;
		const gl = this.gl, d = this.matrices(), f = this.fog;
		for (const u of v.p.builtins) {
			let loc = v.locs[u.k][0]; if (loc === undefined) loc = v.locs[u.k][0] = gl.getUniformLocation(v.prog, u.out); if (!loc) continue;
			const n = u.name.slice(3).replace(/\[0\]$/, ''), m = d[n];
			if (m) { gl[u.set](loc, false, m); continue; }
			let x; const L = /^LightSource\[(\d)\]\.(\w+)$/.exec(n), P = /^(?:Front|Back)LightProduct\[(\d)\]\.(\w+)$/.exec(n), M = /^(?:Front|Back)Material\.(\w+)$/.exec(n), CODE = { ambient: 0x1200, diffuse: 0x1201, specular: 0x1202, position: 0x1203, spotDirection: 0x1204, spotExponent: 0x1205, spotCutoff: 0x1206, constantAttenuation: 0x1207, linearAttenuation: 0x1208, quadraticAttenuation: 0x1209, emission: 0x1600, shininess: 0x1601 };
			if (L) { const l = this.lights[L[1]]; x = L[2] === 'spotCosCutoff' ? [Math.cos(l[0x1206][0] * Math.PI / 180)] : L[2] === 'halfVector' ? (() => { const p = l[0x1203], k = Math.hypot(p[0], p[1], p[2]) || 1, h = [p[0] / k, p[1] / k, p[2] / k + 1], q = Math.hypot(...h) || 1; return [h[0] / q, h[1] / q, h[2] / q, 1]; })() : l[CODE[L[2]]]; }
			else if (P) x = this.lights[P[1]][CODE[P[2]]].map((a, k) => a * this.material[CODE[P[2]]][k]);
			else if (M) x = this.material[CODE[M[1]]];
			else switch (n) {
				case 'Fog.color': x = f.color; break; case 'Fog.density': x = [f.density]; break; case 'Fog.start': x = [f.start]; break; case 'Fog.end': x = [f.end]; break; case 'Fog.scale': x = [1 / (f.end - f.start || 1)]; break;
				case 'LightModel.ambient': x = this.sceneAmbient; break; case 'FrontLightModelProduct.sceneColor': case 'BackLightModelProduct.sceneColor': x = this.sceneAmbient.map((a, k) => a * this.material[0x1200][k] + this.material[0x1600][k]); x[3] = this.material[0x1201][3]; break;
				case 'ClipPlane': x = this.planes.subarray(0, 24); break; case 'NormalScale': x = [1]; break;
				default: this.once(`${u.name}: always 0`); continue;
			}
			gl[u.set](loc, Float32Array.from(x).subarray(0, u.n * u.size));
		}
	},
};
export function install(P) { for (const k in methods) P.prototype[k] = methods[k]; }
