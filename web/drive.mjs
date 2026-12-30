// For tests and for making pictures: presses keys, takes pictures and films by a list of steps, then reports.
// index.html?drive=[[seconds, "key", "Enter"], [seconds, "down", "ArrowUp"], [seconds, "up", "ArrowUp"], [seconds, "picture", "name"], [seconds, "film", "name", length]]
const canvas = document.getElementById('screen'), {key, stats} = globalThis.emulator, send = (name, blob) => fetch('/file?name=' + encodeURIComponent(name), {method: 'POST', body: blob});
const wait = ms => new Promise(done => setTimeout(done, ms)), started = performance.now(); stats.steps = [];
for (const [at, what, name, length] of JSON.parse(new URLSearchParams(location.search).get('drive'))) {
  const left = 1000 * at - (performance.now() - started); if (left > 0) await wait(left);
  stats.steps.push([Math.round(performance.now() - started), what, name, stats.pictures]);
  if (what === 'press') canvas.dispatchEvent(new KeyboardEvent(length, {code: name, key: name, bubbles: true, cancelable: true}));
  else if (what === 'key') { key(name, true); await wait(90); key(name, false); await wait(60); }
  else if (what === 'down' || what === 'up') key(name, what === 'down');
  else if (what === 'picture') { const copy = Object.assign(document.createElement('canvas'), {width: canvas.width, height: canvas.height}); copy.getContext('2d').drawImage(canvas, 0, 0); await send(name + '.png', await new Promise(done => copy.toBlob(done, 'image/png'))); }
  else if (what === 'film') {
    const recorder = new MediaRecorder(canvas.captureStream(35), {mimeType: ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t)), videoBitsPerSecond: 4e6}), parts = [];
    recorder.ondataavailable = e => parts.push(e.data); recorder.onstop = () => { stats.film = send(name + '.webm', new Blob(parts, {type: 'video/webm'})); };
    recorder.start(1000); setTimeout(() => recorder.stop(), 1000 * length);
  }
}
await wait(300); await stats.film; delete stats.film;
globalThis.emulator.report();
