// Group membership lives in core process records, including unreaped zombies.
export class ProcessGroups {
 constructor(kernel) {this.kernel = kernel;}

 lookup(id) {
  if (!Number.isInteger(id) || id <= 0) return null;
  const task = this.kernel.tasks.get(id);
  return task && !task.dead ? task.process : this.kernel.processes.get(id) ?? null;
 }

 exists(group, session = null) {
  for (const process of this.kernel.processes.values()) {
   if (process.group === group && (session === null || process.session === session)) return true;
  }
  return false;
 }

 query(task, id, field) {
  const process = id ? this.lookup(id) : task.process;
  return process ? process[field] : -3;
 }

 change(task, id, requested) {
  const caller = task.process, targetId = id || caller.pid;
  // Linux rejects a negative group before it looks for the target; the number of a thread that is no leader gives EINVAL.
  if (requested < 0) return -22;
  const target = this.lookup(targetId);
  if (!target) return -3;
  if (target.pid !== targetId) return -22;
  if (target !== caller) {
   if (target.ppid !== caller.pid) return -3;
   if (target.session !== caller.session) return -1;
   if (target.execed) return -13;
  }
  if (target.session === target.pid) return -1;
  const group = requested || target.pid;
  // A group can outlive its original leader; membership, rather than leader lookup, is authoritative.
  if (group !== target.pid && !this.exists(group, target.session)) return -1;
  target.group = group;
  return 0;
 }

 createSession(task) {
  const process = task.process;
  if (this.exists(process.pid)) return -1;
  // Controlling terminals are not there; saying that one was given up would be wrong.
  if (process.controllingTerminal != null) {
   this.unavailableTerminal();
   return -38;
  }
  process.session = process.pid;
  process.group = process.pid;
  return process.pid;
 }

 unavailableTerminal() {
  const counts = this.kernel.unsupportedCounts, count = (counts.get(112) ?? 0) + 1;
  counts.set(112, count);
  if (count === 1) this.kernel.emit({type: 'unsupported', code: 'UNIMPLEMENTED', number: 112,
   feature: 'session.controlling-terminal'});
 }
}
