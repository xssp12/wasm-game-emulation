// Construction-only registrations: validate the whole transaction before changing the handler map.
import {SYSCALLS} from '../abi/syscalls.mjs';
import {CONTROL} from '../wire/control.mjs';
import {createCheckedGuestCopy, CheckedCopyError} from '../ports/checked-guest-copy.mjs';
import {createDescriptorServices, DescriptorServiceError} from '../ports/descriptor-services.mjs';
const PUBLIC_NUMBERS = new Set(SYSCALLS.map(row => row.nr));
const name = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value);
const key = (number, variant) => number + ':' + variant;
export const RETAINED_CORE_NUMBERS = Object.freeze([
 0, 98, 1, 14, 47, 232, 24, 270, 20, 262, 81, 257, 3, 5, 72, 39, 82, 7, 89, 10
]);

export function registerSyscallModule(definition) {
 if (!definition || definition.abi !== 1) throw new TypeError('module ABI');
 if (!name(definition.id) || !Array.isArray(definition.handlers) || !definition.handlers.length) {
  throw new TypeError('module definition');
 }
 const seen = new Set();
 const handlers = definition.handlers.map(entry => {
  if (!entry || !PUBLIC_NUMBERS.has(entry.number)) throw new TypeError('module syscall number');
  if (!name(entry.variant) || typeof entry.handle !== 'function') throw new TypeError('module handler');
  const identity = key(entry.number, entry.variant);
  if (seen.has(identity)) throw new TypeError('duplicate module registration');
  seen.add(identity);
  return Object.freeze({number: entry.number, variant: entry.variant, handle: entry.handle});
 });
 const requires = definition.requires ?? [];
 if (!Array.isArray(requires) || requires.some(capability =>
     typeof capability !== 'string' || !Object.hasOwn(MODULE_CAPABILITIES, capability))) {
  throw new TypeError('unknown module capability');
 }
 return Object.freeze({abi: 1, id: definition.id, handlers: Object.freeze(handlers),
  requires: Object.freeze([...requires])});
}
function profileSnapshot(input) {
 const profile = input ?? {};
 const label = profile.name ?? 'linux', extended = profile.extendedSchedulerQueries ?? false;
 if (!name(label) || typeof extended !== 'boolean') throw new TypeError('module profile');
 // This is trusted host configuration; no kernel-version or guest-label inference authenticates it.
 return Object.freeze({name: label, extendedSchedulerQueries: extended});
}
function ownershipSnapshot(ownership, modules, profile) {
 if (!Array.isArray(ownership)) throw new TypeError('module ownership');
 const result = new Map(), ids = new Set(modules.map(module => module.id));
 for (const entry of ownership) {
  if (!entry || !PUBLIC_NUMBERS.has(entry.number) || RETAINED_CORE_NUMBERS.includes(entry.number) ||
      !ids.has(entry.owner) || !['linux', profile.name].includes(entry.variant)) {
   throw new TypeError('module core ownership');
  }
  const identity = key(entry.number, entry.variant);
  if (result.has(identity)) throw new TypeError('duplicate module ownership');
  result.set(identity, entry.owner);
 }
 return result;
}
function selectedHandlers(kernel, modules, profile, owners) {
 const seen = new Set(), ids = new Set(), selected = new Map();
 for (const module of modules) {
  if (ids.has(module.id)) throw new TypeError('duplicate module id');
  ids.add(module.id);
  for (const capability of module.requires) {
   if (!MODULE_CAPABILITIES[capability]) throw new TypeError('module capability unavailable: ' + capability);
  }
  for (const entry of module.handlers) {
   if (!['linux', profile.name].includes(entry.variant)) throw new TypeError('unknown module variant');
   const identity = key(entry.number, entry.variant);
   if (seen.has(identity)) throw new TypeError('duplicate module registration');
   seen.add(identity);
   if (kernel.handlers.has(entry.number) && owners.get(identity) !== module.id) {
    throw new TypeError('module core ownership required');
   }
   const previous = selected.get(entry.number);
   // Explicit selected-profile entries override linux fallback; input order never picks the variant.
   if (!previous || entry.variant === profile.name) selected.set(entry.number, {...entry, owner: module.id});
  }
 }
 for (const [identity, owner] of owners) {
  if (!seen.has(identity)) throw new TypeError('module ownership has no handler: ' + owner);
 }
 return selected;
}
export function installSyscallModules(kernel, definitions = [], ownership = [], inputProfile = null) {
 if (Object.hasOwn(kernel, 'syscallModuleInfo')) throw new TypeError('module registry already bound');
 if (!Array.isArray(definitions)) throw new TypeError('module definitions');
 const profile = profileSnapshot(inputProfile), modules = definitions.map(registerSyscallModule);
 const owners = ownershipSnapshot(ownership, modules, profile);
 const selected = selectedHandlers(kernel, modules, profile, owners), frames = new WeakMap();
 for (const [number, entry] of selected) {
  kernel.handlers.set(number, moduleHandler(kernel, entry.handle, profile, frames));
 }
 return Object.freeze({abi: 1, scope: 'HOST_WIRE_ONLY', sourceCapability: 0, profile,
  capabilities: MODULE_CAPABILITIES, modules: Object.freeze(modules.map(module => module.id)),
  numbers: Object.freeze([...selected.keys()])});
}
export function unsupportedSyscall(kernel, number) {
 const count = (kernel.unsupportedCounts.get(number) ?? 0) + 1;
 kernel.unsupportedCounts.set(number, count);
 // Count each unknown request and emit at most once per number.
 if (count === 1) kernel.emit({type: 'unsupported', code: 'UNIMPLEMENTED', number, feature: 'syscall.' + number});
 return -38;
}

// Host-wire facts only. Native identity and memory/commit authority are separate capabilities.

export const MODULE_CAPABILITIES = Object.freeze({
 localWireIdentity: true, scalarArguments: true, immutableProfile: true, localProcessFacts: true,
 localGroupSessionState: true,
 localFilesystemState: true,
 localDescriptorState: true,
 // the original table/checked-output provider is qualified; native requester authority stays separate.
 authenticatedRequester: false, checkedGuestCopy: true, descriptorServices: true,
 authoritativeLifecycle: false, groupSessionCommit: false, filesystemExchange: false,
 credentialCommit: false, supplementaryGroups: false, nativeEpoch: false, liveMemorySource: false
});
class RetiredModuleContext extends Error {}

function current(frame) {
 const {kernel, task, process, space, memory, image, serial, generation, sequence} = frame;
 // Local admission axes never substitute for requester or allocator credentials.
 return frame.active && !task.dead && !process.zombie && task.process === process &&
  frame.call.task === task && frame.call.sequence === sequence &&
  kernel.bySlot[task.index] === task && kernel.tasks.get(task.tid) === task &&
  kernel.processes.get(process.pid) === process && process.space === space &&
  process.memory === memory && task.mem.memory === memory && process.image === image && process.fds === frame.fds &&
  task.serial === serial && task.generation === generation &&
  kernel.loop.owners[task.index].gen === generation && kernel.ledger.pending(task.index, serial, sequence);
}
function admitted(frame) {
 if (!current(frame)) throw new RetiredModuleContext('module request retired');
}
function position(frame, index) {
 admitted(frame);
 if (!Number.isInteger(index) || index < 0 || index > 5) throw new TypeError('module argument index');
 return index;
}
function processFacts(frame, pid) {
 admitted(frame);
 if (!Number.isInteger(pid)) throw new TypeError('module pid');
 const task = frame.kernel.tasks.get(pid | 0);
 const process = task && !task.dead ? task.process : frame.kernel.processes.get(pid | 0);
 if (!process) return null;
 // Read-only local projections include unreaped leaders; they are not group/session commit authority.
 const facts = Object.freeze({pid: process.pid, ppid: process.ppid, tid: task?.tid ?? process.pid,
  group: process.group, session: process.session, zombie: process.zombie, execed: !!process.execed,
  hasControllingTerminal: process.controllingTerminal != null});
 frame.subjects.set(facts, {process, sequence: frame.sequence});
 return facts;
}
function groupSubject(frame, facts) {
 admitted(frame);
 const subject = frame.subjects.get(facts);
 if (!subject) throw new TypeError('module group subject');
 const process = subject.process;
 // Original lookup facts are request-scoped leases, never identity recovered from caller-owned fields.
 if (subject.sequence !== frame.sequence || frame.kernel.processes.get(process.pid) !== process ||
     process.ppid !== facts.ppid || process.group !== facts.group || process.session !== facts.session ||
     process.zombie !== facts.zombie || !!process.execed !== facts.execed) {
  throw new RetiredModuleContext('module group subject retired');
 }
 return process;
}
function groupServices(frame, profile) {
 return {
  processGroupExists(group, session) {
   admitted(frame);
   if (!Number.isInteger(group) || !Number.isInteger(session)) throw new TypeError('module group query');
   return frame.kernel.taskService.groups.exists(group, session);
  },
  commitProcessGroup(facts, group) {
   groupSubject(frame, facts);
   if (!Number.isInteger(group) || group < -2147483648 || group > 2147483647) {
    throw new TypeError('module group value');
   }
   return frame.kernel.taskService.groups.change(frame.task, facts.tid, group);
  },
  commitSession() {
   admitted(frame);
   return frame.kernel.taskService.groups.createSession(frame.task);
  }
 };
}
function exchangeFilesystemMask(frame, mask) {
 admitted(frame);
 const owner = frame.kernel.taskService.fs;
 // A task must still hold its original admitted, live core association; copied fields cannot authorize an exchange.
 if (frame.task.fs !== frame.fs || !owner.owns(frame.fs) || frame.fs.refs <= 0) {
  throw new RetiredModuleContext('module filesystem association retired');
 }
 if (!Number.isInteger(mask) || mask < 0 || mask > 511) throw new TypeError('module filesystem mask');
 return owner.exchange(frame.fs, mask);
}
function descriptorState(frame) {
 admitted(frame);
 if (!frame.descriptors) frame.descriptors = frame.kernel.createDescriptorViews(frame.fds, () => admitted(frame));
 return frame.descriptors;
}
function checkedCopyService(frame) {
 if (frame.checkedCopy) return frame.checkedCopy;
 const token = frame.copyToken, space = frame.space;
 // the outer context is reusable, but each copy service belongs to one invocation.
 const isCurrent = () => frame.copyToken === token && current(frame);
 const acquire = request => {
  if (request.owner !== space || !isCurrent()) throw new CheckedCopyError('STALE_CONTEXT');
  const mem = frame.task.mem;
  mem.refresh();
  const generation = mem.generation, borrow = space.beginCopyBorrow();
  try {
   const end = request.address + request.length;
   const ranges = space.records.filter(row => row.start < end && row.end > request.address &&
    (row.owner === frame.image || row.owner === frame.process.blockOwner && row.kernel &&
     row.start === frame.task.tb && row.end === frame.task.tb + frame.kernel.descriptor.threadBlock.size));
   // Only original image records, or this task's declared clone block, acquire the owning-space identity.
   const admittedRanges = ranges.map(row => ({start: row.start, end: row.end, owner: space, prot: row.prot}));
   return {
    buffer: borrow.buffer, ranges: admittedRanges,
    validate: () => isCurrent() && borrow.validate() && mem.generation === generation,
    prepareWrite: (address, length) => mem.prepareWrite(address, length),
    onWrite(address, length) {
     for (let page = Math.floor(address / 4096); page < Math.ceil((address + length) / 4096); page++) {
      const status = space.permissions.markDirty(page);
      if (status < 0) throw new Error('checked-copy dirty publication refused');
     }
     mem.written(address, length);
    },
    release() {
     borrow.release();
     // A synchronous lifecycle callback cannot recycle the allocation before the final borrow ends.
     if (!space.copyBorrows && space.copyReleasePending) {
      space.copyReleasePending = false;
      const status = frame.kernel.releaseSpace(space);
      if (status < 0) throw new Error('checked-copy allocation retirement refused');
     }
    }
   };
  } catch (error) {borrow.release();throw error;}
 };
 frame.checkedCopy = createCheckedGuestCopy({owner: space, isCurrent, acquire});
 return frame.checkedCopy;
}
function descriptorService(frame) {
 if (!frame.descriptorService) {
  const token = frame.copyToken;
  frame.descriptorService = createDescriptorServices({
   isCurrent: () => token === frame.copyToken && current(frame),
   core: frame.kernel.createDescriptorProvider(descriptorState(frame)),
   checkedGuestCopy: checkedCopyService(frame)
  });
 }
 return frame.descriptorService.service;
}
function contextFor(frame, profile) {
 const spaceToken = Object.freeze({});
 return Object.freeze({abi: 1, scope: 'HOST_WIRE_ONLY', sourceCapability: 0,
  capabilities: MODULE_CAPABILITIES, profile,
  get pid() {admitted(frame); return frame.process.pid;},
  get tid() {admitted(frame); return frame.task.tid;},
  get image() {admitted(frame); return frame.image;},
  get space() {admitted(frame); return spaceToken;},
  get requestGeneration() {admitted(frame); return frame.generation;},
  get requestSequence() {admitted(frame); return frame.sequence;},
  get workerSerial() {admitted(frame); return frame.serial;},
  nativeEpoch: null,
  isCurrent: () => current(frame),
  argumentI32: index => frame.call.i32(position(frame, index)),
  argumentU32: index => frame.call.u32(position(frame, index)),
  argumentPointer: index => frame.kernel.uapi.pointer(frame.call, position(frame, index)),
  argumentPair(index, out) {
   position(frame, index);
   if (!(out instanceof Uint32Array) || !(out.buffer instanceof ArrayBuffer) || out.length !== 2) throw new TypeError('module pair output');
   out[0] = frame.call.lo(index); out[1] = frame.call.hi(index); return 0;
  },
  services: Object.freeze({lookupTaskProcess: pid => processFacts(frame, pid), ...groupServices(frame, profile),
   get checkedGuestCopy() {admitted(frame);return checkedCopyService(frame);},
   get descriptorServices() {admitted(frame);return descriptorService(frame);},
   exchangeUmask: mask => exchangeFilesystemMask(frame, mask),
   lookupDescriptor: fd => descriptorState(frame).lookup(fd),
   inspectDescription: view => descriptorState(frame).inspect(view),
   descriptorAttached: view => descriptorState(frame).attached(view),
   descriptorAccess: view => descriptorState(frame).access(view)})
 });
}
export function moduleHandler(kernel, handle, profile, frames) {
 return call => {
  const task = call.task;
  let frame = frames.get(task);
  if (!frame) {
   const process = task.process;
   frame = {kernel, task, process, space: process.space, memory: process.memory, image: process.image,
    generation: task.generation, serial: task.serial, sequence: 0, active: false, call: null,
    subjects: new WeakMap()};
   frame.context = contextFor(frame, profile); frames.set(task, frame);
  }
  frame.call = call; frame.sequence = call.sequence; frame.fs = task.fs; frame.fds = task.process.fds; frame.active = true;
  frame.copyToken = {}; frame.checkedCopy = null;
  try {
   if (!current(frame)) return CONTROL.STOP;
   const result = handle(frame.context, call.i32(0), call.i32(1), call.i32(2),
    call.i32(3), call.i32(4), call.i32(5));
   if (!current(frame)) return CONTROL.STOP;
   // ABI1 is immediate-only: Promise, park tokens and non-Linux control sentinels are internal bugs.
   if (!Number.isSafeInteger(result) || result < -4095) throw new TypeError('module immediate result');
   return result;
  } catch (error) {
   if (error instanceof RetiredModuleContext || error instanceof CheckedCopyError &&
       ['STALE_CONTEXT', 'STALE_LEASE'].includes(error.code) || error instanceof DescriptorServiceError &&
       error.code === 'STALE_CONTEXT') return CONTROL.STOP;
   throw error;
  } finally {
   frame.active = false;
   frame.copyToken = null; frame.checkedCopy = null;
   const descriptors = frame.descriptors; frame.descriptors = null;
   const service = frame.descriptorService; frame.descriptorService = null;
   try {
    if (service?.finish().uncertain) throw new DescriptorServiceError('CLEANUP_UNCERTAIN', 'finish', 'uncertain');
   } finally {descriptors?.finish();}
  }
 };
}
