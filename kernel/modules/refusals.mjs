// 14 system calls that only refuse or look at a descriptor. The answers were measured on native Linux (an ordinary user, no capabilities,
// kernel.dmesg_restrict 1) and compared with the man pages. Every handler is synchronous and returns 0 or a negated errno. No guest memory is read
// or written: the inputs are register values and, for the three descriptor calls, the frozen view from services.lookupDescriptor.
// umount2 is not here: Linux resolves its path before it tests the permission.
import {registerSyscallModule} from '../core/syscall-modules.mjs';

export const MODULE_ID = 'refusals-v1';

const EPERM = 1, EBADF = 9, ENODEV = 19, EFAULT = 14, EINVAL = 22, ESPIPE = 29;
const O_WRONLY = 1, O_ACCMODE = 3;   // accessMode 3 (flags 3) has neither FMODE_READ nor FMODE_WRITE

// Exact word pairs retain signed64 semantics under the kernel integer policy.
function pair64(context, index) {
  const words = new Uint32Array(2);
  context.argumentPair(index, words);
  return words;
}
function negative64(context, index) {return pair64(context, index)[1] >= 2147483648;}

// A pointer register is NULL only when all 64 bits are zero. argumentPointer is never used: it answers a
// negative number for a register with a non-zero high word (MODULE-SPEC rule 6).
function isNullRegister(context, index) {
  const words = new Uint32Array(2);
  context.argumentPair(index, words);
  return words[0] === 0 && words[1] === 0;
}

// The descriptor view of the requesting process, or the negative errno lookupDescriptor answers.
// Callers return a number unchanged and test pathOnly before anything else (an O_PATH descriptor is
// "not found" for all three calls).
const lookup = context => context.services.lookupDescriptor(context.argumentI32(0));

// --- refusal calls: the permission test is the first test natively ------
// A caller without the capability gets EPERM whatever the other arguments are. That is exact wherever no
// argument test precedes the permission test natively; 164 and 227 have such tests on user buffers (below).
const refuse = () => -EPERM;

// 103 syslog: with dmesg_restrict 1 every type, valid or not, is refused before the type is looked at.
const syslog = refuse;
// 170 sethostname, 171 setdomainname: permission before the length (len -1, 65, INT_MIN, INT_MAX, 1 ...).
const sethostname = refuse;
const setdomainname = refuse;
// 164 settimeofday: EPERM is exact for (NULL,NULL) and for every readable pair with tv_usec in range.
// A bad tv or tz (EFAULT) or a tv_usec outside 0..1000000 (EINVAL) is answered BEFORE the permission
// test natively and depends on pointer validity or content: not modelled (rows `gap`).
const settimeofday = refuse;
// 169 reboot: permission before the magic numbers and the command.
const reboot = refuse;
// 175 init_module, 313 finit_module, 176 delete_module: the module-load privilege test is first.
const init_module = refuse;
const finit_module = refuse;
const delete_module = refuse;
// 168 swapoff: permission before the path.
const swapoff = refuse;

// --- 167 swapon(path, flags): undefined flag bits are rejected before permission -------
// Defined: SWAP_FLAG_PRIO_MASK 0x7fff, PREFER 0x8000, DISCARD 0x10000, DISCARD_ONCE 0x20000, DISCARD_PAGES 0x40000.
const SWAP_FLAGS_VALID = 0x7ffff;
function swapon(context) {
  const flags = context.argumentI32(1);
  if ((flags & ~SWAP_FLAGS_VALID) !== 0) return -EINVAL;
  return -EPERM;
}

// --- 227 clock_settime(clock, tp) ----------------------------------------------------
// Order: a clock without a setter answers EINVAL before tp is read; CLOCK_REALTIME reads tp (NULL ->
// EFAULT) and then fails the permission test. The tp contents (tv_nsec out of range -> EINVAL, an
// unmapped tp -> EFAULT) are not visible to a scalar module: those two answers are wrong here.
const CLOCK_REALTIME = 0;
// Auxiliary clocks 16..23 (disabled by default): id 16 was measured -ENODEV with a readable tp, 17..23 are inferred. Their tp is not examined: no row pins a NULL or bad tp
// for them. Negative ids (CPU-clock and dynamic-clock encodings) are not modelled and answer EINVAL like every
// other id without a setter.
const CLOCK_AUX_FIRST = 16, CLOCK_AUX_LAST = 23;
function clock_settime(context) {
  const clock = context.argumentI32(0);
  if (clock === CLOCK_REALTIME) return isNullRegister(context, 1) ? -EFAULT : -EPERM;
  if (clock >= CLOCK_AUX_FIRST && clock <= CLOCK_AUX_LAST) return -ENODEV;
  return -EINVAL;
}

// --- 187 readahead(fd, offset, count) ---------------------------------------------
// Order: descriptor lookup (EBADF), O_PATH (EBADF), not open for reading (write-only, EBADF), regular file /
// memfd only (anything else EINVAL), then negative offset or count (EINVAL). Nothing is changed.
function readahead(context) {
  const view = lookup(context);
  if (typeof view === 'number') return view;
  if (view.pathOnly) return -EBADF;
  if (view.accessMode === O_WRONLY || view.accessMode === O_ACCMODE) return -EBADF;
  if (view.kind !== 'file') return -EINVAL;
  if (negative64(context, 1)) return -EINVAL;
  if (negative64(context, 2)) return -EINVAL;
  return 0;
}

// --- 277 sync_file_range(fd, offset, nbytes, flags) -------------------------------
// Order: descriptor lookup and O_PATH (EBADF) come before any argument test; then flags, offset, nbytes
// and offset + nbytes (EINVAL, for every kind); then the kind (regular file, memfd, directory -> 0, any
// other kind -> ESPIPE). The access mode is not tested.
const SYNC_FLAGS_VALID = 0x7;   // WAIT_BEFORE 1, WRITE 2, WAIT_AFTER 4
function syncRangeInvalid(context) {
  if ((context.argumentU32(3) & ~SYNC_FLAGS_VALID) !== 0) return true;
  const offset = pair64(context, 1), nbytes = pair64(context, 2);
  if (offset[1] >= 2147483648 || nbytes[1] >= 2147483648) return true;
  // Nonnegative operands overflow when the carried high-word sum gains its sign bit.
  const carry = Number(offset[0] + nbytes[0] >= 4294967296);
  return offset[1] + nbytes[1] + carry >= 2147483648;
}
function sync_file_range(context) {
  const view = lookup(context);
  if (typeof view === 'number') return view;
  if (view.pathOnly) return -EBADF;
  if (syncRangeInvalid(context)) return -EINVAL;
  return view.kind === 'file' || view.kind === 'dir' ? 0 : -ESPIPE;
}

// --- 306 syncfs(fd) ---------------------------------------------------------------
// EBADF for a closed descriptor and for O_PATH; every other open descriptor, whatever its kind and access
// mode, answers 0. Extra registers are ignored.
function syncfs(context) {
  const view = lookup(context);
  if (typeof view === 'number') return view;
  if (view.pathOnly) return -EBADF;
  return 0;
}

const TABLE = [
  [103, syslog], [170, sethostname], [164, settimeofday], [227, clock_settime], [169, reboot],
  [171, setdomainname], [175, init_module], [313, finit_module], [176, delete_module], [167, swapon],
  [168, swapoff], [187, readahead], [277, sync_file_range], [306, syncfs]
];

export const HANDLED_NUMBERS = Object.freeze(TABLE.map(([number]) => number));
// Scalar registers for all; the local descriptor view for 187, 277, 306. No other capability is required,
// and no capability that the kernel2 contract marks false.
export const REQUIRES = Object.freeze(['scalarArguments', 'localDescriptorState']);

export function createRefusals() {
  const definition = registerSyscallModule({
    abi: 1,
    id: MODULE_ID,
    requires: [...REQUIRES],
    handlers: TABLE.map(([number, handler]) => ({number, variant: 'linux', handle: (context) => handler(context)}))
  });
  // No ownership entries: no core handler exists for these numbers today. An entry
  // would let the module silently replace a core handler added later; without one that case fails loudly.
  return Object.freeze({syscallModules: Object.freeze([definition]), syscallOwners: Object.freeze([])});
}
