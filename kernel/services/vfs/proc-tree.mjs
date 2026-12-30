// /proc as synthetic nodes of the kernel's Tree.
// /proc is one real directory node of the Tree whose entries are built when a path is resolved: a node here has the shape of a stored node (kind,
// mode, ino, children, target, content) and the flag `synth`, so every path syscall (stat, statx, readlink, readlinkat, access, open, getdents,
// chdir) sees /proc through the same Tree.resolve as any other path. Nothing here is ever attached to the stored tree, journaled or saved; the
// Tree refuses every mutation of a node with `synth` (EACCES). What a path means depends on the calling task (/proc/self, /proc/thread-self):
// the kernel sets tree.caller to the task of the system call it is serving.
// Entries are generated at open (a file's bytes are fixed at its first read, as Linux's seq_file does), from the kernel's own state: argv, the
// main thread's name (PR_SET_NAME) or the executable's base name, the pids, the uid / gid, the live threads, the signal masks, the guest mappings,
// the descriptor table, the working directory. A "magic link" (fd/N, cwd, root, ns/*) has a `jump`: following it reaches the object itself, as on
// Linux, not a path that may no longer exist (an unlinked file, a pipe). Read-only: opening for write is EACCES.
import {resourceLimits} from '../../core/resource-limits.mjs';
const encoder = new TextEncoder();
const PAGE = 4096;
const S_DIR = 0o040000, S_REG = 0o100000, S_LNK = 0o120000;
const hex16 = (low, high) => (high >>> 0).toString(16).padStart(8, '0') + (low >>> 0).toString(16).padStart(8, '0');
const hexAddress = value => value.toString(16).padStart(8, '0');
const ROOT_NAMES = ['self', 'thread-self', 'cmdline', 'cpuinfo', 'devices', 'filesystems', 'loadavg', 'meminfo', 'mounts', 'stat', 'sys', 'uptime', 'version'];
const CANONICAL = /^(0|[1-9][0-9]*)$/;          // a decimal id as the kernel prints it: no sign, no leading zeros
const SELF_FILES = ['auxv', 'cmdline', 'comm', 'coredump_filter', 'environ', 'gid_map', 'io', 'limits', 'maps', 'mountinfo', 'mounts', 'oom_score', 'oom_score_adj', 'stat', 'statm', 'status', 'uid_map'];
const UID_MAP = '         0          0 4294967295\n';   // the one user namespace: the identity map
const NO_IO = 'rchar: 0\nwchar: 0\nsyscr: 0\nsyscw: 0\nread_bytes: 0\nwrite_bytes: 0\ncancelled_write_bytes: 0\n';   // The kernel does not account I/O per task
const SELF_LINKS = ['exe', 'cwd', 'root'];
const SELF_DIRS = ['fd', 'fdinfo', 'ns'];
// What uname reports; /proc/sys/kernel and /proc/version say the same.
export const UNAME = Object.freeze(['Linux', 'emulator', '6.6.0-wasm', '#1 SMP', 'x86_64', '(none)']);
// The root and /proc mounts, the only two this kernel has (it has no mount table); /proc/PID/mounts and mountinfo say these, and /proc/mounts links to self/mounts.
const MOUNTS = 'rootfs / rootfs rw 0 0\nproc /proc proc rw,nosuid,nodev,noexec,relatime 0 0\n';
const MOUNTINFO = '1 0 0:1 / / rw,relatime - rootfs rootfs rw\n2 1 0:2 / /proc rw,nosuid,nodev,noexec,relatime - proc proc rw\n';
// /proc/cpuinfo's CPU: the one the engine's CPUID reports (engine/helpers/helpers.c); the flags are the bits
// of its leaves 1, 7 and 0x80000001 in Linux's names, in Linux's order.
export const CPU_FLAGS = 'fpu tsc pae cx8 sep pge mca cmov clflush mmx fxsr sse sse2 syscall nx rdtscp lm constant_tsc nopl pni ssse3 fma cx16 sse4_1 sse4_2 movbe popcnt xsave avx f16c hypervisor lahf_lm abm fsgsbase bmi1 avx2 bmi2 erms';
// /proc/PID/limits: Linux's rows in getrlimit's resource order (name, units); the values are the process's own
const LIMIT_ROWS = [['Max cpu time', 'seconds'], ['Max file size', 'bytes'], ['Max data size', 'bytes'], ['Max stack size', 'bytes'], ['Max core file size', 'bytes'],
  ['Max resident set', 'bytes'], ['Max processes', 'processes'], ['Max open files', 'files'], ['Max locked memory', 'bytes'], ['Max address space', 'bytes'],
  ['Max file locks', 'locks'], ['Max pending signals', 'signals'], ['Max msgqueue size', 'bytes'], ['Max nice priority', ''], ['Max realtime priority', ''], ['Max realtime timeout', 'us']];
const NAMESPACES = {cgroup: 4026531835, ipc: 4026531839, mnt: 4026531841, net: 4026531840, pid: 4026531836, time: 4026531834, user: 4026531837, uts: 4026531838};
// the name a thread has until it sets one: the executable's base name, cut to 15 bytes (what a new process and its new threads are called on Linux)
export function defaultThreadName(process) {
  const path = process?.execPath ?? process?.exePath ?? '';
  return path.slice(path.lastIndexOf('/') + 1).slice(0, 15);
}
// a stable nonzero inode number for the object a name stands for
function inodeOf(key) {
  let hash = 2166136261;
  for (let at = 0; at < key.length; at++) hash = Math.imul(hash ^ key.charCodeAt(at), 16777619) >>> 0;
  return (hash % 0x7fffffff) + 1;
}
// the entries of a directory node, built on demand: Tree.resolve asks get(), a directory file lists the iterator, rmdir asks size
class Entries {
  constructor(names, make) { this.names = names; this.make = make; }
  get(name) { return this.make(name); }
  has(name) { return this.make(name) !== undefined; }
  get size() { return this.names().length; }
  * keys() { yield* this.names(); }
  * entries() { for (const name of this.names()) { const node = this.make(name); if (node && typeof node !== 'number') yield [name, node]; } }
  * values() { for (const [, node] of this.entries()) yield node; }
  [Symbol.iterator]() { return this.entries(); }
  set() { return this; }     // read-only: the Tree refuses every mutation before it gets here
  delete() { return false; }
}
// the bytes of a file, fixed when first read
class Snapshot {
  // `alive` (optional): false once the process the file describes has been reaped, when a read answers ESRCH; `write` (optional): a file that takes writes
  constructor(make, alive, write) { this.make = make; this.alive = alive; this.write = write; this.bytes = null; this.blocks = 0; }
  get size() { return this.#fixed().length; }
  #fixed() { if (!this.bytes) { const made = this.make(); this.bytes = typeof made === 'string' ? encoder.encode(made) : made; } return this.bytes; }
  readAt(offset, into) {
    if (this.alive && !this.alive()) return -3;
    const bytes = this.#fixed(), count = Math.max(0, Math.min(into.length, bytes.length - offset));
    into.set(bytes.subarray(offset, offset + count));
    return count;
  }
  writeAt(offset, from) { return this.write ? this.write(from) : -13; }
  truncate() { return this.write ? 0 : -13; }   // O_TRUNC on a file that takes writes (comm) changes nothing
  allocate() { return -13; }
}
// the files under /proc/sys (the values of the system this kernel presents: uname's strings, the limits it enforces or reports)
const SYS = {
  kernel: {
    hostname: () => UNAME[1] + '\n', domainname: () => UNAME[5] + '\n', osrelease: () => UNAME[2] + '\n', ostype: () => UNAME[0] + '\n', version: () => UNAME[3] + '\n',
    cap_last_cap: () => '40\n', overflowuid: () => '65534\n', overflowgid: () => '65534\n', randomize_va_space: () => '2\n', pid_max: () => '4194304\n',
    random: {uuid: k => uuid(k)},
    // the System V IPC limits of Linux's defaults
    shmmax: () => '18446744073692774399\n', shmall: () => '18446744073692774399\n', shmmni: () => '4096\n', sem: () => '32000\t1024000000\t500\t32000\n',
    msgmni: () => '32000\n', msgmax: () => '8192\n', msgmnb: () => '16384\n',
  },
  vm: {max_map_count: () => '65530\n', mmap_min_addr: () => '65536\n', overcommit_memory: () => '0\n'},
  fs: {
    'file-nr': k => `${openDescriptors(k)}\t0\t1048576\n`, 'file-max': () => '1048576\n',
  },
  user: {max_user_namespaces: () => '63413\n'},
};
// the descriptors held open by every process: what /proc/sys/fs/file-nr counts as allocated file handles
function openDescriptors(k) { let total = 0; for (const process of k.processes.values()) total += process.fds.live; return total; }
// a version-4 UUID from the host entropy port, as /proc/sys/kernel/random/uuid prints one on each read
function uuid(k) {
  const bytes = new Uint8Array(16); k.ports.entropy.fill(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}\n`;
}
export class ProcFs {
  constructor(kernel) { this.k = kernel; this.objectIds = new WeakMap(); this.nextObjectId = 1; }
  // Make /proc a synthetic directory of the kernel's tree. The tree's `caller` (set by the kernel at every system call) is the task the paths mean.
  install(tree) {
    const root = tree.mkdirp('/proc', true);
    if (typeof root === 'number') return root;
    this.tree = tree;
    this.#synthetic(root, 'proc', 0o555, () => this.#rootNames(), (name, directory) => this.#rootEntry(directory, name), () => this.k.processes.size);
    return 0;
  }
  // ---- nodes
  // turn a directory node into a synthetic one: `names()` lists its entries, `make(name, directory)` builds one (undefined: there is none)
  #synthetic(node, key, mode, names, make, subdirectories) {
    node.synth = true; node.mode = mode; node.ino = key === 'proc' ? 1 : inodeOf(key);   // /proc itself is inode 1
    node.children = new Entries(names, name => make(name, node));
    node.statRecord = () => ({kind: 'dir', mode: S_DIR | mode, size: 0, blocks: 0, nlink: 2 + subdirectories(), ino: node.ino, dev: 22, rdev: 0, mtime: [0, 0], uid: this.k.uid, gid: this.k.gid});
    return node;
  }
  // A node of the shape Tree.node gives, made without touching the tree's counters (its inode numbers and node count belong to stored nodes).
  #blank(kind, mode, target = null) {
    return {kind, mode: mode & 4095, ino: 0, nlink: kind === 'dir' ? 2 : 1, mtime: [0, 0], size: 0, parent: null, name: '', children: null, target: kind === 'symlink' ? target : null,
      content: null, aliases: new Set(), base: true, dirty: false, writeSeq: 0, openCount: 0, synth: true};
  }
  #dir(parent, name, key, names, make, subdirectories, mode = 0o555) {
    const node = this.#blank('dir', mode);
    node.parent = parent; node.name = name;
    if (parent?.gone) node.gone = parent.gone;   // a directory inside a reaped process's is as gone as that
    return this.#synthetic(node, key, mode, names, make, subdirectories);
  }
  #file(parent, name, key, text, {alive, write} = {}) {
    const mode = write ? 0o644 : 0o444, node = this.#blank('file', mode);
    node.parent = parent; node.name = name; node.synth = true; node.ino = inodeOf(key); node.content = new Snapshot(text, alive, write);
    if (write) node.writable = true;
    node.statRecord = () => ({kind: 'file', mode: S_REG | mode, size: 0, blocks: 0, nlink: 1, ino: node.ino, dev: 22, rdev: 0, mtime: [0, 0], uid: this.k.uid, gid: this.k.gid});
    return node;
  }
  // a symbolic link; `jump` (optional) answers the object it names, for a magic link (a number is an errno)
  #link(parent, name, key, target, jump) {
    const node = this.#blank('symlink', 0o777, target);
    node.parent = parent; node.name = name; node.synth = true; node.ino = inodeOf(key);
    if (jump) node.jump = jump;
    node.statRecord = () => ({kind: 'symlink', mode: S_LNK | 0o777, size: encoder.encode(node.target).length, blocks: 0, nlink: 1, ino: node.ino, dev: 22, rdev: 0, mtime: [0, 0], uid: this.k.uid, gid: this.k.gid});
    return node;
  }
  // The object a magic link reaches when it is not a stored node (a pipe end, a socket, a device): it has the file's stat record and a way to open it again.
  #object(file, key) {
    const record = file.stat?.() ?? {mode: 0o10600};
    const type = record.mode & 0o170000;
    const kind = type === 0o020000 ? 'char' : type === 0o140000 ? 'socket' : type === 0o040000 ? 'dir' : type === 0o100000 ? 'file' : 'fifo';
    const node = this.#blank(kind, record.mode & 0o7777);
    node.synth = true; node.ino = record.ino || inodeOf(key); node.rdev = record.rdev ?? 0; if (file.reopen) node.reopen = flags => file.reopen(flags);
    node.statRecord = () => ({...file.stat(), kind, ino: node.ino});
    return node;
  }
  // ---- system files
  get #systemFiles() {
    const k = this.k;
    return {
      cmdline: () => 'BOOT_IMAGE=/wasm ro quiet\n',
      cpuinfo: () => this.#cpuinfo(),
      devices: () => 'Character devices:\n  1 mem\n  5 /dev/tty\n  5 /dev/console\n  5 /dev/ptmx\n 10 misc\n\nBlock devices:\n',
      filesystems: () => 'nodev\tproc\nnodev\ttmpfs\n',
      loadavg: () => `0.00 0.00 0.00 1/${k.tasks.size} ${Math.max(0, k.nextId - 1)}\n`,
      meminfo: () => k.procMemory.text(),
      stat: () => this.#stat(),
      uptime: () => `${(k.clock.monotonicNs() / 1e9).toFixed(2)} ${(k.clock.monotonicNs() / 1e9 * k.cpus).toFixed(2)}\n`,   // the idle column is the CPUs' time: nothing is accounted as busy
      version: () => `${UNAME[0]} version ${UNAME[2]} (wasm@wasm) (gcc) ${UNAME[3]}\n`,
    };
  }
  #cpuinfo() {
    const lines = [];
    for (let cpu = 0; cpu < this.k.cpus; cpu++) {
      lines.push(`processor\t: ${cpu}`, 'vendor_id\t: GenuineIntel', 'cpu family\t: 6', 'model\t\t: 30', 'model name\t: WebAssembly CPU', 'stepping\t: 5',
        'cpu MHz\t\t: 2400.000', 'cache size\t: 1024 KB', 'physical id\t: 0', `siblings\t: ${this.k.cpus}`, `core id\t\t: ${cpu}`, `cpu cores\t: ${this.k.cpus}`,
        `apicid\t\t: ${cpu}`, `initial apicid\t: ${cpu}`, 'fpu\t\t: yes', 'fpu_exception\t: yes', 'cpuid level\t: 13', 'wp\t\t: yes', `flags\t\t: ${CPU_FLAGS}`,
        'bogomips\t: 4800.00', 'clflush size\t: 64', 'cache_alignment\t: 64', 'address sizes\t: 39 bits physical, 48 bits virtual', 'power management:', '');
    }
    return lines.join('\n');
  }
  // The kernel has no CPU accounting: the elapsed time, in USER_HZ ticks, is reported as IDLE on every CPU (a monitor then shows an idle machine, not a saturated one).
  #stat() {
    const k = this.k, ticks = Math.floor(k.clock.monotonicNs() / 1e7), cpus = k.cpus;
    const lines = [`cpu  0 0 0 ${ticks * cpus} 0 0 0 0 0 0`];
    for (let cpu = 0; cpu < cpus; cpu++) lines.push(`cpu${cpu} 0 0 0 ${ticks} 0 0 0 0 0 0`);
    const seconds = [0, 0]; k.clock.realtime(seconds);
    lines.push('intr 0', 'ctxt 0', `btime ${seconds[0] - Math.floor(ticks / 100)}`, `processes ${Math.max(0, k.nextId - 1)}`, 'procs_running 1', 'procs_blocked 0', 'softirq 0 0 0 0 0 0 0 0 0 0 0', '');
    return lines.join('\n');
  }
  // /proc/sys: a tree of directories and files, `table` maps a name to a function (a file) or to a table (a directory)
  #sysDirectory(parent, name, table, key = 'sys') {
    return this.#dir(parent, name, key, () => Object.keys(table), (entry, node) => {
      if (!Object.hasOwn(table, entry)) return undefined;
      const value = table[entry];
      const at = key + '/' + entry;
      return typeof value === 'function' ? this.#file(node, entry, at, () => value(this.k)) : this.#sysDirectory(node, entry, value, at);
    }, () => Object.values(table).filter(value => typeof value !== 'function').length);
  }
  // ---- processes and tasks
  #tasks(process) { return [...process.threads.values()].filter(task => !task.dead).sort((a, b) => a.tid - b.tid); }
  #rootNames() {
    const pids = [...this.k.processes.keys()].sort((a, b) => a - b).map(String);
    return ROOT_NAMES.concat(pids);
  }
  #rootEntry(root, name) {
    const caller = this.tree.caller;
    if (name === 'self') return caller ? this.#link(root, name, 'self', String(caller.process.pid)) : undefined;
    if (name === 'thread-self') return caller ? this.#link(root, name, 'thread-self', caller.process.pid + '/task/' + caller.tid) : undefined;
    if (name === 'mounts') return this.#link(root, name, 'mounts', 'self/mounts');
    if (name === 'sys') return this.#sysDirectory(root, 'sys', SYS);
    const system = this.#systemFiles;
    if (Object.hasOwn(system, name)) return this.#file(root, name, name, system[name]);
    if (!CANONICAL.test(name)) return undefined;
    const number = Number(name), process = this.k.processes.get(number);
    if (process) return this.#processDir(root, process);
    const thread = this.k.tasks.get(number);   // a thread that leads no process is reachable by its tid, though /proc does not list it
    return thread && !thread.dead && this.k.processes.get(thread.process?.pid) === thread.process ? this.#processDir(root, thread.process, thread) : undefined;
  }
  // /proc/PID, or /proc/TID of a non-leader thread (`view`: the thread the directory describes)
  #processDir(parent, process, view) {
    const name = String(view?.tid ?? process.pid), withTask = true;
    const node = this.#dir(parent, name, 'pid' + name, () => this.#entryNames(true), (entry, directory) => this.#entry(process, view, entry, directory, withTask), () => SELF_DIRS.length + 1);
    node.gone = () => this.k.processes.get(process.pid) !== process;
    return node;
  }
  // /proc/PID/task/TID: the thread's own view, without a task directory
  #threadDir(parent, process, task) {
    const name = String(task.tid);
    return this.#dir(parent, name, 'task' + process.pid + '/' + name, () => this.#entryNames(false), (entry, directory) => this.#entry(process, task, entry, directory, false), () => SELF_DIRS.length);
  }
  #entryNames(withTask) { return SELF_FILES.concat(withTask ? [] : ['children'], SELF_LINKS, SELF_DIRS, withTask ? ['task'] : []); }
  // the entry `name` of the directory of `process` (of its thread `task`, when the directory is that thread's own view)
  #entry(process, task, name, directory, withTask) {
    const k = this.k, pid = process.pid;
    if (k.processes.get(pid) !== process) return -3;   // the process was reaped while a descriptor kept its directory: ESRCH
    const key = pid + '/' + (task ? 'task/' + task.tid + '/' : '') + name, alive = () => k.processes.get(pid) === process, text = () => this.#text(process, task, name);
    if (name === 'comm') return this.#file(directory, name, key, text, {alive, write: bytes => this.#setName(process, task, bytes)});
    if (name === 'coredump_filter' || name === 'oom_score_adj') return this.#file(directory, name, key, text, {alive, write: bytes => this.#setNumber(process, name, bytes)});
    if (name === 'uid_map' || name === 'gid_map') return this.#file(directory, name, key, () => UID_MAP);
    if (SELF_FILES.includes(name) || name === 'children' && !withTask) return this.#file(directory, name, key, text, {alive});
    if (name === 'exe') return process.zombie || !process.exePath ? undefined : this.#link(directory, name, key, process.exePath);
    if (name === 'cwd' || name === 'root') return this.#cwdLink(directory, key, process, task, name);
    if (name === 'fd' || name === 'fdinfo') return this.#fdDirectory(directory, key, process, name === 'fdinfo');
    if (name === 'ns') return process.zombie ? undefined : this.#namespaceDirectory(directory, key);
    if (name === 'task' && withTask) return this.#taskDirectory(directory, key, process, task);
    return undefined;
  }
  // a write to comm names the thread (at most 15 bytes), as prctl(PR_SET_NAME) does; only a thread of the same process may
  #setName(process, task, bytes) {
    const caller = this.tree.caller;
    if (caller?.process !== process) return -22;
    const target = task ?? process.threads.get(process.pid) ?? caller, length = Math.min(bytes.length, 15);
    const name = bytes.subarray(0, length);
    target.comm = Uint8Array.from(name); target.name = new TextDecoder().decode(target.comm);
    return bytes.length;
  }
  #cwdLink(directory, key, process, task, which) {
    const context = (task ?? process.threads.get(process.pid) ?? process.threads.values().next().value)?.fs, target = context?.[which];
    if (process.zombie || !target) return undefined;
    return this.#link(directory, which, key, target === this.tree.root ? '/' : this.tree.path(target), () => target);
  }
  #taskDirectory(directory, key, process, only) {
    const threads = () => (only ? [only] : this.#tasks(process));
    return this.#dir(directory, 'task', key, () => threads().map(task => String(task.tid)), (name, node) => {
      const task = CANONICAL.test(name) ? process.threads.get(Number(name)) : undefined;
      return task && !task.dead && (!only || task === only) ? this.#threadDir(node, process, task) : undefined;
    }, () => threads().length);
  }
  #namespaceDirectory(directory, key) {
    return this.#dir(directory, 'ns', key, () => Object.keys(NAMESPACES), (name, node) => {
      if (!Object.hasOwn(NAMESPACES, name)) return undefined;
      return this.#link(node, name, key + '/' + name, name + ':[' + NAMESPACES[name] + ']', () => this.#namespaceObject(name));
    }, () => 0);
  }
  #namespaceObject(name) {
    const node = this.#blank('file', 0o444);
    node.synth = true; node.ino = NAMESPACES[name]; node.content = new Snapshot(() => '');
    node.statRecord = () => ({kind: 'file', mode: S_REG | 0o444, size: 0, blocks: 0, nlink: 1, ino: node.ino, dev: 4, rdev: 0, mtime: [0, 0], uid: this.k.uid, gid: this.k.gid});
    return node;
  }
  // ---- descriptors
  #descriptors(process) {
    const table = process.fds, out = [];
    for (let fd = 0, left = table.live; left > 0 && fd < table.limit; fd++) if (table.slots[fd]) { out.push(fd); left--; }
    return out;
  }
  #fdDirectory(directory, key, process, info) {
    return this.#dir(directory, info ? 'fdinfo' : 'fd', key, () => (process.zombie ? [] : this.#descriptors(process).map(String)), (entry, node) => {
      if (!CANONICAL.test(entry) || process.zombie) return undefined;
      const fd = Number(entry), description = process.fds.get(fd);
      if (!description) return undefined;
      const at = key + '/' + entry;
      return info ? this.#file(node, entry, at, () => this.#fdinfo(process, fd, description))
        : this.#link(node, entry, at, this.#linkText(description.file), () => description.file.node ?? this.#object(description.file, at));
    }, () => 0, 0o500);
  }
  // the text readlink gives for the object behind a descriptor, as Linux's d_path: the path of a file, kind:[inode] for the others
  #linkText(file) {
    if (file.node) return this.#pathOf(file);
    if (file.procPath) return file.procPath;
    if (file.kind === 'pipe') return 'pipe:[' + this.#objectId(file) + ']';
    if (file.kind === 'socket') return 'socket:[' + this.#objectId(file) + ']';
    if (file.kind === 'terminal') return '/dev/pts/0';
    if (file.kind === 'eventfd' || file.kind === 'timerfd') return 'anon_inode:[' + file.kind + ']';
    if (file.kind === 'epoll') return 'anon_inode:[eventpoll]';
    return 'anon_inode:[' + (file.kind ?? 'unknown') + ']';
  }
  // the inode number printed in pipe:[N] and socket:[N]: one per underlying object (both ends of a pipe name the same one)
  #objectId(file) { const object = file.procObject ?? file; let id = this.objectIds.get(object); if (!id) { id = 10000 + this.nextObjectId++; this.objectIds.set(object, id); } return id; }
  // the path a stored file is known by: its link still in the tree, else the name it was opened by (marked deleted)
  #pathOf(file) {
    const node = file.node, aliases = node.aliases;
    if (node.kind === 'dir' || node.synth) return node === this.tree.root ? '/' : this.tree.path(node);
    if (file.openedAs && aliases.has(file.openedAs)) return file.openedAs;
    const first = aliases.values().next().value;
    if (first && node.nlink > 0) return first;
    return (file.openedAs ?? first ?? '/') + ' (deleted)';
  }
  #fdinfo(process, fd, description) {
    const flags = description.flags | (process.fds.cloexec[fd] ? 0o2000000 : 0);
    const ino = description.file.node?.ino ?? 0;
    return `pos:\t${description.offset}\nflags:\t0${flags.toString(8)}\nmnt_id:\t0\nino:\t${ino}\n`;
  }
  // ---- contents
  #name(process, task) {
    const thread = task ?? this.#tasks(process).find(candidate => candidate.tid === process.pid) ?? this.#tasks(process)[0];
    return thread?.name !== undefined ? thread.name : defaultThreadName(process);
  }
  #masks(process, task) {
    const actions = process.signals, words = {ign: [0, 0], cgt: [0, 0]};
    for (let sig = 1; sig <= 64; sig++) {
      const low = actions.handler[(sig - 1) * 2], high = actions.handler[(sig - 1) * 2 + 1], word = (sig - 1) >>> 5, bit = 1 << ((sig - 1) & 31);
      if (low === 1 && !high) words.ign[word] |= bit; else if (low || high) words.cgt[word] |= bit;
    }
    return {blk: hex16(task?.mask?.[0] ?? 0, task?.mask?.[1] ?? 0), ign: hex16(words.ign[0], words.ign[1]), cgt: hex16(words.cgt[0], words.cgt[1])};
  }
  #mappings(process) {
    const space = process.space, rows = [];
    const source = space.va ? space.va.vmas : space.records;
    for (const row of source) {
      if (row.owner !== process.image && row.owner !== 0) continue;
      if (row.kernel || row.owner < 0) continue;
      rows.push(row);
    }
    return rows.sort((a, b) => a.start - b.start);
  }
  #limits(process) {
    const table = resourceLimits(process), unlimited = 2n ** 64n - 1n, show = (low, high) => { const value = BigInt(high) * 4294967296n + BigInt(low); return value === unlimited ? 'unlimited' : String(value); };
    const rows = LIMIT_ROWS.map(([name, units], resource) => {
      const [softLow, softHigh, hardLow, hardHigh] = table.get(resource) ?? [4294967295, 4294967295, 4294967295, 4294967295];
      return name.padEnd(25) + ' ' + show(softLow, softHigh).padEnd(20) + ' ' + show(hardLow, hardHigh).padEnd(20) + ' ' + units.padEnd(10);
    });
    return ['Limit'.padEnd(25) + ' ' + 'Soft Limit'.padEnd(20) + ' ' + 'Hard Limit'.padEnd(20) + ' ' + 'Units'.padEnd(10)].concat(rows, '').join('\n');
  }
  // a write to coredump_filter or oom_score_adj: a number as the text of the write gives it (decimal, 0x hex, leading-0 octal), up to the first white space or NUL
  #setNumber(process, leaf, bytes) {
    const text = new TextDecoder().decode(bytes.slice()).split(/[\s\0]/)[0], match = /^(0[xX][0-9a-fA-F]+|[+-]?[0-9]+)$/.exec(text);
    if (!match) return -22;
    const value = /^[+-]?0[0-7]+$/.test(text) ? parseInt(text, 8) : Number(text);
    if (leaf === 'coredump_filter') { if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) return -22; process.coredumpFilter = value; }
    else {
      if (!Number.isInteger(value) || value < -1000 || value > 1000) return -22;
      if (value < (process.oomScoreAdj ?? 0) && this.k.uid !== 0) return -13;   // lowering needs CAP_SYS_RESOURCE
      process.oomScoreAdj = value;
    }
    return bytes.length;
  }
  // the auxiliary vector the process was started with: pairs of 64-bit words (bytes, not text)
  #auxv(process) {
    const entries = process.auxv ?? [], bytes = new Uint8Array(entries.length * 16), view = new DataView(bytes.buffer);
    entries.forEach(([key, value], at) => {
      view.setUint32(at * 16, key >>> 0, true); view.setUint32(at * 16 + 4, Math.floor(key / 4294967296) >>> 0, true);
      view.setUint32(at * 16 + 8, value >>> 0, true); view.setUint32(at * 16 + 12, Math.floor(value / 4294967296) >>> 0, true);
    });
    return bytes;
  }
  // the pids of the children a thread forked (a process's children belong to its leader thread), each followed by a space, as Linux prints them
  #children(process, task) {
    if (task && task.tid !== process.pid) return '';
    return [...this.k.processes.values()].filter(child => child.ppid === process.pid).map(child => child.pid).sort((a, b) => a - b).map(pid => pid + ' ').join('');
  }
  #text(process, task, leaf) {
    const k = this.k, tasks = this.#tasks(process), name = this.#name(process, task), uid = k.uid, gid = k.gid;
    if (leaf === 'cmdline') return process.zombie ? '' : (process.argv ?? []).map(arg => arg + '\0').join('');
    if (leaf === 'environ') return process.zombie ? '' : (process.environ ?? []).map(entry => entry + '\0').join('');
    if (leaf === 'auxv') return process.zombie ? '' : this.#auxv(process);
    if (leaf === 'comm') return name + '\n';
    if (leaf === 'io') return NO_IO;
    if (leaf === 'limits') return this.#limits(process);
    if (leaf === 'mounts') return MOUNTS;
    if (leaf === 'mountinfo') return MOUNTINFO;
    if (leaf === 'oom_score') return '0\n';
    if (leaf === 'oom_score_adj') return (process.oomScoreAdj ?? 0) + '\n';
    if (leaf === 'coredump_filter') return (process.coredumpFilter ?? 0x33).toString(16).padStart(8, '0') + '\n';
    if (leaf === 'children') return this.#children(process, task);
    if (leaf === 'status') {
      const thread = task ?? tasks.find(t => t.tid === process.pid) ?? tasks[0], masks = this.#masks(process, thread), kb = Math.floor((process.space.inUse ?? 0) / 1024);
      return [`Name:\t${name}`, 'Umask:\t0022', `State:\t${process.zombie ? 'Z (zombie)' : 'R (running)'}`, `Tgid:\t${process.pid}`, 'Ngid:\t0', `Pid:\t${thread?.tid ?? process.pid}`,
        `PPid:\t${process.ppid ?? 0}`, 'TracerPid:\t0', `Uid:\t${uid}\t${uid}\t${uid}\t${uid}`, `Gid:\t${gid}\t${gid}\t${gid}\t${gid}`,
        'FDSize:\t64', 'Groups:\t', `NStgid:\t${process.pid}`, `NSpid:\t${thread?.tid ?? process.pid}`, `NSpgid:\t${process.group ?? process.pid}`,
        `NSsid:\t${process.session ?? process.pid}`, `VmPeak:\t${String(kb).padStart(8)} kB`, `VmSize:\t${String(kb).padStart(8)} kB`,
        `VmRSS:\t${String(kb).padStart(8)} kB`, `VmData:\t${String(kb).padStart(8)} kB`, 'VmStk:\t     132 kB', 'VmExe:\t       4 kB', 'VmLib:\t       0 kB', 'VmSwap:\t       0 kB', `Threads:\t${Math.max(1, tasks.length)}`, 'SigQ:\t0/63426', 'SigPnd:\t0000000000000000',
        'ShdPnd:\t0000000000000000', `SigBlk:\t${masks.blk}`, `SigIgn:\t${masks.ign}`, `SigCgt:\t${masks.cgt}`,
        'CapInh:\t0000000000000000', `CapPrm:\t${uid === 0 ? '000001ffffffffff' : '0000000000000000'}`,
        `CapEff:\t${uid === 0 ? '000001ffffffffff' : '0000000000000000'}`, 'CapBnd:\t000001ffffffffff', 'CapAmb:\t0000000000000000',
        'NoNewPrivs:\t0', 'Seccomp:\t0', 'Seccomp_filters:\t0', 'Cpus_allowed:\tf', 'Cpus_allowed_list:\t0-3', 'Mems_allowed:\t1',
        'Mems_allowed_list:\t0', 'voluntary_ctxt_switches:\t0', 'nonvoluntary_ctxt_switches:\t0', ''].join('\n');
    }
    if (leaf === 'stat') {
      const vsize = process.space.inUse ?? 0, fields = [task?.tid ?? process.pid, `(${name})`, process.zombie ? 'Z' : 'R', process.ppid ?? 0, process.group ?? process.pid,
        process.session ?? process.pid, 0, -1, process.zombie ? 4194308 : 4194304, 0, 0, 0, 0, 0, 0, 0, 0, 20, 0, tasks.length, 0, 0, vsize, Math.floor(vsize / PAGE),
        '18446744073709551615', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 17, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      return fields.join(' ') + '\n';
    }
    if (leaf === 'statm') {
      const pages = Math.floor((process.space.inUse ?? 0) / PAGE);
      return `${pages} ${pages} 0 0 0 ${pages} 0\n`;
    }
    if (leaf === 'maps') {
      if (process.zombie) return '';
      const rows = this.#mappings(process);
      return rows.length === 0 ? '' : rows.map(row => {
        const prot = row.prot ?? 0, perms = (prot & 1 ? 'r' : '-') + (prot & 2 ? 'w' : '-') + (prot & 4 ? 'x' : '-') + ((row.flags ?? 0) & 1 ? 's' : 'p');
        const mapped = typeof row.name === 'string' && row.name && row.name !== '[stack guard]' ? row.name : '';
        const head = `${hexAddress(row.start)}-${hexAddress(row.end)} ${perms} ${hexAddress(row.offset ?? 0)} 00:00 ${row.file?.node?.ino ?? 0} `;   // the prefix ends in a space, with or without a name
        return mapped ? head.padEnd(73) + mapped : head;
      }).join('\n') + '\n';
    }
    return '';
  }
}
