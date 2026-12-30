// The page's side of the sound: browsers allow it only after the user has touched the page, so call this at once and it starts with the first key, click or touch.
const HEAD = 64, TAIL = 65, RATE = 66, CHANNELS = 67;
export function listenTo(buffer, offset = 0, { tap = null } = {}) {
	const w = new Int32Array(buffer, offset, 128), sound = { context: null, node: null, thrown: 0, stats: () => new Promise(ok => { if (!sound.node) return ok(null); waiting.push(ok); sound.node.port.postMessage(0); }) }, waiting = []; let busy = false, asked = 0;
	const running = () => sound.context?.state === 'running';
	const start = async byTouch => {
		if (sound.context) {
			if (running()) return; const c = sound.context; c.resume().catch(() => {});
			// iOS may leave a sound "interrupted" for good: after two touches without effect a new one is made
			if (byTouch) { if (++asked < 3) return; asked = 0; sound.context = sound.node = null; c.close().catch(() => {}); } else return;
		}
		if (busy || !w[RATE]) return; busy = true;
		try {
			// The program's own rate: then the browser does the conversion, better than we could.
			let c; try { c = new AudioContext({ sampleRate: w[RATE], latencyHint: 'interactive' }); } catch { c = new AudioContext(); }
			sound.context = c; c.onstatechange = () => { if (running()) asked = 0; }; await c.audioWorklet.addModule(new URL('./sound-worklet.js', import.meta.url)); const n = sound.node = new AudioWorkletNode(c, 'wge-sound', { numberOfInputs: 0, outputChannelCount: [2], processorOptions: { buffer, offset, tap: !!tap } });
			n.port.onmessage = ({ data }) => { if (data.stats) waiting.shift()?.(data.stats); else tap?.(data.tap); }; n.connect(c.destination); c.resume().catch(() => {});
		} catch (e) { console.log('sound: ' + e); } finally { busy = false; }
	};
	let touched = false; const first = () => { touched = true; start(true); }; for (const e of ['pointerup', 'keydown', 'touchend']) addEventListener(e, first, { capture: true });
	setInterval(() => { if (touched && !sound.context) start(); }, 250);       // the program opens its sound later than the first touch
	// iOS stops the sound when the page goes into the background, or when another program plays.
	const back = () => { if (!document.hidden && touched) start(); }; document.addEventListener('visibilitychange', back); addEventListener('focus', back); addEventListener('pageshow', back);
	// While nobody plays the sound it is taken at its own pace and thrown away: many programs wait for their sound before they draw on.
	let last = performance.now(), rest = 0;
	setInterval(() => {
		const now = performance.now(), ms = Math.min(200, now - last); last = now; if (running() || !w[RATE]) { rest = 0; return; }
		const frame = 2 * (w[CHANNELS] || 2), tail = Atomics.load(w, TAIL), there = (Atomics.load(w, HEAD) - tail >>> 0) / frame | 0; rest += ms * w[RATE] / 1000; const n = Math.min(there, Math.floor(rest)); rest = n === there ? 0 : rest - n;
		if (n > 0 && Atomics.compareExchange(w, TAIL, tail, tail + n * frame | 0) === tail) { Atomics.notify(w, TAIL); sound.thrown += n; }
	}, 10);
	return sound;
}
