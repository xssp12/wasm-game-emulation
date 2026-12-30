// Does the page's own thread still run? It says so once a second (machine.mjs). When it falls silent although the page is in view, nothing that needs it works
// any more, not even a request to the server; so the kernel's Worker writes down what happened last, straight into a file of this browser's store. The next start
// reads it. Also the last steps of a guest thread's move into a fresh Worker (host/relay.mjs) come by here.
import {mark} from './steps.mjs';
const SILENT = 10000, LAST = 12, NAME = 'last steps', trail = [], began = performance.now(), seconds = () => Math.round((performance.now() - began) / 1000);
let beat = null, silent = 0, handle = null;
/// A step worth knowing when nothing follows it.
export function step(text) { trail.push(`${seconds()} s ${text}`); if (trail.length > LAST) trail.shift(); mark('kernel: ' + text); }
export function heard({hidden}) { beat = {at: performance.now(), hidden}; }
/// Opens the note; gives what the start before has left in it, or null. seen(ms): the thread is back after so long; more(): further numbers for the note.
export async function watch({seen, more}) {
  let before = null;
  try {
    handle = await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('emulator store', {create: true})).getFileHandle(NAME, {create: true})).createSyncAccessHandle();
    const b = new Uint8Array(Math.min(handle.getSize(), 4000)); handle.read(b, {at: 0}); if (b.length) before = new TextDecoder().decode(b); handle.truncate(0); handle.flush();
  } catch { handle = null; }      // another tab has it, or there is no such store: then nothing is noted
  setInterval(() => {
    if (!beat || beat.hidden) return; const quiet = performance.now() - beat.at;
    if (!silent && quiet > SILENT) {
      silent = beat.at; const text = `The page stood still from second ${seconds() - Math.round(quiet / 1000)} on. ${more()} Last steps: ${trail.join('; ') || 'none'}`;
      try { handle?.write(new TextEncoder().encode(text), {at: 0}); handle?.flush(); } catch { /* then not */ }
    } else if (silent && quiet < SILENT / 2) { const ms = beat.at - silent; silent = 0; try { handle?.truncate(0); handle?.flush(); } catch { /* then not */ } seen(ms); }
  }, 1000);
  return before;
}
