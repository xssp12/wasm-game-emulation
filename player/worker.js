import { host } from './host.js';
const take = host(m => postMessage(m)); onmessage = e => take(e.data);
