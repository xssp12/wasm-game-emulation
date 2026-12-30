// More system calls that only refuse or look at a descriptor, 23 of them; the answers were measured on native Linux 7.2.9 as an ordinary user.
// Rules of this file:
//  - Arguments come only from the context's scalar accessors. No guest memory, no pointer inspection, no state.
//    `argumentI32` / `argumentU32` give the low 32 bits of a register, `argumentPair` the 64-bit value.
//  - The only service used is `lookupDescriptor` (published capability `localDescriptorState`).
//  - Every answer is a measured one, or UNMODELLED: -38 (ENOSYS), the answer the number gives without this module.
//  - Refusal numbers are the unprivileged answer whatever the guest's credentials.
//  - The kernel's constants are measured.
//  - Preconditions: no creating syscall exists (pidfd_open, clone3, io_setup, inotify_init*, fanotify_init,
// io_uring_setup);
//    the day one lands, the dependent handlers below must be retired or extended.

const EPERM = -1;
const EINTR = -4;
const EBADF = -9;
const EFAULT = -14;
const EINVAL = -22;
const EOPNOTSUPP = -95;
const UNMODELLED = -38;

// modify_ldt returns its errors as (unsigned int)(-errno), a large positive number. 2^32 - 38 and 2^32 - 22.
const LDT_ENOSYS = 4294967258;
const LDT_EINVAL = 4294967274;

// iopl: levels above 3 are invalid.
const IOPL_MAX_LEVEL = 3;
// ioperm: the port bitmap has 65536 bits.
const IO_BITMAP_BITS = 65536;
// fsmount: defined flag bits FSMOUNT_CLOEXEC (1) and bit 1
const FSMOUNT_DEFINED_FLAGS = 3;
// userfaultfd: UFFD_USER_MODE_ONLY, O_NONBLOCK, O_CLOEXEC (userfaultfd(2)).
const UFFD_USER_MODE_ONLY = 0x1;
const UFFD_DEFINED_FLAGS = 0x80801;
// modify_ldt functions.
const LDT_READ = 0;
const LDT_WRITE_OLD = 1;
const LDT_READ_DEFAULT = 2;
const LDT_WRITE = 0x11;
const USER_DESC_SIZE = 16;
// io_uring_enter: defined flag bits 0..3 and 5..7; bit 4 (registered ring) is invalid with no
// registered ring table.
const IO_URING_ENTER_DEFINED_FLAGS = 0xef;
// io_uring_register: opcodes 0..37 are defined, 38 and above invalid.
const IORING_REGISTER_LAST = 38;
// fanotify_mark:
const FAN_MARK_ADD = 0x1;
const FAN_MARK_REMOVE = 0x2;
const FAN_MARK_FLUSH = 0x80;
const FAN_COMMAND_BITS = 0x83;
// extra flag bits accepted together with ADD: bits 2..6 and 8..10; bits 11..31 are rejected.
const FAN_ADD_EXTRA_FLAGS = 0x77c;
// accepted mask bits {0..12, 15..18, 20, 24, 25, 27, 28, 30}.
const FAN_ACCEPTED_MASK = 0x5b179fff;

// A 64-bit register value (`long`, `unsigned long`, `__u64` parameters).
function word64(context, index) {
  const pair = new Uint32Array(2);
  context.argumentPair(index, pair);
  return pair;
}

// True for an open descriptor that is not a path handle. Closed, -1, INT_MAX and O_PATH descriptors are all "not
// open" for the
// calls below (MODULE-SPEC section 1: every other open descriptor behaves the same, whatever its kind and access mode).
function descriptorIsOpen(context) {
  const view = context.services.lookupDescriptor(context.argumentI32(0));
  return typeof view !== 'number' && view.pathOnly !== true;
}

// ---- refusals and constants -------------------------------------------------------------------------------------
// The permission test is first and nothing else is looked at.
const acct = () => EPERM;
const kexecLoad = () => EPERM;
const kexecFileLoad = () => EPERM;
const fsopen = () => EPERM;
const fspick = () => EPERM;
// The handle is copied before anything else; a mapped handle would reach the permission test (assumed,
// indistinguishable
// without memory access): -EFAULT for every handle.
const openByHandleAt = () => EFAULT;
// No AIO context can exist (io_setup is not provided). -EINVAL for every context. A non-NULL unmapped timeout or signal-set pointer is -EFAULT natively; without
// memory access
// the module cannot tell it from a readable zero block, so the
// gap rows x-timeout-fault and x-usig-fault stay FAIL.
const ioDestroy = () => EINVAL;
const ioGetevents = () => EINVAL;
const ioSubmit = () => EINVAL;
const ioPgetevents = () => EINVAL;
// No restart block is ever pending.
const restartSyscall = () => EINTR;

// ---- scalar logic -----------------------------------------------------------------------------------------------
function iopl(context) {
  const level = context.argumentU32(0);
  if (level === 0) return 0;
  // Levels 1..3 raise the I/O privilege level, which needs CAP_SYS_RAWIO. No inert vector exists, so no row and no
  // receipt:
  // DOCUMENTED (iopl(2), host CONFIG_X86_IOPL_IOPERM=y): the unprivileged answer.
  return level > IOPL_MAX_LEVEL ? EINVAL : EPERM;
}

function ioperm(context) {
  const from = word64(context, 0);
  const count = word64(context, 1);
  // Root word-pair rule: any high word exceeds the bitmap; low-word addition is exact without wrapping.
  if (count[1] || from[1] || count[0] === 0 || from[0] + count[0] > IO_BITMAP_BITS) return EINVAL;
  // turn_on != 0 needs CAP_SYS_RAWIO. DOCUMENTED (ioperm(2)), not measured; turn_on == 0 is measured
  // (clearing never-granted ports).
  return context.argumentI32(2) === 0 ? 0 : EPERM;
}

function fsmount(context) {
  return (context.argumentU32(1) & ~FSMOUNT_DEFINED_FLAGS) !== 0 ? EINVAL : EPERM;
}

function pidfdFlagsAccepted(flags) {
  return flags === 0 || flags === 1 || flags === 2 || flags === 4;
}

function pidfdSendSignal(context) {
  return pidfdFlagsAccepted(context.argumentU32(3)) ? EBADF : EINVAL;
}

function pidfdGetfd(context) {
  return context.argumentU32(2) !== 0 ? EINVAL : EBADF;
}

function processMrelease(context) {
  return context.argumentU32(1) !== 0 ? EINVAL : EBADF;
}

function userfaultfd(context) {
  const flags = context.argumentU32(0);
  if ((flags & UFFD_USER_MODE_ONLY) === 0) return EPERM;
  return (flags & ~UFFD_DEFINED_FLAGS) !== 0 ? EINVAL : UNMODELLED;
}

function modifyLdt(context) {
  const func = context.argumentI32(0);
  if (func === LDT_READ) return 0;
  if (func === LDT_WRITE_OLD || func === LDT_WRITE) {
    const size = word64(context, 2);
    return size[1] || size[0] !== USER_DESC_SIZE ? LDT_EINVAL : UNMODELLED;
  }
  return func === LDT_READ_DEFAULT ? UNMODELLED : LDT_ENOSYS;
}

// ---- descriptor view calls --------------------------------------------------------------------------------------
const inotifyRmWatch = context => descriptorIsOpen(context) ? EINVAL : EBADF;

const setns = context => descriptorIsOpen(context) ? EINVAL : EBADF;

function fanotifyMark(context) {
  const flags = context.argumentU32(1);
  const command = flags & FAN_COMMAND_BITS;
  if (command === 0 || command === (FAN_MARK_ADD | FAN_MARK_REMOVE) || command === (FAN_MARK_ADD | FAN_MARK_FLUSH)) {
    return EINVAL;
  }
  const mask = word64(context, 2);
  if (command === FAN_MARK_REMOVE) {
    return flags === FAN_MARK_REMOVE && mask[1] === 0 && mask[0] === 1 ? fanotifyDescriptorStep(context) : UNMODELLED;
  }
  if (command === FAN_MARK_FLUSH) {
    return flags === FAN_MARK_FLUSH && mask[1] === 0 && mask[0] === 0 ? fanotifyDescriptorStep(context) : UNMODELLED;
  }
  if (command !== FAN_MARK_ADD) return UNMODELLED;
  const extra = (flags & ~FAN_MARK_ADD) >>> 0;
  if ((extra & (extra - 1)) !== 0) return UNMODELLED;
  if (extra !== 0 && (extra & FAN_ADD_EXTRA_FLAGS) === 0) return EINVAL;
  if (mask[1] || mask[0] === 0 || (mask[0] & ~FAN_ACCEPTED_MASK) !== 0) return EINVAL;
  return fanotifyDescriptorStep(context);
}

function fanotifyDescriptorStep(context) {
  return descriptorIsOpen(context) ? EINVAL : EBADF;
}

function ioUringEnter(context) {
  if ((context.argumentU32(3) & ~IO_URING_ENTER_DEFINED_FLAGS) !== 0) return EINVAL;
  return descriptorIsOpen(context) ? EOPNOTSUPP : EBADF;
}

function ioUringRegister(context) {
  // fd -1 takes the kernel's ring-less path, not modelled (its rows are dropped by root).
  if (context.argumentI32(0) === -1) return UNMODELLED;
  if (context.argumentU32(1) >= IORING_REGISTER_LAST) return EINVAL;
  return descriptorIsOpen(context) ? EOPNOTSUPP : EBADF;
}

const TABLE = Object.freeze([
  [154, modifyLdt],
  [163, acct],
  [172, iopl],
  [173, ioperm],
  [207, ioDestroy],
  [208, ioGetevents],
  [209, ioSubmit],
  [219, restartSyscall],
  [246, kexecLoad],
  [255, inotifyRmWatch],
  [301, fanotifyMark],
  // Number 304 is left out until copying of readable handles is there.
  [308, setns],
  [320, kexecFileLoad],
  [323, userfaultfd],
  [333, ioPgetevents],
  [424, pidfdSendSignal],
  [426, ioUringEnter],
  [427, ioUringRegister],
  [430, fsopen],
  [432, fsmount],
  [433, fspick],
  [438, pidfdGetfd],
  [448, processMrelease]
]);

export const MODULE_ID = 'more-refusals-v1';
export const REQUIRES = Object.freeze(['scalarArguments', 'localDescriptorState']);
// The numbers this module answers. A kernel2 or ktest guard can fail when a core handler appears for one of them.
export const HANDLED_NUMBERS = Object.freeze(TABLE.map(([number]) => number));

// Fresh frozen definition objects for every world; no ownership entries.
export function createMoreRefusals() {
  const handlers = TABLE.map(([number, handle]) => Object.freeze({number, variant: 'linux', handle}));
  const definition = Object.freeze({abi: 1, id: MODULE_ID,
    requires: Object.freeze([...REQUIRES]), handlers: Object.freeze(handlers)});
  return Object.freeze({syscallModules: Object.freeze([definition]), syscallOwners: Object.freeze([])});
}
