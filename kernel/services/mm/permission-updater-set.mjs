// one permission updater per IMAGE of one address space. The shared service space (every type-3 image, the pinned busybox among them) holds several images
// at once: the pipe command's `cat` is exec'd into the space its shell lives in. The access table is f(space, image), so each attached image keeps its own table and its own
// two-phase updater; the space has ONE executable-map wrapper and installs exactly one updater, which is this set. A mapping call runs through every member in the same two
// phases: every member's phase 1 precedes the data action and every member's phase 2 follows it, so the order rules of permission-updater.mjs hold for each image's table.
// The member list changes only between mapping calls (an image is attached before its first thread runs and detached after its last Worker is gone).
import {UPDATED_METHODS} from './permission-updater.mjs';

export class PermissionUpdaterSetError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PermissionUpdaterSetError';
    this.code = code;
    this.scope = 'HOST_WIRE_ONLY';
  }
}

export class PermissionUpdaterSet {
  #members = new Map();
  get size() {return this.#members.size;}
  images() {return [...this.#members.keys()];}
  get(image) {return this.#members.get(image) ?? null;}
  add(image, updater) {
    if (this.#members.has(image)) throw new PermissionUpdaterSetError('UPDATER_SET_DUPLICATE', 'image ' + image + ' already has an updater');
    if (!updater || typeof updater.begin !== 'function' || typeof updater.finish !== 'function' || typeof updater.sync !== 'function') {
      throw new PermissionUpdaterSetError('UPDATER_SET_MEMBER', 'a permission updater is required');
    }
    if (this.pending) throw new PermissionUpdaterSetError('UPDATER_SET_BUSY', 'a mapping call is in flight');
    this.#members.set(image, updater);
  }
  remove(image) {
    if (this.pending) throw new PermissionUpdaterSetError('UPDATER_SET_BUSY', 'a mapping call is in flight');
    return this.#members.delete(image);
  }
  handles(name) {return UPDATED_METHODS.includes(name);}
  get pending() {
    for (const member of this.#members.values()) if (member.pending) return member.pending;
    return null;
  }
  get counters() {
    const sum = {};
    for (const member of this.#members.values()) for (const [key, value] of Object.entries(member.counters)) sum[key] = (sum[key] ?? 0) + value;
    return sum;
  }
  sync(space) {for (const member of this.#members.values()) member.sync(space);}
  begin(space, name, args) {
    const begun = [];
    try {
      for (const member of this.#members.values()) begun.push([member, member.begin(space, name, args)]);
    } catch (error) {
      // The member that threw closed its own window; the ones before it are finished (phase 2 of the unchanged state) and the error goes on.
      try {this.#finishAll(begun);} catch {/* the first error is the one that matters */}
      throw error;
    }
    return {begun, done: false};
  }
  finish(plan) {
    if (!plan || plan.done) throw new PermissionUpdaterSetError('UPDATER_SET_CONTRACT', 'finish called twice');
    plan.done = true;
    this.#finishAll(plan.begun);
  }
  #finishAll(begun) {
    let first = null;
    for (let at = begun.length - 1; at >= 0; at--) {
      try {begun[at][0].finish(begun[at][1]);} catch (error) {first ??= error;}
    }
    if (first) throw first;
  }
}
