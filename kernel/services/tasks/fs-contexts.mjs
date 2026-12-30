// Filesystem state follows task associations, not process or memory-image identity.
export class FsContexts {
 constructor() {
  this.known = new WeakSet(); this.active = new Set();
  const owner = this;
  // Shared prototype projections preserve ordinary process-property storage; they carry no module authority.
  this.processPrototype = Object.create(Object.prototype, {
   cwd: {get() {return owner.forProcess(this).cwd;}, set(value) {owner.forProcess(this).cwd = value;}},
   umask: {get() {return owner.forProcess(this).umask;}, set(value) {owner.forProcess(this).umask = value;}}
  });
 }

 create(root, cwd, umask = 18) {
  const context = {root, cwd, umask, refs: 0, retired: false};
  this.known.add(context);
  return context;
 }

 owns(context) {return this.known.has(context) && !context.retired;}

 retain(context) {
  if (!this.owns(context)) throw new TypeError('filesystem association');
  if (context.refs++ === 0) this.active.add(context);
  return context;
 }

 release(context) {
  if (!this.owns(context) || context.refs <= 0) throw new TypeError('filesystem release');
  if (--context.refs === 0) {context.retired = true; this.active.delete(context);}
 }

 copy(context) {
  if (!this.owns(context) || context.refs <= 0) throw new TypeError('filesystem copy');
  return this.create(context.root, context.cwd, context.umask);
 }

 inherit(task, flags) {return flags & 512 ? task.fs : this.copy(task.fs);}

 exchange(context, value) {
  if (!this.owns(context) || context.refs <= 0) throw new TypeError('filesystem exchange');
  const old = context.umask;
  context.umask = value & 511;
  return old;
 }

 detach(task) {
  const old = task.fs, next = this.retain(this.copy(old));
  // Publish the new association before dropping the old reference; failed creation changes nothing.
  task.fs = next;
  this.release(old);
  return 0;
 }

 forProcess(process) {
  if (process.initial && !process.initial.dead) return process.initial.fs;
  for (const task of process.threads.values()) if (!task.dead) return task.fs;
  return process.fsSeed;
 }

 bindProcess(process, seed) {
  process.fsSeed = seed;
  Object.setPrototypeOf(process, this.processPrototype);
 }
}
