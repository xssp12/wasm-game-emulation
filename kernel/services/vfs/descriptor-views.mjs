// Request-owned views retain descriptions; FD attachment is an independent observation.
const PATH_ONLY = 2097152;

function tokenFor(tokens, owner) {
 if (!owner) return null;
 let token = tokens.get(owner);
 if (!token) {token = Object.freeze({}); tokens.set(owner, token);}
 return token;
}

export class DescriptorViews {
 constructor(table, guard) {
  this.table = table; this.guard = guard; this.active = true;
  this.records = new WeakMap(); this.held = new Map();
  this.descriptions = new WeakMap(); this.inodes = new WeakMap();
  this.originalDescriptions = new WeakMap();
 }
 check() {
  this.guard();
  if (!this.active) throw new TypeError('descriptor request retired');
 }
 state(description) {
  const statusFlags = description.flags, pathOnly = (statusFlags & PATH_ONLY) !== 0;
  const identity = tokenFor(this.descriptions, description);
  this.originalDescriptions.set(identity, description);
  return {statusFlags, pathOnly, accessMode: pathOnly ? null : statusFlags & 3,
   offset: description.offset, kind: description.file.kind,
   description: identity,
   inode: tokenFor(this.inodes, description.file.node)};
 }
 lookup(fd) {
  this.check();
  if (!Number.isInteger(fd)) throw new TypeError('module descriptor number');
  const description = this.table.get(fd);
  if (!description || description.closed || description.refs <= 0) return -9;
  const status = this.pin(description, 1);
  if (status < 0) return status;
  const view = Object.freeze({fd, generation: this.table.generation[fd],
   closeOnExec: this.table.cloexec[fd] !== 0, ...this.state(description)});
  this.records.set(view, description);
  return view;
 }
 pin(description, channel) {
  const prior = this.held.get(description) ?? 0;
  if (!prior) {
   const status = description.retain();
   if (status < 0) return status;
  }
  this.held.set(description, prior | channel); return 0;
 }
 unpin(description, channel) {
  const prior = this.held.get(description) ?? 0;
  if (!(prior & channel)) return -9;
  const remaining = prior & ~channel;
  if (remaining) {this.held.set(description, remaining);return 0;}
  this.held.delete(description); return description.release();
 }
 original(view) {
  this.check();
  const description = this.records.get(view);
  if (!description) throw new TypeError('module descriptor view');
  if (description.closed || description.refs <= 0) throw new TypeError('descriptor description retired');
  return description;
 }
 inspect(view) {return Object.freeze(this.state(this.original(view)));}
 attached(view) {
  const description = this.original(view);
  return this.table.get(view.fd) === description && this.table.generation[view.fd] === view.generation;
 }
 access(view) {return this.original(view).flags & PATH_ONLY ? -9 : 0;}
 finish() {
  if (!this.active) return;
  this.active = false;
  const held = this.held; this.held = new Map(); this.records = new WeakMap();
  // Revoke every token before finalization, and drain the remaining references even on an internal error.
  let failure = null;
  for (const description of held.keys()) {
   try {description.release();} catch (error) {failure ??= error;}
  }
  if (failure) throw failure;
 }
}
