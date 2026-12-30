// One emulated computer in a page: starts the kernel's Worker, and the guest threads' Workers where the browser does not let a Worker start one.
//   const m = machine({text, progress, reading, loaded, picture, graphics, numbers, room, store, saved, end});  each is called with what happened
//   m.start(program)   {files, folder, args, cwd, env, screen, warm, room, store, keep, name}
import {mark, marked} from './steps.mjs';
export function machine(on) {
  const kernel = new Worker(marked(new URL('./kernel-worker.mjs', import.meta.url)), {type: 'module'}), threads = new Map(); let over = false;
  const end = what => { if (!over) { over = true; on.end?.(what); } };
  kernel.onmessage = ({data}) => {
    if (data.op === 'thread') {
      mark('thread ' + data.tid + ': the page starts its Worker'); const file = marked(new URL('../host/thread-worker.mjs', import.meta.url)), w = new Worker(file, {type: 'module'}); threads.set(data.key, w);
      w.onerror = e => kernel.postMessage({op: 'thread failed', key: data.key, text: String(e.message || `the Worker ${file.pathname} did not start`)}); w.postMessage(data.first, [data.first.port]);
    } else if (data.op === 'end thread') { threads.get(data.key)?.terminate(); threads.delete(data.key); }
    else if (data.op === 'end') end(data); else on[data.op]?.(data);
  };
  const beat = () => kernel.postMessage({op: 'beat', hidden: document.hidden}); setInterval(beat, 1000); document.addEventListener('visibilitychange', beat);      // watch.mjs
  kernel.onerror = e => end({error: String(e.message || 'the kernel\'s Worker (kernel-worker.mjs) did not start')});
  return {start: program => kernel.postMessage({op: 'start', ...program}), key: (code, down) => kernel.postMessage({op: 'key', code, value: down ? 1 : 0}), file: path => kernel.postMessage({op: 'file', path}), save: () => kernel.postMessage({op: 'save'}), stored: name => kernel.postMessage({op: 'stored', name}), forget: name => kernel.postMessage({op: 'forget', name})};
}
