// Plays the sound ring of the shared piece (signed 16 bit, 1 or 2 channels). Runs on the browser's sound thread, so a slow page does not make gaps.
const HEAD = 64, TAIL = 65, RATE = 66, CH = 67, OFF = 7, SIZE = 8;
registerProcessor('wge-sound', class extends AudioWorkletProcessor {
	constructor({ processorOptions: o }) {
		super(); this.w = new Int32Array(o.buffer, o.offset, 128); this.at = (o.offset + this.w[OFF]) >> 1; this.s = new Int16Array(o.buffer); this.tap = o.tap; this.playing = false; this.pos = 0; this.last = [0, 0]; this.n = 0;
		this.stats = { frames: 0, gaps: 0, missing: 0, least: 1e9 }; this.port.onmessage = () => { this.port.postMessage({ stats: { ...this.stats } }); this.stats.least = 1e9; };
	}
	process(_, [out]) {
		const w = this.w, rate = w[RATE], ch = w[CH] || 2, L = out[0], R = out[1] || L, n = L.length, mask = (w[SIZE] >> 1) - 1;
		const head = Atomics.load(w, HEAD) >>> 0; let tail = Atomics.load(w, TAIL) >>> 0;
		if (!rate) { this.playing = false; if (tail !== head) Atomics.store(w, TAIL, head | 0); this.pos = 0; return this.fade(L, R); }
		const step = rate / sampleRate, there = (head - tail >>> 0) / (2 * ch) | 0;       // frames in the ring
		// Start with a small stock, so that one late block does not tear the sound.
		if (!this.playing) { if (there < rate * 0.03) return this.fade(L, R); this.playing = true; }
		const need = Math.ceil(this.pos + n * step) + 1; this.stats.least = Math.min(this.stats.least, there);
		if (there < need) { this.playing = false; this.stats.gaps++; this.stats.missing += n; return this.fade(L, R); }
		const s = this.s, base = this.at, t = tail >>> 1; let p = this.pos;
		for (let i = 0; i < n; i++, p += step) {
			const k = Math.floor(p), f = p - k, a = t + k * ch, b = a + ch;
			L[i] = (s[base + (a & mask)] * (1 - f) + s[base + (b & mask)] * f) / 32768; if (R !== L) R[i] = ch === 2 ? (s[base + (a + 1 & mask)] * (1 - f) + s[base + (b + 1 & mask)] * f) / 32768 : L[i];
		}
		const used = Math.floor(p); this.pos = p - used; this.last = [L[n - 1], R[n - 1]]; this.stats.frames += n;
		Atomics.store(w, TAIL, tail + used * 2 * ch | 0); Atomics.notify(w, TAIL);
		if (this.tap) this.port.postMessage({ tap: L.slice() });
		return true;
	}
	/** Silence, reached without a click. */
	fade(L, R) { let [a, b] = this.last; for (let i = 0; i < L.length; i++) { L[i] = a *= 0.97; if (R !== L) R[i] = b *= 0.97; } this.last = [Math.abs(a) < 1e-4 ? 0 : a, Math.abs(b) < 1e-4 ? 0 : b]; return true; }
});
