// For finding a crash on a real device (?steps=1): every step is with the server before the next one begins, so the last line says where it
// happened. Every file that starts a Worker hands the wish on in the Worker's address.
export const steps = new URLSearchParams(globalThis.location?.search ?? '').has('steps');
export const mark = steps ? text => { try { const x = new XMLHttpRequest(); x.open('POST', '/step', false); x.send(String(text).slice(0, 600)); } catch { /* no server for steps */ } } : () => {};
export const marked = url => { if (steps) url.searchParams.set('steps', '1'); return url; };
