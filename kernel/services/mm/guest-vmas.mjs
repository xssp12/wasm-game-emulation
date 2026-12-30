// Guest permissions are explicit VMAs, not a flag on the WebAssembly memory.
import {guestVmaRanges} from '../../abi/translator-descriptor.mjs';
const policies = new WeakMap();

export function guestVmaPolicy(descriptor) {
 const token = Object.freeze({});
 policies.set(token, guestVmaRanges(descriptor));
 return token;
}

export class GuestVmas {
 #owner;
 #policy;
 #rows = Object.freeze([]);

 constructor(owner, policy) {this.#owner = owner;this.#policy = policy;}
 #write(owner) {if (owner !== this.#owner) throw new TypeError('original guest VMA writer required');}
 snapshot() {return this.#rows;}
 covers(owner, start, end) {
  let cursor = start;
  for (const row of this.#rows) {
   if (row.end <= cursor || row.owner !== owner && row.owner !== 0) continue;
   if (row.start > cursor) return false;
   cursor = Math.min(end, row.end);
   if (cursor === end) return true;
  }
  return false;
 }

 add(token, owner, start, end, prot) {
  this.#write(token);
  this.cut(token, owner, start, end);
  const rows = [...this.#rows, Object.freeze({owner, start, end, prot})];
  rows.sort((a, b) => a.start - b.start);
  this.#rows = Object.freeze(rows);
 }

 cut(token, owner, start, end) {
  this.#write(token);
  const next = [];
  for (const row of this.#rows) {
   if (row.owner !== owner || row.end <= start || row.start >= end) {next.push(row);continue;}
   if (row.start < start) next.push(Object.freeze({...row, end: start}));
   if (row.end > end) next.push(Object.freeze({...row, start: end}));
  }
  this.#rows = Object.freeze(next);
 }

 protect(token, owner, start, end, prot) {
  this.#write(token);
  const selected = this.#rows.filter(row => (row.owner === owner || row.owner === 0) &&
   row.start < end && row.end > start);
  for (const row of selected) {
   this.add(token, row.owner, Math.max(start, row.start), Math.min(end, row.end), prot);
  }
 }

 split(token, policy, owner, base, size) {
  this.#write(token);
  if (policy !== this.#policy || !policies.has(policy)) throw new TypeError('original guest VMA policy required');
  for (const row of policies.get(policy)) {
   if (row.offset + row.length > size) throw new TypeError('guest VMA thread extent');
   this.add(token, owner, base + row.offset, base + row.offset + row.length, row.prot);
  }
 }
 inherit(token, policy, source, fromOwner, toOwner) {
  this.#write(token);
  if (policy !== this.#policy || policy !== source.#policy) throw new TypeError('original guest VMA policy required');
  for (const row of source.#rows) {
   if (row.owner === fromOwner || row.owner === 0) {
    this.add(token, row.owner === 0 ? 0 : toOwner, row.start, row.end, row.prot);
   }
  }
 }
}
