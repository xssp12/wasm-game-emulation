// Layout of the shared piece (docs/protocol.md). The page calls initShared once, before the first guest opens the device.
export const SIZE = 0x2100000;
export const H = { MAGIC: 0, VERSION: 1, SIZE: 2, RING: 3, RING_SIZE: 4, INPUT: 5, INPUT_N: 6, SOUND: 7, SOUND_SIZE: 8, ANSWER: 9, ANSWER_SIZE: 10, READY: 11,
	QUERY: 12, QUERY_N: 13, HEAD: 16, GUEST_SLEEPS: 17, TAIL: 32, PLAYER_SLEEPS: 33, ANSWERED: 34, ANSWER_LEN: 35, SHOWN: 36, IN_HEAD: 48, IN_TAIL: 49,
	SND_HEAD: 64, SND_TAIL: 65, SND_RATE: 66, SND_CH: 67, WIDTH: 80, HEIGHT: 81, LOCK: 82, POINTER: 83, CAPS: 256 };
export const CAP = { TEX_SIZE: 0, TEX_3D: 1, CUBE: 2, UNITS: 3, VUNITS: 4, ALL_UNITS: 5, VUNIFORMS: 6, FUNIFORMS: 7, VARYINGS: 8, ATTRIBS: 9, SAMPLES: 10, COLOR_ATT: 11,
	DRAW_BUFFERS: 12, ANISO: 13, FLAGS: 14, RB_SIZE: 15, UBO_SIZE: 16, UBO_BINDINGS: 17, LAYERS: 18 };

export function initShared(buffer, offset = 0, size = SIZE) {
	if (size < SIZE || offset & 4095) throw new Error('the graphics piece must have 0x2100000 bytes and start on a page');
	const w = new Int32Array(buffer, offset, 1024);
	w.fill(0);
	w[H.VERSION] = 1; w[H.SIZE] = SIZE;
	w[H.RING] = 0x100000; w[H.RING_SIZE] = 0x2000000;
	w[H.INPUT] = 0x1000; w[H.INPUT_N] = 1024;
	w[H.QUERY] = 0x9000; w[H.QUERY_N] = 2048;
	w[H.SOUND] = 0x10000; w[H.SOUND_SIZE] = 0x10000;
	w[H.ANSWER] = 0x20000; w[H.ANSWER_SIZE] = 0xe0000;
	w[H.POINTER] = 1;
	new Uint8Array(buffer, offset + 0x9000, 0x4000).fill(0);
	Atomics.store(w, H.MAGIC, 0x31454757);
	return w;
}

/** Writes one entry into the input ring; false = the guest does not read, the entry is dropped. */
export function sendInput(w, kind, a = 0, b = 0, c = 0, d = 0) {
	const head = Atomics.load(w, H.IN_HEAD), n = w[H.INPUT_N];
	if (((head - Atomics.load(w, H.IN_TAIL)) >>> 0) >= n) return false;
	const at = (w[H.INPUT] >> 2) + (head & (n - 1)) * 8;
	w[at] = kind; w[at + 1] = performance.now() | 0; w[at + 2] = a; w[at + 3] = b; w[at + 4] = c; w[at + 5] = d; w[at + 6] = 0; w[at + 7] = 0;
	Atomics.store(w, H.IN_HEAD, (head + 1) | 0);
	return true;
}

/** What a device's browser has beyond WebGL 2, to test without the device (?only=ipad, ?only=bare). ipad: what Safari 27 on a recent iPad has. bare: nothing but half floats as targets. */
export const LISTS = {
	ipad: ['WEBGL_compressed_texture_s3tc', 'WEBGL_compressed_texture_s3tc_srgb', 'EXT_texture_compression_bptc', 'WEBGL_compressed_texture_astc', 'EXT_texture_norm16', 'EXT_color_buffer_float', 'OES_texture_float_linear', 'OES_draw_buffers_indexed', 'WEBGL_clip_cull_distance', 'WEBGL_provoking_vertex', 'WEBGL_polygon_mode', 'WEBGL_multi_draw'],
	bare: ['EXT_color_buffer_half_float'],
};

/** WebKit's stacks do not contain the message. */
export const told = e => { const s = String(e?.stack || ''), m = `${e?.name || 'Error'}: ${e?.message ?? e}`; return s.includes(e?.message ?? '\0') ? s : `${m}\n${s}`; };
