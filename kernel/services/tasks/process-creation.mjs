// Original process preparation and rollback, before initial worker publication.
import {FdTable, Description} from '../../core/fdtable.mjs';
import {canonicalPath} from '../vfs/exe-path.mjs';   // /proc/PID/exe
import {WatchSource} from '../../core/watch-index.mjs';
import {initializeResourceLimits} from '../../core/resource-limits.mjs';

export function createProcess(kernel, spec = {}, prepared = null, initial = null) {
 if (kernel.descriptorError) return kernel.descriptorError;
 // Preserve original ID consumption even when filesystem admission subsequently fails.
 const pid = kernel.nextId++, cwd = kernel.tree.resolve(spec.cwd ?? '/');
 if (typeof cwd === 'number') return cwd;
 if (cwd.kind !== 'dir') return -20;
 const space = prepared?.space ?? kernel.newSpace(65536, Math.ceil((65536 + kernel.arenaBytes) / 65536));
 if (typeof space === 'number') return space;
 const memory = space.memory, image = prepared?.image ?? kernel.nextImage++;
 const arena = kernel.createArena(space, image, prepared !== null);
 if (arena < 0) return arena;
 const process = {
  arena, pid, ppid: spec.ppid ?? 1, image, space, memory, zombie: false, exitStatus: 0,
  threads: new Map(),
  fds: new FdTable({onClose: description => {
   kernel.locks.releaseProcess(pid, description.file.node ?? description.file);
   description.file.source?.change(1 | 4 | 8 | 16 | 32);
  }}),
  started: kernel.clock.monotonicNs(), group: pid, session: pid, childSource: new WatchSource()
 };
 // An executable launch starts past exec; fork resets that history separately.
 process.execed = prepared !== null;
 initializeResourceLimits(process);
 kernel.taskService.fs.bindProcess(process, kernel.taskService.fs.create(kernel.tree.root, cwd));
 for (let fd = 0; fd < 3; fd++) {
  process.fds.install(new Description(kernel.consoleFile(fd), fd === 0 ? 0 : 1));
 }
 const timerSlot = kernel.intervalOwners.indexOf(null);
 if (timerSlot < 0) {
  process.fds.closeAll(); space.release(image); kernel.releaseSpace(space);
  return -11;
 }
 process.timerSlot = timerSlot; process.timerOverruns = 0; process.timerDeliveries = 0;
 kernel.intervalOwners[timerSlot] = process;
 kernel.signals.attachProcess(process); kernel.processes.set(pid, process);
 const task = kernel.createThread(process, pid);
 if (typeof task === 'number') {
  // Roll back the original table/timer/image claims if thread preparation refuses.
  process.fds.closeAll(); kernel.intervalOwners[timerSlot] = null; kernel.processes.delete(pid);
  space.release(image); kernel.releaseSpace(space);
  return task;
 }
 process.initial = task;
 if (initial) task.kmem.copyFrom(task.cpu.base, initial);
 if (prepared) {
  task.cpu.setNumber(4, prepared.stack); task.cpu.setRip(prepared.entry % 4294967296, Math.floor(prepared.entry / 4294967296));   // a high entry
  process.brkStart = prepared.brk; process.brk = prepared.brk;
  process.execPath = prepared.execPath; process.argv = prepared.argv; process.environ = prepared.env; process.auxv = prepared.auxv;
  process.exePath = canonicalPath(kernel.tree, prepared.execPath, task.fs?.cwd ?? kernel.tree.root);   // /proc/PID/exe
 }
 return process;
}
