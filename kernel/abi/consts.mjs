// Public Linux x86-64 bit fields and ioctl identifiers. Dependencies: none.
export const OPEN = Object.freeze({ RDONLY: 0, WRONLY: 1, RDWR: 2, CREAT: 64,
  EXCL: 128, TRUNC: 512, APPEND: 1024, NONBLOCK: 2048, DIRECTORY: 65536,
  NOFOLLOW: 131072, CLOEXEC: 524288, PATH: 2097152 });
export const MAP = Object.freeze({ SHARED: 1, PRIVATE: 2, FIXED: 16, ANONYMOUS: 32, FIXED_NOREPLACE: 1048576 });
export const PROT = Object.freeze({ NONE: 0, READ: 1, WRITE: 2, EXEC: 4 });
export const CLONE = Object.freeze({ VM: 256, FS: 512, FILES: 1024, SIGHAND: 2048,
  VFORK: 16384, THREAD: 65536, SYSVSEM: 262144, SETTLS: 524288,
  PARENT_SETTID: 1048576, CHILD_CLEARTID: 2097152, CHILD_SETTID: 16777216 });
export const FUTEX = Object.freeze({ WAIT: 0, WAKE: 1, REQUEUE: 3, CMP_REQUEUE: 4,
  WAKE_OP: 5, WAIT_BITSET: 9, WAKE_BITSET: 10, PRIVATE: 128, REALTIME: 256 });
export const NTSYNC = Object.freeze({ CREATE_SEM: 0x40084e80, SEM_RELEASE: 0xc0044e81,
  WAIT_ANY: 0xc0284e82, WAIT_ALL: 0xc0284e83, CREATE_MUTEX: 0x40084e84,
  MUTEX_UNLOCK: 0xc0084e85, MUTEX_KILL: 0x40044e86, CREATE_EVENT: 0x40084e87,
  EVENT_SET: 0x80044e88, EVENT_RESET: 0x80044e89, EVENT_PULSE: 0x80044e8a,
  SEM_READ: 0x80084e8b, MUTEX_READ: 0x80084e8c, EVENT_READ: 0x80084e8d });
export const SIGNAL = Object.freeze({ KILL: 9, STOP: 19, CHLD: 17, PIPE: 13,
  ALRM: 14, USR1: 10, USR2: 12, RESTART: 0x10000000, SIGINFO: 4,
  ONSTACK: 0x08000000, NODEFER: 0x40000000, RESETHAND: 0x80000000 });
// Closed source-runtime outcomes, never Linux errno or a guest completion credential.
// Current dumpable profile reports SIGSEGV plus the core-status bit even with no stored core image.
export const SOURCE_FAULT = Object.freeze({ TERMINAL_PENDING: -4294967300, SIGSEGV_WAIT_STATUS: 139 });
