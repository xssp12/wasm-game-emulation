// Desktop GLSL (1.10 to 1.50) to GLSL ES 3.00.
// The parser works out the type of every expression, because ES has no implicit conversion from int to float, and writes the new text as it goes.
// What only the link or the state at a draw can decide (sizes of built-in arrays, alpha test ...) stays open as macros named WGE_*.

const V = (b, n) => n === 1 ? b : (b === 'float' ? '' : b[0]) + 'vec' + n;
const VEC = { float: ['float', 1], int: ['int', 1], uint: ['uint', 1], bool: ['bool', 1] };
for (const b of ['float', 'int', 'uint', 'bool']) for (let n = 2; n <= 4; n++) VEC[V(b, n)] = [b, n];
const MAT = {};
for (let c = 2; c <= 4; c++) for (let r = 2; r <= 4; r++) { MAT[`mat${c}x${r}`] = [c, r]; if (c === r) MAT[`mat${c}`] = [c, r]; }
const matName = (c, r) => c === r ? `mat${c}` : `mat${c}x${r}`;
const canon = t => MAT[t] ? matName(...MAT[t]) : t;
const base = t => VEC[t] ? VEC[t][0] : MAT[t] ? 'float' : null;
const dims = t => VEC[t] ? VEC[t][1] : 0;
const withBase = (t, b) => VEC[t] ? V(b, VEC[t][1]) : t;
const SAMPLER = { sampler1D: 'sampler2D', sampler2DRect: 'sampler2D', sampler1DShadow: 'sampler2DShadow', sampler2DRectShadow: 'sampler2DShadow', sampler1DArray: 'sampler2DArray',
	sampler2D: 'sampler2D', sampler3D: 'sampler3D', samplerCube: 'samplerCube', sampler2DShadow: 'sampler2DShadow', samplerCubeShadow: 'samplerCubeShadow', sampler2DArray: 'sampler2DArray', sampler2DArrayShadow: 'sampler2DArrayShadow',
	isampler2D: 'isampler2D', usampler2D: 'usampler2D', isampler3D: 'isampler3D', usampler3D: 'usampler3D', isamplerCube: 'isamplerCube', usamplerCube: 'usamplerCube', isampler2DArray: 'isampler2DArray', usampler2DArray: 'usampler2DArray' };
const GLTYPE = { float: 0x1406, vec2: 0x8B50, vec3: 0x8B51, vec4: 0x8B52, int: 0x1404, ivec2: 0x8B53, ivec3: 0x8B54, ivec4: 0x8B55, bool: 0x8B56, bvec2: 0x8B57, bvec3: 0x8B58, bvec4: 0x8B59,
	uint: 0x1405, uvec2: 0x8DC6, uvec3: 0x8DC7, uvec4: 0x8DC8, mat2: 0x8B5A, mat3: 0x8B5B, mat4: 0x8B5C, mat2x3: 0x8B65, mat2x4: 0x8B66, mat3x2: 0x8B67, mat3x4: 0x8B68, mat4x2: 0x8B69, mat4x3: 0x8B6A,
	sampler1D: 0x8B5D, sampler2D: 0x8B5E, sampler3D: 0x8B5F, samplerCube: 0x8B60, sampler1DShadow: 0x8B61, sampler2DShadow: 0x8B62, sampler2DRect: 0x8B63, sampler2DRectShadow: 0x8B64,
	sampler1DArray: 0x8DC0, sampler2DArray: 0x8DC1, sampler2DArrayShadow: 0x8DC4, samplerCubeShadow: 0x8DC5 };

const KEYWORDS = new Set(`attribute const uniform varying layout centroid flat smooth noperspective break continue do for while switch case default if else in out inout true false
	invariant discard return struct lowp mediump highp precision void`.split(/\s+/));
// Words that ES 3.00 keeps for itself but desktop GLSL lets programs use, and functions that only ES 3.00 has.
const TAKEN = new Set(`texture textureProj textureLod textureOffset texelFetch texelFetchOffset textureProjOffset textureLodOffset textureProjLod textureProjLodOffset textureGrad textureGradOffset textureProjGrad textureProjGradOffset textureSize
	round roundEven trunc sinh cosh tanh asinh acosh atanh isnan isinf modf inverse determinant transpose outerProduct floatBitsToInt floatBitsToUint intBitsToFloat uintBitsToFloat packSnorm2x16 unpackSnorm2x16 packUnorm2x16 unpackUnorm2x16 packHalf2x16 unpackHalf2x16
	attribute varying coherent volatile restrict readonly writeonly resource atomic_uint patch sample subroutine common partition active asm class union enum typedef template this goto inline noinline volatile public static extern external interface
	long short double half fixed unsigned superp input output hvec2 hvec3 hvec4 dvec2 dvec3 dvec4 fvec2 fvec3 fvec4 sampler3DRect filter sizeof cast namespace using image1D image2D image3D imageCube flat smooth layout centroid switch case default uint uvec2 uvec3 uvec4
	precision highp mediump lowp invariant main`.split(/\s+/));

export class GlslError extends Error { constructor(line, m) { super(`0:${line}(1): error: ${m}`); } }

// ---------------------------------------------------------------- Words and macros
const LEX = /[ \t\r\f\v]+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|(\n)|([A-Za-z_]\w*)|((?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?(?:lf|LF|[fF])?|\d+[eE][+-]?\d+(?:lf|LF|[fF])?|0[xX][\da-fA-F]+[uU]?|\d+[uUfF]?)|(<<=|>>=|##|&&|\|\||\^\^|<<|>>|<=|>=|==|!=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|\+\+|--|[-+*\/%<>=!&|^~?:;,.(){}\[\]#])/y;

function words(src) {
	src = src.replace(/\\\r?\n/g, ' ');
	const lines = [[]]; let line = 1;
	LEX.lastIndex = 0;
	while (LEX.lastIndex < src.length) {
		const at = LEX.lastIndex, m = LEX.exec(src);
		if (!m) {
			if (src.charCodeAt(at) === 0) break;
			throw new GlslError(line, `unexpected character '${src[at]}'`);
		}
		if (m[1]) { line++; lines.push([]); }
		else if (m[2]) lines.at(-1).push({ k: 'id', v: m[2], line });
		else if (m[3]) lines.at(-1).push({ k: 'num', v: m[3], line });
		else if (m[4]) lines.at(-1).push({ k: 'op', v: m[4], line });
		else for (const c of m[0]) if (c === '\n') { line++; lines.push([]); }
	}
	return lines;
}

export function preprocess(src, macros = {}) {
	const defs = new Map(), out = [], cond = [], ext = {}; let version = 110;
	for (const k in macros) defs.set(k, { body: [{ k: 'num', v: String(macros[k]), line: 0 }] });
	function expand(list, hide = new Set()) {
		const r = [];
		for (let i = 0; i < list.length; i++) {
			const t = list[i];
			if (t.k !== 'id') { r.push(t); continue; }
			if (t.v === '__LINE__') { r.push({ k: 'num', v: String(t.line), line: t.line }); continue; }
			if (t.v === '__VERSION__') { r.push({ k: 'num', v: String(version), line: t.line }); continue; }
			const d = defs.get(t.v);
			if (!d || hide.has(t.v) || t.hide?.has(t.v)) { r.push(t); continue; }
			const inner = new Set(hide).add(t.v); let body = d.body;
			if (d.args) {
				if (list[i + 1]?.v !== '(') { r.push(t); continue; }
				const args = [[]]; let depth = 1, j = i + 2;
				for (; j < list.length && depth; j++) {
					const u = list[j].v;
					if (u === '(') depth++; else if (u === ')') { if (!--depth) break; }
					if (u === ',' && depth === 1) args.push([]); else args.at(-1).push(list[j]);
				}
				if (j >= list.length) throw new GlslError(t.line, `macro ${t.v}: ')' missing`);
				i = j;
				const val = d.args.map((_, n) => expand(args[n] || [], hide));
				body = [];
				for (let b = 0; b < d.body.length; b++) {
					const u = d.body[b], n = u.k === 'id' ? d.args.indexOf(u.v) : -1;
					if (u.v === '##' && body.length && d.body[b + 1]) {
						const next = d.body[++b], m = next.k === 'id' ? d.args.indexOf(next.v) : -1, right = m >= 0 ? args[m] || [] : [next], left = body.pop();
						if (right.length) { body.push({ ...left, v: left.v + right[0].v }); body.push(...right.slice(1)); } else body.push(left);
					} else if (n >= 0) body.push(...val[n]); else body.push(u);
				}
			}
			for (const u of expand(body.map(u => ({ ...u, line: t.line })), inner)) r.push(u);
		}
		return r;
	}
	function value(list, line) {
		const l = [];
		for (let i = 0; i < list.length; i++) {
			if (list[i].v !== 'defined') { l.push(list[i]); continue; }
			const p = list[i + 1]?.v === '('; const name = list[i + (p ? 2 : 1)];
			l.push({ k: 'num', v: name && defs.has(name.v) ? '1' : '0', line }); i += p ? 3 : 1;
		}
		const e = expand(l); let i = 0;
		const LEVEL = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
		const F = { '||': (a, b) => +(a || b), '&&': (a, b) => +(a && b), '|': (a, b) => a | b, '^': (a, b) => a ^ b, '&': (a, b) => a & b, '==': (a, b) => +(a === b), '!=': (a, b) => +(a !== b), '<': (a, b) => +(a < b), '>': (a, b) => +(a > b),
			'<=': (a, b) => +(a <= b), '>=': (a, b) => +(a >= b), '<<': (a, b) => a << b, '>>': (a, b) => a >> b, '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => b ? Math.trunc(a / b) : 0, '%': (a, b) => b ? a % b : 0 };
		const un = () => {
			const t = e[i++];
			if (!t) throw new GlslError(line, '#if: value missing');
			if (t.v === '(') { const v = bin(0); i++; return v; }
			if (t.v === '!') return +!un(); if (t.v === '-') return -un(); if (t.v === '+') return un(); if (t.v === '~') return ~un();
			return t.k === 'num' ? parseInt(t.v) : 0;
		};
		const bin = l => { if (l === LEVEL.length) return un(); let a = bin(l + 1); while (e[i] && LEVEL[l].includes(e[i].v)) a = F[e[i++].v](a, bin(l + 1)); return a; };
		return bin(0);
	}
	let run = [];
	const flush = () => { if (run.length) for (const t of expand(run)) out.push(t); run = []; };
	const live = () => cond.every(c => c.on);
	for (const l of words(src)) {
		if (l[0]?.v !== '#') { if (live()) for (const t of l) run.push(t); continue; }
		if (l.length === 1) continue;
		flush();
		const d = l[1].v, line = l[1].line, rest = l.slice(2);
		if (d === 'if' || d === 'ifdef' || d === 'ifndef') {
			const up = live(), v = up && (d === 'if' ? value(rest, line) !== 0 : defs.has(rest[0]?.v) === (d === 'ifdef'));
			cond.push({ on: v, had: v || !up });
		} else if (d === 'elif') { const c = cond.at(-1); if (!c) throw new GlslError(line, '#elif without #if'); if (c.had) c.on = false; else { c.on = true; const v = value(rest, line) !== 0; c.on = c.had = v; } }
		else if (d === 'else') { const c = cond.at(-1); if (!c) throw new GlslError(line, '#else without #if'); c.on = !c.had; c.had = true; }
		else if (d === 'endif') { if (!cond.pop()) throw new GlslError(line, '#endif without #if'); }
		else if (!live()) continue;
		else if (d === 'define') {
			const n = rest[0]; if (!n || n.k !== 'id') throw new GlslError(line, '#define: name missing');
			// "#define F(x)" and "#define F (x)" differ only by the space, which the words no longer show: look at the source.
			const text = src.replace(/\\\r?\n/g, ' ').split('\n')[line - 1] || '';
			const fn = new RegExp(`#\\s*define\\s+${n.v}\\(`).test(text);
			if (!fn) defs.set(n.v, { body: rest.slice(1) });
			else { const args = []; let i = 2; while (rest[i] && rest[i].v !== ')') { if (rest[i].v !== ',') args.push(rest[i].v); i++; } defs.set(n.v, { args, body: rest.slice(i + 1) }); }
		} else if (d === 'undef') defs.delete(rest[0]?.v);
		else if (d === 'version') { version = parseInt(rest[0]?.v) || 110; if (rest[1]?.v === 'es') throw new GlslError(line, 'GLSL ES is not desktop GLSL'); }
		else if (d === 'extension') { ext[rest[0]?.v] = rest[2]?.v; defs.set(rest[0]?.v, defs.get(rest[0]?.v) || { body: [{ k: 'num', v: '1', line }] }); }
		else if (d === 'error') throw new GlslError(line, '#error ' + rest.map(t => t.v).join(' '));
	}
	if (cond.length) throw new GlslError(0, '#endif missing');
	flush();
	return { tokens: out, version, ext };
}

// ---------------------------------------------------------------- Built-in names
const f4 = 'vec4';
const VS_IN = { gl_Vertex: [f4, 16], gl_Normal: ['vec3', 17], gl_Color: [f4, 18], gl_SecondaryColor: [f4, 19], gl_FogCoord: ['float', 20] };
for (let i = 0; i < 8; i++) VS_IN['gl_MultiTexCoord' + i] = [f4, 24 + i];
const VARY = { gl_FrontColor: f4, gl_BackColor: f4, gl_FrontSecondaryColor: f4, gl_BackSecondaryColor: f4, gl_FogFragCoord: 'float' };
const FS_VARY = { gl_Color: ['gl_FrontColor', f4], gl_SecondaryColor: ['gl_FrontSecondaryColor', f4], gl_FogFragCoord: ['gl_FogFragCoord', 'float'] };
const STRUCTS = {
	gl_DepthRangeParameters: [['near', 'float'], ['far', 'float'], ['diff', 'float']],
	gl_FogParameters: [['color', f4], ['density', 'float'], ['start', 'float'], ['end', 'float'], ['scale', 'float']],
	gl_PointParameters: [['size', 'float'], ['sizeMin', 'float'], ['sizeMax', 'float'], ['fadeThresholdSize', 'float'], ['distanceConstantAttenuation', 'float'], ['distanceLinearAttenuation', 'float'], ['distanceQuadraticAttenuation', 'float']],
	gl_MaterialParameters: [['emission', f4], ['ambient', f4], ['diffuse', f4], ['specular', f4], ['shininess', 'float']],
	gl_LightSourceParameters: [['ambient', f4], ['diffuse', f4], ['specular', f4], ['position', f4], ['halfVector', f4], ['spotDirection', 'vec3'], ['spotExponent', 'float'], ['spotCutoff', 'float'], ['spotCosCutoff', 'float'], ['constantAttenuation', 'float'], ['linearAttenuation', 'float'], ['quadraticAttenuation', 'float']],
	gl_LightModelParameters: [['ambient', f4]],
	gl_LightModelProducts: [['sceneColor', f4]],
	gl_LightProducts: [['ambient', f4], ['diffuse', f4], ['specular', f4]],
};
const UNIFORMS = { gl_Fog: ['gl_FogParameters'], gl_Point: ['gl_PointParameters'], gl_FrontMaterial: ['gl_MaterialParameters'], gl_BackMaterial: ['gl_MaterialParameters'], gl_LightSource: ['gl_LightSourceParameters', 8],
	gl_LightModel: ['gl_LightModelParameters'], gl_FrontLightModelProduct: ['gl_LightModelProducts'], gl_BackLightModelProduct: ['gl_LightModelProducts'], gl_FrontLightProduct: ['gl_LightProducts', 8], gl_BackLightProduct: ['gl_LightProducts', 8],
	gl_ClipPlane: [f4, 6], gl_TextureEnvColor: [f4, 8], gl_NormalMatrix: ['mat3'], gl_NormalScale: ['float'] };
for (const m of ['gl_ModelViewMatrix', 'gl_ProjectionMatrix', 'gl_ModelViewProjectionMatrix', 'gl_TextureMatrix']) for (const s of ['', 'Inverse', 'Transpose', 'InverseTranspose']) UNIFORMS[m + s] = m === 'gl_TextureMatrix' ? ['mat4', 8] : ['mat4'];
const CONSTS = { gl_MaxLights: 8, gl_MaxClipPlanes: 6, gl_MaxTextureUnits: 8, gl_MaxTextureCoords: 8, gl_MaxVertexAttribs: 16, gl_MaxVertexUniformComponents: 1024, gl_MaxVaryingFloats: 60, gl_MaxVertexTextureImageUnits: 16,
	gl_MaxCombinedTextureImageUnits: 32, gl_MaxTextureImageUnits: 16, gl_MaxFragmentUniformComponents: 896, gl_MaxDrawBuffers: 4 };

// Results of built-in functions: 1 = type of the first argument, 2 = of the last one, otherwise a type
const FN = {};
for (const n of 'radians degrees sin cos tan asin acos atan sinh cosh tanh asinh acosh atanh pow exp log exp2 log2 sqrt inversesqrt abs sign floor ceil fract mod min max clamp mix normalize faceforward reflect refract dFdx dFdy fwidth matrixCompMult trunc round roundEven inverse modf'.split(' ')) FN[n] = 1;
FN.step = FN.smoothstep = 2;
for (const n of 'length distance dot determinant'.split(' ')) FN[n] = 'float';
FN.cross = 'vec3';
const REL = new Set('lessThan lessThanEqual greaterThan greaterThanEqual equal notEqual'.split(' '));
const KEEP_INT = new Set('abs sign min max clamp'.split(' '));

// Texture calls: dimension of the sampler kind, and what follows the name
const TEX = {};
{
	const k = { texture1D: '1', texture2D: '2', texture3D: '3', textureCube: 'c', texture2DRect: 'r', shadow1D: 's1', shadow2D: 's2', shadow2DRect: 'sr', texture1DArray: 'a1', texture2DArray: 'a2', shadow2DArray: 's2a', shadowCube: 'sc' };
	for (const n in k) for (const p of ['', 'Proj']) for (const l of ['', 'Lod', 'Grad']) for (const x of ['', 'ARB', 'EXT', 'NV']) TEX[n + p + l + x] = { kind: k[n], proj: !!p, op: l, old: n.startsWith('shadow') };
	for (const p of ['', 'Proj']) for (const l of ['', 'Lod', 'Grad']) for (const o of ['', 'Offset']) TEX['texture' + p + l + o] = { proj: !!p, op: l, offset: !!o };
}

// ---------------------------------------------------------------- The translation of one shader
export function translate(src, stage, opts = {}) {
	const pp = preprocess(src, { GL_ARB_texture_rectangle: 1, GL_ARB_shader_texture_lod: 1, GL_ARB_draw_buffers: 1, GL_EXT_gpu_shader4: 1, GL_ARB_draw_instanced: 1, ...(opts.macros || {}) });
	const tok = pp.tokens, version = pp.version, vs = stage === 'vertex';
	let p = 0;
	const END = { k: 'end', v: '<end>', line: tok.at(-1)?.line ?? 0 };
	const peek = (n = 0) => tok[p + n] || END, line = () => peek().line;
	const err = m => { throw new GlslError(line(), m); };
	const is = v => peek().v === v && peek().k !== 'num', eat = v => is(v) ? (p++, true) : false;
	const need = v => { if (!eat(v)) err(`syntax error, unexpected '${peek().v}', expecting '${v}'`); };
	const name = () => { const t = peek(); if (t.k !== 'id') err(`syntax error, unexpected '${t.v}', expecting a name`); p++; return t.v; };

	const structs = new Map(), funcs = new Map(), scopes = [new Map()];
	const globals = [];                        // text of the declarations, in order
	const used = new Set();                    // built-in things that need a declaration of ours
	const uniforms = [], attributes = [], varyings = new Map(), blocks = [], outs = [], lateInit = [];
	let texCoords = 0, fragData = 0, helpers = new Set(), cur = null;
	const bodies = [];

	const rename = n => TAKEN.has(n) || /__|^_?webgl_|^wge/.test(n) ? 'u_' + n.replace(/_{2,}/g, '_x') + '_w' : n;
	const find = n => { for (let i = scopes.length - 1; i >= 0; i--) { const s = scopes[i].get(n); if (s) return s; } return null; };
	const touch = s => { if (cur) cur.uses.add(s); };
	const isType = n => VEC[n] || MAT[n] || SAMPLER[n] || structs.has(n) || n === 'void' || STRUCTS[n];
	const esType = t => SAMPLER[t] || (structs.get(t)?.out) || canon(t);

	// Expressions: { s text, t type, n array length (undefined = no array, 0 = open), l may be written, c constant, i plain int literal, val numbers }
	const E = (s, t, o) => ({ s, t: canon(t), ...o });
	function conv(e, t) {
		t = canon(t);
		if (e.t === t || e.n !== undefined) return e.s;
		const a = base(e.t), b = base(t);
		if (!a || !b || a === b || dims(e.t) !== dims(t) || MAT[t]) return e.s;
		if (b === 'float' && a !== 'bool') return e.i ? e.s.replace(/u$/, '') + '.0' : `${t}(${e.s})`;
		if (b === 'uint' && a === 'int') return `${t}(${e.s})`;
		return e.s;
	}
	const fits = (e, t, n) => (e.n ?? -1) === (n ?? -1) && (e.t === canon(t) || (e.n === undefined && ((base(t) === 'float' && !MAT[t] && ['int', 'uint'].includes(base(e.t)) && dims(e.t) === dims(t)) || (base(t) === 'uint' && base(e.t) === 'int' && dims(e.t) === dims(t)))));

	function builtin(n) {
		if (vs && VS_IN[n]) { used.add('in ' + n); return E('wgeA_' + n.slice(3), VS_IN[n][0], { sym: 'in ' + n }); }
		if (VARY[n] && vs) { used.add('v ' + n); return E('wgeV_' + n.slice(3), VARY[n], { l: 1 }); }
		if (!vs && FS_VARY[n]) { const [w, t] = FS_VARY[n]; used.add('v ' + w); return E('wgeV_' + w.slice(3), t, {}); }
		if (n === 'gl_TexCoord') return E('wgeV_TexCoord', f4, { n: 8, tc: 1, l: vs });
		if (vs) switch (n) {
			case 'gl_Position': return E('gl_Position', f4, { l: 1 });
			case 'gl_PointSize': used.add('pointsize'); return E('gl_PointSize', 'float', { l: 1 });
			case 'gl_ClipVertex': used.add('clipvertex'); return E('wge_ClipVertex', f4, { l: 1 });
			case 'gl_ClipDistance': used.add('clipdistance'); return E('wge_ClipDistance', 'float', { n: 8, l: 1 });
			case 'gl_VertexID': return E('gl_VertexID', 'int', {});
			case 'gl_InstanceID': case 'gl_InstanceIDARB': return E('gl_InstanceID', 'int', {});
		} else switch (n) {
			case 'gl_FragCoord': return E('gl_FragCoord', f4, {});
			case 'gl_FrontFacing': return E('gl_FrontFacing', 'bool', {});
			case 'gl_PointCoord': return E('gl_PointCoord', 'vec2', {});
			case 'gl_FragDepth': used.add('depth'); return E('gl_FragDepth', 'float', { l: 1 });
			case 'gl_FragColor': used.add('fragcolor'); fragData = Math.max(fragData, 1); return E('wge_Frag[0]', f4, { l: 1 });
			case 'gl_FragData': return E('wge_Frag', f4, { n: 8, fd: 1, l: 1 });
		}
		if (UNIFORMS[n]) {
			const [t, c] = UNIFORMS[n]; const u = { name: n, out: 'wgeU_' + n.slice(3), t, n: c, builtin: true };
			if (STRUCTS[t]) struct(t);
			if (!uniforms.some(x => x.name === n)) { uniforms.push(u); globals.push(`uniform ${esType(t)} ${u.out}${c ? `[${c}]` : ''};`); }
			touch(uniforms.find(x => x.name === n));
			return E(u.out, t, { n: c });
		}
		if (n in CONSTS) return E(String(CONSTS[n]), 'int', { i: 1, c: 1, val: [CONSTS[n]] });
		if (n === 'gl_DepthRange') { struct('gl_DepthRangeParameters'); return E('wge_range()', 'gl_DepthRangeParameters', (helpers.add('range'), {})); }
		return null;
	}
	function struct(n) {      // a built-in structure gets a declaration of ours
		if (structs.has(n)) return;
		const out = 'wgeS_' + n.slice(3);
		structs.set(n, { out, fields: STRUCTS[n].map(([f, t]) => ({ name: f, t })) });
		globals.push(`struct ${out} { ${STRUCTS[n].map(([f, t]) => `${t} ${f}`).join('; ')}; };`);
	}

	function primary() {
		const t = peek();
		if (t.k === 'num') {
			p++;
			if (/^0[xX]/.test(t.v)) return E(t.v, /[uU]$/.test(t.v) ? 'uint' : 'int', { c: 1, val: [parseInt(t.v)] });
			if (/[.eEfF]/.test(t.v)) { let s = t.v.replace(/(lf|LF|[fF])$/, ''); if (!/[.eE]/.test(s)) s += '.0'; return E(s, 'float', { c: 1, val: [parseFloat(s)] }); }
			return E(t.v, /[uU]$/.test(t.v) ? 'uint' : 'int', { c: 1, i: 1, val: [parseInt(t.v)] });
		}
		if (eat('(')) { const e = expr(); need(')'); return { ...e, s: `(${e.s})`, i: 0 }; }
		if (t.k !== 'id') err(`syntax error, unexpected '${t.v}'`);
		p++;
		if (t.v === 'true' || t.v === 'false') return E(t.v, 'bool', { c: 1, val: [+(t.v === 'true')] });
		const local = find(t.v);
		if (!local && isType(t.v) && (is('(') || is('['))) return construct(t.v);
		if (is('(') && !local) return call(t.v);
		if (local) { touch(local); return E(local.out, local.t, { n: local.n, l: local.l, c: local.c, val: local.val, sym: local }); }
		if (t.v.startsWith('gl_')) { const b = builtin(t.v); if (b) return b; }
		throw new GlslError(t.line, `'${t.v}' undeclared`);
	}
	function args() {
		const a = []; need('(');
		if (is('void') && peek(1).v === ')') p++;
		while (!is(')')) { a.push(assign()); if (!eat(',')) break; }
		need(')');
		return a;
	}
	function construct(t) {
		let n;
		if (eat('[')) { n = is(']') ? 0 : constant(); need(']'); }
		const a = args(), c = a.every(e => e.c);
		if (n !== undefined) return E(`${esType(t)}[${n || a.length}](${a.map(e => conv(e, t)).join(', ')})`, t, { n: n || a.length, c, val: a.every(e => e.val) ? a.flatMap(e => e.val) : undefined });
		if (structs.has(t)) { const f = structs.get(t).fields; if (f.length !== a.length) err(`constructor of ${t}: ${f.length} values needed`); return E(`${esType(t)}(${a.map((e, i) => conv(e, f[i].t)).join(', ')})`, t, { c }); }
		if (!a.length) err(`constructor of ${t} without values`);
		let val;
		if (VEC[t] && a.every(e => e.val)) { val = a.flatMap(e => e.val); if (val.length === 1) val = Array(VEC[t][1]).fill(val[0]); val.length = VEC[t][1]; if (VEC[t][0] === 'int') val = val.map(Math.trunc); }
		else if (MAT[t] && a.every(e => e.val)) { const [cc, r] = MAT[t]; val = a.flatMap(e => e.val); if (val.length === 1) val = Array.from({ length: cc * r }, (_, i) => i % (r + 1) === 0 ? val[0] : 0); else if (val.length !== cc * r) val = undefined; }
		return E(`${esType(t)}(${a.map(e => e.s).join(', ')})`, t, { c, val });
	}
	function constant() {
		const e = ternary();
		if (!e.val || e.val.length !== 1) err('constant number needed');
		return e.val[0];
	}
	const floats = a => a.map(e => base(e.t) === 'int' || base(e.t) === 'uint' ? E(conv(e, withBase(e.t, 'float')), withBase(e.t, 'float'), { c: e.c }) : e);

	function texture(fn, x, a) {
		const st = a[0]?.t || ''; let kind = x.kind;
		if (!kind) kind = { sampler1D: '1', sampler2D: '2', sampler3D: '3', samplerCube: 'c', sampler2DRect: 'r', sampler1DShadow: 's1', sampler2DShadow: 's2', sampler2DRectShadow: 'sr', sampler1DArray: 'a1', sampler2DArray: 'a2', samplerCubeShadow: 'sc', sampler2DArrayShadow: 's2a' }[st.replace(/^[iu](?=sampler)/, '')];
		if (!kind || a.length < 2) err(`no matching function for call to '${fn}'`);
		const s = a[0].s, rest = [a[0], ...floats(a.slice(1))]; let c = rest[1].s, extra = rest.slice(2).map(e => e.s);
		if (x.offset && extra.length) extra[extra.length - 1] = a.at(-1).s;
		const d = dims(rest[1].t); let proj = x.proj;
		if (kind === '1') { c = proj ? `(${c})` : c; c = proj ? `vec2(${c}.x / ${c}.${'xyzw'[d - 1]}, 0.5)` : `vec2(${c}, 0.5)`; proj = false; if (x.op === 'Grad') extra = extra.map((e, i) => i < 2 ? `vec2(${e}, 0.0)` : e); }
		else if (kind === 's1') { helpers.add('sh1'); c = proj ? `wge_p1(${c})` : `wge_s1(${c})`; proj = false; }
		else if (kind === 'r') { helpers.add('rect'); c = proj ? `wge_rp${d}(${s}, ${c})` : `wge_r(${s}, ${c})`; proj = false; if (x.op === 'Grad') extra = extra.map((e, i) => i < 2 ? `wge_r(${s}, ${e})` : e); }
		else if (kind === 'sr') { helpers.add('rects'); c = proj ? `wge_rsp(${s}, ${c})` : `wge_rs(${s}, ${c})`; proj = false; }
		const shadow = kind[0] === 's';
		// The bias of a shadow lookup in a cube or an array has no counterpart; it is left out.
		const text = `texture${proj ? 'Proj' : ''}${x.op}${x.offset ? 'Offset' : ''}(${[s, c, ...extra].join(', ')})`;
		if (shadow && x.old) { helpers.add('sh'); return E(`wge_sh(${text})`, f4); }
		// Whether a texture's values have to be turned into or out of sRGB is known at the draw only: a macro for each sampler.
		const sy = a[0].sym; if (!shadow && sy && uniforms.includes(sy) && !/^[iu]s/.test(st)) return E(`WGE_S_${sy.out}(${text})`, f4);
		return E(text, shadow ? 'float' : st.startsWith('isampler') ? 'ivec4' : st.startsWith('usampler') ? 'uvec4' : f4);
	}

	function call(fn) {
		const a = args(), list = funcs.get(fn);
		if (list) {
			const f = list.find(f => f.a.length === a.length && f.a.every((q, i) => q.t === a[i].t && (q.n ?? -1) === (a[i].n ?? -1))) || list.find(f => f.a.length === a.length && f.a.every((q, i) => fits(a[i], q.t, q.n)));
			if (f) { if (cur) cur.calls.add(f); for (const [i, q] of f.a.entries()) if (q.q !== 'in' && !a[i].l) err(`argument ${i + 1} of '${fn}' must be a variable`); return E(`${f.out}(${a.map((e, i) => f.a[i].q === 'in' ? conv(e, f.a[i].t) : e.s).join(', ')})`, f.t, { n: f.n }); }
			if (!FN[fn]) err(`no matching function for call to '${fn}(${a.map(e => e.t).join(', ')})'`);
		}
		if (TEX[fn] && !(version < 130 && !TEX[fn].kind)) return texture(fn, TEX[fn], a);
		const s = x => `${fn}(${x.map(e => e.s).join(', ')})`;
		if (fn in FN) {
			if (!a.length) err(`no matching function for call to '${fn}()'`);
			const b = version >= 130 && KEEP_INT.has(fn) && a.every(e => ['int', 'uint'].includes(base(e.t))) ? a : fn === 'mix' && base(a[2]?.t) === 'bool' ? a : floats(a);
			for (const e of b) if (!base(e.t) || (base(e.t) === 'bool' && fn !== 'mix')) err(`no matching function for call to '${fn}(${a.map(e => e.t).join(', ')})'`);
			const r = FN[fn]; const val = b.every(e => e.val) ? fold(fn, b) : undefined;
			return E(s(b), r === 1 ? b[0].t : r === 2 ? b.at(-1).t : r, { c: b.every(e => e.c), val });
		}
		if (REL.has(fn)) { let b = a; if (a.length === 2 && a[0].t !== a[1].t) b = floats(a); return E(s(b), V('bool', dims(a[0].t)), { c: a.every(e => e.c) }); }
		switch (fn) {
			case 'any': case 'all': return E(s(a), 'bool');
			case 'not': return E(s(a), a[0].t);
			case 'isnan': case 'isinf': return E(s(a), V('bool', dims(a[0].t)));
			case 'transpose': return E(s(a), matName(MAT[a[0].t][1], MAT[a[0].t][0]));
			case 'outerProduct': return E(s(floats(a)), matName(dims(a[1].t), dims(a[0].t)));
			case 'ftransform': builtin('gl_Vertex'); builtin('gl_ModelViewProjectionMatrix'); return E('(wgeU_ModelViewProjectionMatrix * wgeA_Vertex)', f4);
			case 'noise1': return E('0.0', 'float'); case 'noise2': return E('vec2(0.0)', 'vec2'); case 'noise3': return E('vec3(0.0)', 'vec3'); case 'noise4': return E('vec4(0.0)', f4);
			case 'textureSize': case 'textureSize2D': case 'textureSize3D': case 'textureSizeCube': { const st = a[0].t, r = `textureSize(${a[0].s}, ${a[1]?.s ?? 0})`; return /1D$/.test(st) ? E(r + '.x', 'int') : E(r, /3D|Array/.test(st) ? 'ivec3' : 'ivec2'); }
			case 'texelFetch': case 'texelFetch2D': case 'texelFetch3D': case 'texelFetch1D': case 'texelFetch2DRect': { const st = a[0].t, cc = /1D$/.test(st) ? `ivec2(${a[1].s}, 0)` : a[1].s; return E(`texelFetch(${a[0].s}, ${cc}, ${a[2]?.s ?? 0})`, /^i/.test(st) ? 'ivec4' : /^u/.test(st) ? 'uvec4' : f4); }
			case 'floatBitsToInt': return E(s(a), withBase(a[0].t, 'int')); case 'floatBitsToUint': return E(s(a), withBase(a[0].t, 'uint'));
			case 'intBitsToFloat': case 'uintBitsToFloat': return E(s(a), withBase(a[0].t, 'float'));
		}
		err(`no function with name '${fn}'`);
	}
	function fold(fn, a) {
		const F = { sqrt: Math.sqrt, abs: Math.abs, sin: Math.sin, cos: Math.cos, floor: Math.floor, ceil: Math.ceil, exp: Math.exp, log: Math.log, exp2: x => 2 ** x, log2: Math.log2, radians: x => x * Math.PI / 180, inversesqrt: x => 1 / Math.sqrt(x) }[fn];
		return F && a.length === 1 ? a[0].val.map(F) : fn === 'pow' && a[0].val.length === 1 ? [a[0].val[0] ** a[1].val[0]] : undefined;
	}

	function postfix() {
		let e = primary();
		for (;;) {
			if (eat('[')) {
				const i = expr(); need(']');
				if (e.tc) { const n = i.val ? i.val[0] + 1 : 8; texCoords = Math.max(texCoords, n); }
				if (e.fd) { if (!i.val) err('gl_FragData needs a constant index'); fragData = Math.max(fragData, i.val[0] + 1); }
				const s = `${e.s}[${i.s}]`;
				if (e.n !== undefined) e = E(s, e.t, { l: e.l, c: e.c && i.c });
				else if (MAT[e.t]) e = E(s, V('float', MAT[e.t][1]), { l: e.l, c: e.c && i.c });
				else if (dims(e.t) > 1) e = E(s, base(e.t), { l: e.l, c: e.c && i.c });
				else err(`'${e.s}' cannot be indexed`);
			} else if (eat('.')) {
				const f = name();
				if (e.n !== undefined) { if (f !== 'length') err('an array has no fields'); need('('); need(')'); e = E(String(e.n), 'int', { i: 1, c: 1, val: [e.n] }); continue; }
				const st = structs.get(e.t);
				if (st) { const m = st.fields.find(m => m.name === f); if (!m) err(`${e.t} has no field '${f}'`); e = E(`${e.s}.${rename(f)}`, m.t, { n: m.n, l: e.l, c: e.c }); continue; }
				const set = ['xyzw', 'rgba', 'stpq'].find(s => [...f].every(c => s.includes(c))), n = dims(e.t);
				if (!base(e.t) || MAT[e.t] || !set || f.length > 4 || [...f].some(c => set.indexOf(c) >= n)) err(`'${e.t}' has no '${f}'`);
				if (n === 1) e = E(f.length === 1 ? e.s : `${V(base(e.t), f.length)}(${e.s})`, V(base(e.t), f.length), { c: e.c });
				else e = E(`${/^[-\d]/.test(e.s) ? `(${e.s})` : e.s}.${f}`, V(base(e.t), f.length), { l: e.l && new Set(f).size === f.length, c: e.c, val: e.val && [...f].map(c => e.val[set.indexOf(c)]) });
			} else if (is('++') || is('--')) { if (!e.l) err('a variable is needed'); e = E(`${e.s}${tok[p++].v}`, e.t); }
			else return e;
		}
	}
	function unary() {
		const t = peek().v;
		if (peek().k === 'op') {
			if (t === '++' || t === '--') { p++; const e = unary(); if (!e.l) err('a variable is needed'); return E(`${t}${e.s}`, e.t); }
			if (t === '-' || t === '+') { p++; const e = unary(); if (!base(e.t) || base(e.t) === 'bool') err(`'${t}' does not fit ${e.t}`); return t === '+' ? e : E(e.i ? `-${e.s}` : `(-${e.s})`, e.t, { c: e.c, i: e.i && !e.s.startsWith('-'), val: e.val?.map(v => -v) }); }
			if (t === '!') { p++; const e = unary(); if (e.t !== 'bool') err(`'!' needs a bool`); return E(`!(${e.s})`, 'bool', { c: e.c, val: e.val?.map(v => +!v) }); }
			if (t === '~') { p++; const e = unary(); return E(`(~${e.s})`, e.t, { c: e.c }); }
		}
		return postfix();
	}
	const LEVELS = [['||'], ['^^'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
	function same(a, b) {    // both sides to one base
		const x = base(a.t), y = base(b.t);
		if (x === y || !x || !y) return [a, b];
		const to = x === 'float' || y === 'float' ? 'float' : 'uint';
		const f = e => base(e.t) === to || MAT[e.t] ? e : E(conv(e, withBase(e.t, to)), withBase(e.t, to), { c: e.c, val: e.val });
		return [f(a), f(b)];
	}
	function arith(op, a, b) {
		if (!base(a.t) || !base(b.t) || base(a.t) === 'bool' || base(b.t) === 'bool' || a.n !== undefined || b.n !== undefined) err(`operands of '${op}' do not fit: ${a.t} and ${b.t}`);
		[a, b] = same(a, b);
		let t; const A = MAT[a.t], B = MAT[b.t];
		if (op === '*' && (A || B) && dims(a.t) !== 1 && dims(b.t) !== 1) {
			if (A && B) { if (A[0] !== B[1]) err(`${a.t} * ${b.t} does not fit`); t = matName(B[0], A[1]); }
			else if (A) { if (A[0] !== dims(b.t)) err(`${a.t} * ${b.t} does not fit`); t = V('float', A[1]); }
			else { if (B[1] !== dims(a.t)) err(`${a.t} * ${b.t} does not fit`); t = V('float', B[0]); }
		} else if (a.t === b.t) t = a.t; else if (dims(a.t) === 1) t = b.t; else if (dims(b.t) === 1) t = a.t; else err(`operands of '${op}' do not fit: ${a.t} and ${b.t}`);
		return [a, b, t];
	}
	function binary(l = 0) {
		if (l === LEVELS.length) return unary();
		let a = binary(l + 1);
		while (peek().k === 'op' && LEVELS[l].includes(peek().v)) {
			const op = tok[p++].v; let b = binary(l + 1), t, val; const c = a.c && b.c;
			if (l <= 2) { if (a.t !== 'bool' || b.t !== 'bool') err(`'${op}' needs bool on both sides`); t = 'bool'; }
			else if (l <= 5 || l === 8) { t = dims(a.t) >= dims(b.t) || l === 8 ? a.t : b.t; }
			else if (l <= 7) { if (a.t !== b.t) [a, b] = same(a, b); if (a.t !== b.t || (l === 7 && (dims(a.t) !== 1 || a.t === 'bool'))) err(`operands of '${op}' do not fit: ${a.t} and ${b.t}`); t = 'bool'; }
			else [a, b, t] = arith(op, a, b);
			if (a.val && b.val && a.val.length === 1 && b.val.length === 1) {
				const x = a.val[0], y = b.val[0], int = t === 'int';
				val = { '+': x + y, '-': x - y, '*': x * y, '/': int ? Math.trunc(x / y) : x / y, '%': x % y, '<<': x << y, '>>': x >> y, '&': x & y, '|': x | y, '^': x ^ y, '==': +(x === y), '!=': +(x !== y), '<': +(x < y), '>': +(x > y), '<=': +(x <= y), '>=': +(x >= y), '&&': x && y, '||': x || y }[op];
				val = val === undefined ? undefined : [val];
			}
			a = E(`(${a.s} ${op} ${b.s})`, t, { c, val });
		}
		return a;
	}
	function ternary() {
		const q = binary();
		if (!eat('?')) return q;
		if (q.t !== 'bool') err(`'?:' needs a bool`);
		let a = expr(); need(':'); let b = assign();
		if (a.t !== b.t) [a, b] = same(a, b);
		if (a.t !== b.t) err(`both values of '?:' must have one type`);
		return E(`(${q.s} ? ${a.s} : ${b.s})`, a.t, { n: a.n, c: q.c && a.c && b.c });
	}
	function assign() {
		const a = ternary(), op = peek().v;
		if (peek().k !== 'op' || !/^([-+*\/%&|^]|<<|>>)?=$/.test(op)) return a;
		p++;
		if (!a.l) err(`'${a.s}' cannot be written`);
		let b = assign();
		if (op === '=') { if (!fits(b, a.t, a.n)) err(`value of type ${b.t} cannot be assigned to ${a.t}`); return E(`${a.s} = ${conv(b, a.t)}`, a.t, { asn: 1 }); }
		if (/^[-+*\/]=$/.test(op)) {
			const [x, y, t] = arith(op[0], a, b);
			if (t !== a.t) { if (base(a.t) === 'int' && base(t) === 'float') err(`value of type ${t} cannot be assigned to ${a.t}`); err(`operands of '${op}' do not fit`); }
			if (x.s !== a.s) err(`operands of '${op}' do not fit`);
			b = y;
		}
		return E(`${a.s} ${op} ${b.s}`, a.t, { asn: 1 });
	}
	function expr() {
		let e = assign();
		while (eat(',')) { const b = assign(); e = E(`${e.s}, ${b.s}`, b.t); }
		return e;
	}

	// Declarations
	const QUAL = new Set('const attribute varying uniform in out inout centroid flat smooth noperspective invariant lowp mediump highp precise'.split(' '));
	function qualifiers() {
		const q = { has: new Set(), layout: '' };
		for (;;) {
			const t = peek().v;
			if (t === 'layout' && peek(1).v === '(') { p += 2; const l = []; while (!is(')')) l.push(tok[p++]?.v ?? err('layout: ) missing')); p++; q.layout = l.join(' '); }
			else if (peek().k === 'id' && QUAL.has(t) && !(t === 'precise')) { q.has.add(t); p++; } else return q;
		}
	}
	function fields() {
		const f = [];
		while (!eat('}')) {
			qualifiers(); const t = type();
			do { const n = name(); let c = t.n; if (eat('[')) { c = constant(); need(']'); } f.push({ name: n, t: t.t, n: c }); } while (eat(','));
			need(';');
		}
		return f;
	}
	const field = m => `${esType(m.t)} ${rename(m.name)}${m.n ? `[${m.n}]` : ''};`;
	function type() {
		if (eat('struct')) {
			const n = is('{') ? `wgeAnon${structs.size}` : name(); need('{');
			const f = fields(), out = n.startsWith('wgeAnon') ? n : rename(n);
			structs.set(n, { out, fields: f });
			const text = `struct ${out} { ${f.map(field).join(' ')} };`;
			if (scopes.length === 1) globals.push(text); else cur.pre = (cur.pre || '') + text;
			return { t: n, struct: text };
		}
		const n = name();
		if (!isType(n)) { p--; err(`syntax error, unexpected '${n}', expecting a type`); }
		if (STRUCTS[n]) struct(n);
		let c;
		if (is('[')) { p++; c = is(']') ? 0 : constant(); need(']'); }
		return { t: canon(n), n: c };
	}
	/** One declaration after its type; returns the text for a local one. */
	function declarators(q, t) {
		const local = scopes.length > 1, parts = [];
		const kind = q.has.has('uniform') ? 'uniform' : q.has.has('attribute') || (vs && !local && q.has.has('in')) ? 'attribute' : q.has.has('varying') || (!local && ((vs && q.has.has('out')) || (!vs && q.has.has('in')))) ? 'varying' : !local && !vs && q.has.has('out') ? 'fragout' : 'var';
		const isConst = q.has.has('const');
		do {
			const at = line(), n = name(); let c = t.n;
			if (eat('[')) { c = is(']') ? 0 : constant(); need(']'); }
			if (n.startsWith('gl_')) {         // a built-in array declared again with its size
				if (n === 'gl_TexCoord' && c) texCoords = Math.max(texCoords, c);
				if (eat('=')) assign();
				continue;
			}
			let init;
			if (eat('=')) {
				init = is('{') ? list(t.t) : assign();
				if (c === 0) c = init.n;
				if (!fits(init, t.t, c)) throw new GlslError(at, `initializer of type ${init.t} cannot be assigned to ${t.t}`);
			}
			if (scopes.at(-1).has(n) && local) throw new GlslError(at, `'${n}' redeclared`);
			const s = { name: n, out: rename(n), t: t.t, n: c, l: kind === 'var' && !isConst || (kind === 'varying' && vs) || kind === 'fragout', c: isConst && init?.c, val: isConst ? init?.val : undefined };
			// Names of locals may hide functions and other names; ES 3.00 lets them too.
			const arr = c !== undefined ? `[${c || ''}]` : '';
			const start = init ? conv(init, t.t) : null;
			if (kind === 'uniform') {
				const old = uniforms.find(u => u.name === n);
				if (!old) { s.init = init?.val; s.layout = q.layout; uniforms.push(s); globals.push(`uniform ${esType(t.t)} ${s.out}${arr};`); } else { scopes[0].set(n, old); continue; }
			} else if (kind === 'attribute') {
				const loc = /location = (\d+)/.exec(q.layout); s.location = loc ? +loc[1] : undefined; attributes.push(s);
				if (base(t.t) === 'float' && !MAT[t.t] && dims(t.t) >= 3 && !c) { s.swap = attributes.length - 1; globals.push(`in ${esType(t.t)} wgeA_${s.out};\n${esType(t.t)} ${s.out};`); s.real = 'wgeA_' + s.out; }
				else { globals.push(`in ${esType(t.t)} ${s.out}${arr};`); s.real = s.out; }
			} else if (kind === 'varying') {
				const flat = q.has.has('flat') || ['int', 'uint'].includes(base(t.t));
				s.vary = true; s.flat = flat; varyings.set(s.out, { t: t.t, n: c, flat, es: esType(t.t) });
				globals.push(`${vs && q.has.has('invariant') ? 'invariant ' : ''}${flat ? 'flat ' : ''}${q.has.has('centroid') ? 'centroid ' : ''}${vs ? 'out' : 'in'} ${esType(t.t)} ${s.out}${arr};`);
			} else if (kind === 'fragout') { const loc = /location = (\d+)/.exec(q.layout); s.location = loc ? +loc[1] : undefined; outs.push(s); globals.push(`WGE_OUT_${s.out} out ${esType(t.t)} ${s.out}${arr};`); }
			else if (local) {
				parts.push(`${s.out}${arr}${init ? ` = ${start}` : ''}`);
			} else if (init && !init.c) { globals.push(`${esType(t.t)} ${s.out}${arr};`); lateInit.push(`${s.out} = ${start};`); s.l = 1; }
			else globals.push(`${isConst ? 'const ' : ''}${esType(t.t)} ${s.out}${arr}${init ? ` = ${start}` : ''};`);
			scopes.at(-1).set(n, s);
		} while (eat(','));
		need(';');
		return parts.length ? `${isConst ? 'const ' : ''}${esType(t.t)} ${parts.join(', ')};` : '';
	}
	function list(t) { const a = []; need('{'); while (!is('}')) { a.push(assign()); if (!eat(',')) break; } need('}'); return E(`${esType(t)}[${a.length}](${a.map(e => conv(e, t)).join(', ')})`, t, { n: a.length, c: a.every(e => e.c) }); }

	const startsDecl = () => {
		const t = peek(); if (t.k !== 'id') return false;
		if (QUAL.has(t.v) || t.v === 'struct' || (t.v === 'layout' && peek(1).v === '(')) return true;
		return !find(t.v) && !!isType(t.v) && (peek(1).k === 'id' || (peek(1).v === '[' && (peek(2).v === ']' ? peek(3).k === 'id' : peek(4).k === 'id' && peek(3).v === ']')));
	};
	function statement(fresh = true) {
		if (is('{')) { p++; if (fresh) scopes.push(new Map()); const b = []; while (!eat('}')) { if (peek() === END) err("syntax error, unexpected end, expecting '}'"); b.push(statement()); } if (fresh) scopes.pop(); return `{\n${b.join('\n')}\n}`; }
		if (eat(';')) return ';';
		if (startsDecl()) {
			if (is('precision')) { while (!eat(';')) p++; return ''; }
			const q = qualifiers(), t = type(); if (eat(';')) return '';
			return declarators(q, t);
		}
		const t = peek().v;
		if (peek().k === 'id' && !find(t)) switch (t) {
			case 'if': { p++; need('('); const c = expr(); need(')'); if (c.t !== 'bool') err('if needs a bool'); const a = scoped(); return eat('else') ? `if (${c.s}) ${a} else ${scoped()}` : `if (${c.s}) ${a}`; }
			case 'for': {
				p++; need('('); scopes.push(new Map());
				const a = is(';') ? (p++, ';') : statement(); const c = is(';') ? '' : condition(); need(';'); const i = is(')') ? '' : expr().s; need(')');
				const b = statement(false); scopes.pop(); return `for (${a} ${c}; ${i}) ${b}`;
			}
			case 'while': { p++; need('('); scopes.push(new Map()); const c = condition(); need(')'); const b = statement(false); scopes.pop(); return `while (${c}) ${b}`; }
			case 'do': { p++; const b = scoped(); need('while'); need('('); const c = expr(); need(')'); need(';'); return `do ${b} while (${c.s});`; }
			case 'return': { p++; if (eat(';')) { if (cur.t !== 'void') err('return without a value'); return 'return;'; } const e = expr(); need(';'); if (!fits(e, cur.t, cur.n)) err(`return of ${e.t} in a function of type ${cur.t}`); return `return ${conv(e, cur.t)};`; }
			case 'break': case 'continue': p++; need(';'); return t + ';';
			case 'discard': p++; need(';'); if (vs) err('discard in a vertex shader'); return 'discard;';
			case 'switch': { p++; need('('); const e = expr(); need(')'); return `switch (${e.s}) ${statement()}`; }
			case 'case': { p++; const e = expr(); need(':'); return `case ${e.s}:`; }
			case 'default': p++; need(':'); return 'default:';
			case 'precision': while (!eat(';')) p++; return '';
		}
		const e = expr(); need(';'); return e.s + ';';
	}
	const scoped = () => { scopes.push(new Map()); const s = statement(false); scopes.pop(); return s.startsWith('{') ? s : `{ ${s} }`; };
	function condition() {
		if (!startsDecl()) return expr().s;
		const t = type(), n = name(); need('='); const e = assign(); scopes.at(-1).set(n, { name: n, out: rename(n), t: t.t, l: 1 }); return `${esType(t.t)} ${rename(n)} = ${conv(e, t.t)}`;
	}

	// The file
	while (p < tok.length) {
		if (eat(';')) continue;
		if (is('precision')) { while (!eat(';')) p++; continue; }
		const q = qualifiers();
		if (q.has.has('invariant') && peek().k === 'id' && !isType(peek().v)) { do { const n = name(); if (vs) used.add(n === 'gl_Position' ? 'invariant' : ''); } while (eat(',')); need(';'); continue; }
		if (eat(';')) continue;
		if (q.has.has('uniform') && peek().k === 'id' && !isType(peek().v) && peek(1).v === '{') {
			const n = name(); need('{'); const f = fields(); let inst, c;
			if (!is(';')) { inst = name(); if (eat('[')) { c = constant(); need(']'); } } need(';');
			const layout = /std140/.test(q.layout) ? 'layout(std140) ' : /shared/.test(q.layout) ? 'layout(shared) ' : 'layout(std140) ';
			globals.push(`${layout}uniform ${rename(n)} { ${f.map(field).join(' ')} }${inst ? ' ' + rename(inst) : ''}${c ? `[${c}]` : ''};`);
			const b = { name: n, out: rename(n), n: c }; blocks.push(b);
			if (inst) { structs.set('block ' + n, { out: rename(n), fields: f }); scopes[0].set(inst, { name: inst, out: rename(inst), t: 'block ' + n, n: c, block: b }); }
			else for (const m of f) scopes[0].set(m.name, { name: m.name, out: rename(m.name), t: m.t, n: m.n, block: b });
			continue;
		}
		const t = type();
		if (eat(';')) continue;
		if (peek().k === 'id' && peek(1).v === '(') {
			const n = name(), a = []; need('(');
			if (is('void') && peek(1).v === ')') p++;
			while (!is(')')) {
				const pq = qualifiers(), pt = type(); let pn = peek().k === 'id' ? name() : '', c = pt.n; if (eat('[')) { c = constant(); need(']'); }
				a.push({ name: pn, t: pt.t, n: c, q: pq.has.has('inout') ? 'inout' : pq.has.has('out') ? 'out' : 'in', cq: pq.has.has('const') }); if (!eat(',')) break;
			}
			need(')');
			const list = funcs.get(n) || funcs.set(n, []).get(n);
			let f = list.find(f => f.a.length === a.length && f.a.every((x, i) => x.t === a[i].t && (x.n ?? -1) === (a[i].n ?? -1)));
			if (!f) { f = { name: n, t: t.t, n: t.n, a, uses: new Set(), calls: new Set(), out: n === 'main' ? 'wge_main' : FN[n] || TEX[n] || REL.has(n) || TAKEN.has(n) || find(n) ? `u_${n}_w` : rename(n) }; list.push(f); }
			const head = `${esType(t.t)}${t.n ? `[${t.n}]` : ''} ${f.out}(${a.map((x, i) => `${x.cq ? 'const ' : ''}${x.q === 'in' ? '' : x.q + ' '}${esType(x.t)} ${x.name ? rename(x.name) : 'wge_p' + i}${x.n ? `[${x.n}]` : ''}`).join(', ')})`;
			if (eat(';')) { globals.push(head + ';'); continue; }
			if (f.body) err(`function '${n}' defined twice`);
			f.body = true; f.a = a; cur = f;
			scopes.push(new Map(a.filter(x => x.name).map(x => [x.name, { name: x.name, out: rename(x.name), t: x.t, n: x.n, l: !x.cq }])));
			if (!is('{')) err(`syntax error, unexpected '${peek().v}', expecting '{'`);
			const body = statement(false); scopes.pop(); cur = null;
			globals.push(`${head} ${body}`); if (f.pre) globals.splice(-1, 0, f.pre);
			continue;
		}
		declarators(q, t);
	}
	const main = funcs.get('main')?.find(f => f.body);

	// What main reaches is "active"; the rest is not reported.
	const active = new Set(), seen = new Set(), walk = f => { if (seen.has(f)) return; seen.add(f); f.uses.forEach(s => active.add(s)); f.calls.forEach(walk); };
	if (main) walk(main);
	for (const l of lateInit) for (const u of uniforms) if (l.includes(u.out)) active.add(u);
	if (texCoords) used.add('texcoord');
	const reads = new Set([...varyings].filter(([n]) => [...active].some(s => s.vary && s.out === n)).map(([n]) => n));
	return { stage, version, text: globals.join('\n'), used, uniforms: uniforms.map(u => ({ ...u, active: active.has(u) || u.builtin })), attributes: attributes.map(a => ({ ...a, active: active.has(a) })), varyings, reads, blocks, outs, lateInit, helpers,
		texCoords, fragData, hasMain: !!main, structs, inputs: VS_IN };
}

/** All places of a uniform: structures and arrays of structures taken apart. */
export function flatten(u, structs) {
	const r = [];
	const walk = (name, out, t, n) => {
		const s = structs.get(t);
		if (s) for (let i = 0; i < (n || 1); i++) for (const f of s.fields) walk(`${name}${n ? `[${i}]` : ''}.${f.name}`, `${out}${n ? `[${i}]` : ''}.${TAKEN.has(f.name) ? 'u_' + f.name + '_w' : f.name}`, f.t, f.n);
		else r.push({ name: n ? name + '[0]' : name, out: n ? out + '[0]' : out, t, type: GLTYPE[t], size: n || 1, array: !!n });
	};
	walk(u.name, u.out, u.t, u.n);
	return r;
}
export { MAT, VEC, base, dims, GLTYPE, VARY };

const HELP = {
	sh: 'vec4 wge_sh(float x) { return vec4(x, x, x, 1.0); }',
	sh1: 'vec3 wge_s1(vec3 c) { return vec3(c.x, 0.5, c.z); }\nvec3 wge_p1(vec4 c) { return vec3(c.x / c.w, 0.5, c.z / c.w); }',
	rect: 'vec2 wge_r(sampler2D s, vec2 c) { return c / vec2(textureSize(s, 0)); }\nvec2 wge_rp3(sampler2D s, vec3 c) { return c.xy / c.z / vec2(textureSize(s, 0)); }\nvec2 wge_rp4(sampler2D s, vec4 c) { return c.xy / c.w / vec2(textureSize(s, 0)); }',
	rects: 'vec3 wge_rs(sampler2DShadow s, vec3 c) { return vec3(c.xy / vec2(textureSize(s, 0)), c.z); }\nvec3 wge_rsp(sampler2DShadow s, vec4 c) { return vec3(c.xy / c.w / vec2(textureSize(s, 0)), c.z / c.w); }',
	range: 'uniform vec2 wge_depthRange;\nwgeS_DepthRangeParameters wge_range() { return wgeS_DepthRangeParameters(wge_depthRange.x, wge_depthRange.y, wge_depthRange.y - wge_depthRange.x); }',
};
const HEAD = `precision highp float;\nprecision highp int;\nprecision highp sampler2D;\nprecision highp sampler3D;\nprecision highp samplerCube;\nprecision highp sampler2DShadow;\nprecision highp samplerCubeShadow;\nprecision highp sampler2DArray;\nprecision highp sampler2DArrayShadow;\n`;

export const SRGB = 'vec4 wge_enc(vec4 c) { vec3 x = clamp(c.rgb, 0.0, 1.0); return vec4(mix(x * 12.92, 1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), x)), c.a); }\nvec4 wge_dec(vec4 c) { vec3 x = clamp(c.rgb, 0.0, 1.0); return vec4(mix(x / 12.92, pow((x + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), x)), c.a); }\n';
/** The two finished texts of a program. `key` holds what the state at the draw decides:
 * { alpha: compare function or 0, bgra, clip: mask of planes, out: 'd' or 'e', the colour has to be decoded or encoded before it is written, buffers, conv: { sampler's name: 'enc' | 'dec' } }. */
export function finish(v, f, key, fragBind) {
	const def = [], tc = Math.max(v.texCoords, f.texCoords), clip = key.clip | 0;
	if (key.bgra) def.push('#define WGE_BGRA 1');
	const inter = new Set([...v.used, ...f.used].filter(u => u.startsWith('v ')));
	const conv = s => { let t = '', any = false; for (const u of s.uniforms) if (u.t.includes('sampler') && !u.n) { const c = key.conv?.[u.out]; any ||= !!c; t += `#define WGE_S_${u.out}(x) ${c ? `wge_${c}(x)` : '(x)'}\n`; } return (any || (key.out && s === f) ? SRGB : '') + t; };
	const vary = dir => [...inter].map(u => { const n = u.slice(2); return `${dir} ${VARY[n]} wgeV_${n.slice(3)};`; }).join('\n') + (tc ? `\n${dir} vec4 wgeV_TexCoord[${tc}];` : '');
	const help = s => [...s.helpers].map(h => HELP[h]).join('\n');
	// Clip planes: distances go to the fragment shader, which throws the outside away.
	const nclip = clip ? 32 - Math.clz32(clip) : 0;
	let vt = '#version 300 es\n' + def.join('\n') + '\n' + HEAD + [...v.used].filter(u => u.startsWith('in ')).map(u => { const n = u.slice(3); return `in ${v.inputs[n][0]} wgeA_${n.slice(3)};`; }).join('\n') + '\n' + vary('out') + '\n';
	if (v.used.has('invariant')) vt += 'invariant gl_Position;\n';
	if (v.used.has('clipvertex')) vt += 'vec4 wge_ClipVertex;\n';
	if (v.used.has('clipdistance')) vt += 'float wge_ClipDistance[8];\n';
	if (clip) vt += `uniform vec4 wge_plane[${nclip}];\nout float wgeV_clip[${nclip}];\n`;
	if (!v.used.has('pointsize')) vt += 'uniform float wge_pointSize;\n';
	// A varying that only the fragment shader has would stop the link; desktop drivers give it any value.
	for (const n of f.reads) if (!v.varyings.has(n)) { const x = f.varyings.get(n); vt += `${x.flat ? 'flat ' : ''}out ${x.es} ${n}${x.n ? `[${x.n}]` : ''};\n`; }
	vt += conv(v) + help(v) + '\n' + v.text + '\n';
	if (key.bgra) vt += 'uniform int wge_bgra;\n';
	vt += 'void main() {\n' + v.lateInit.join('\n');
	for (const a of v.attributes) if (a.swap !== undefined) vt += !key.bgra ? `${a.out} = ${a.real};\n` : `${a.out} = (wge_bgra & ${1 << a.swap}) != 0 ? ${a.real}.zyx${VEC[a.t][1] === 4 ? 'w' : ''} : ${a.real};\n`;
	vt += 'wge_main();\n';
	if (clip) for (let i = 0; i < nclip; i++) vt += v.used.has('clipdistance') ? `wgeV_clip[${i}] = wge_ClipDistance[${i}];\n` : `wgeV_clip[${i}] = dot(wge_plane[${i}], ${v.used.has('clipvertex') ? 'wge_ClipVertex' : 'gl_Position'});\n`;
	if (!v.used.has('pointsize')) vt += 'gl_PointSize = wge_pointSize;\n';
	vt += '}\n';

	const n = f.used.has('fragcolor') ? Math.max(1, key.buffers | 0) : f.fragData; let text = f.text;
	for (const [i, o] of f.outs.entries()) text = text.replace(`WGE_OUT_${o.out} `, `layout(location = ${fragBind?.get(o.name) ?? o.location ?? i}) `);
	let ft = '#version 300 es\n' + def.join('\n') + '\n' + HEAD + vary('in') + '\n';
	if (f.fragData) { ft += `vec4 wge_Frag[${f.fragData}];\n`; for (let i = 0; i < n; i++) ft += `layout(location = ${i}) out vec4 wge_out${i};\n`; }
	if (clip) ft += `in float wgeV_clip[${nclip}];\n`;
	if (key.alpha) ft += 'uniform float wge_alphaRef;\n';
	ft += conv(f) + help(f) + '\n' + text + '\nvoid main() {\n' + f.lateInit.join('\n');
	if (clip) { const c = []; for (let i = 0; i < nclip; i++) if (clip >> i & 1) c.push(`wgeV_clip[${i}] < 0.0`); ft += `if (${c.join(' || ')}) discard;\n`; }
	ft += 'wge_main();\n';
	const color = f.fragData ? 'wge_Frag[0]' : f.outs[0]?.out;
	if (key.alpha && color) { const op = { 0x201: '<', 0x202: '==', 0x203: '<=', 0x204: '>', 0x205: '!=', 0x206: '>=' }[key.alpha]; ft += op ? `if (!(${color}.a ${op} wge_alphaRef)) discard;\n` : 'discard;\n'; }
	if (key.out && color) { const c = key.out === 'd' ? 'wge_dec' : 'wge_enc'; if (f.fragData) for (let i = 0; i < f.fragData; i++) ft += `wge_Frag[${i}] = ${c}(wge_Frag[${i}]);\n`; else ft += `${color} = ${c}(${color});\n`; }
	if (f.fragData) for (let i = 0; i < n; i++) ft += `wge_out${i} = wge_Frag[${f.used.has('fragcolor') ? 0 : i}];\n`;
	return [vt, ft + '}\n'];
}
