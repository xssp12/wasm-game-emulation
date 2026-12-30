// The Worker of one guest thread, for Node and for a page. In a page its orders and answers go over the Worker itself, or over a port that comes
// with the first message (when the page had to start it for the kernel's Worker). A successor (relay.mjs) gets a second order: what to compile.
import {mark} from '../web/steps.mjs';
const node = typeof process !== 'undefined' && !!process.versions?.node;
const text = error => { const m = String(error?.message || error || 'an error without a text'), s = String(error?.stack ?? ''); return s.includes(m) ? s : s ? m + '\n' + s : m; };
const run = async ({spec, modules, options, successor}, post, wanted, end) => {
  const close = options.stay ? () => {} : end;      // kernel-worker.mjs, refused()
  try {
    const {GuestThread} = await import('../kernel/run/thread.mjs');
    const thread = new GuestThread(spec, modules, {post, now: () => performance.now(), clockOffsetMs: spec.timeOrigin - performance.timeOrigin, ...options, successor: !!successor});
    if (successor) {
      const {bits, list} = await wanted, ms = thread.succeed(successor, bits, list);
      if (ms === null) { post({op: 'exit', stats: null}); close(); return; }
      post({op: 'taken', ms, bytes: thread.numbers().engines[0].bytes, regions: list.length, spread: options.spread ? thread.spread() : null});
    }
    if (thread.run() === 'over') post({op: 'exit', stats: thread.numbers()});
  } catch (error) { post({op: 'error', message: String(error?.message || text(error)), stack: text(error)}); post({op: 'exit', stats: null}); }
  close();
};
let list; const wanted = new Promise(ok => { list = ok; });
if (node) { const {parentPort, workerData} = await import('node:worker_threads'); parentPort.on('message', list); run(workerData, m => parentPort.postMessage(m), wanted, () => parentPort.close()); }
else {
  const first = data => { const to = data.port ?? globalThis; if (data.port) data.port.onmessage = e => list(e.data); mark('thread ' + data.spec.tid + ': its Worker runs'); run(data, m => to.postMessage(m), wanted, () => setTimeout(() => close(), 50)); };      // later: what was posted last still has to leave
  onmessage = ({data}) => { data.spec ? first(data) : list(data); };
  postMessage({op: 'here'});                                                                       // the one who started this Worker sees that it runs
}
