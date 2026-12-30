// Declarative UAPI records; each codec owns its view cache. Imports: pair codec.
import { putPair, getPair } from './int64.mjs';
const record = (size, fields, ctype) => Object.freeze({ size,
  fields: Object.freeze(fields.map(field => Object.freeze(field))), ctype });
export const TABLES = Object.freeze({
  timespec: record(16, [['tv_sec', 0, 'i64'], ['tv_nsec', 8, 'i64']], 'struct timespec'),
  timeval: record(16, [['tv_sec', 0, 'i64'], ['tv_usec', 8, 'i64']], 'struct timeval'),
  iovec: record(16, [['iov_base', 0, 'u64'], ['iov_len', 8, 'u64']], 'struct iovec'),
  pollfd: record(8, [['fd', 0, 'i32'], ['events', 4, 'u16'], ['revents', 6, 'u16']], 'struct pollfd'),
  epoll_event: record(12, [['events', 0, 'u32'], ['data', 4, 'u64']], 'struct epoll_event'),
  msghdr: record(56, [['msg_name', 0, 'u64'], ['msg_namelen', 8, 'u32'],
    ['msg_iov', 16, 'u64'], ['msg_iovlen', 24, 'u64'], ['msg_control', 32, 'u64'],
    ['msg_controllen', 40, 'u64'], ['msg_flags', 48, 'i32']], 'struct msghdr'),
  cmsghdr: record(16, [['cmsg_len', 0, 'u64'], ['cmsg_level', 8, 'i32'], ['cmsg_type', 12, 'i32']], 'struct cmsghdr'),
  sockaddr_un: record(110, [['sun_family', 0, 'u16'], ['sun_path', 2, 'u8', 108]], 'struct sockaddr_un'),
  dirent64: record(19, [['d_ino', 0, 'u64'], ['d_off', 8, 'i64'],
    ['d_reclen', 16, 'u16'], ['d_type', 18, 'u8']], 'dirent header'),
  stat: record(144, [['st_dev', 0, 'u64'], ['st_ino', 8, 'u64'], ['st_nlink', 16, 'u64'],
    ['st_mode', 24, 'u32'], ['st_uid', 28, 'u32'], ['st_gid', 32, 'u32'], ['st_rdev', 40, 'u64'],
    ['st_size', 48, 'i64'], ['st_blksize', 56, 'i64'], ['st_blocks', 64, 'i64'],
    ['st_atim.tv_sec', 72, 'i64'], ['st_atim.tv_nsec', 80, 'i64'],
    ['st_mtim.tv_sec', 88, 'i64'], ['st_mtim.tv_nsec', 96, 'i64'],
    ['st_ctim.tv_sec', 104, 'i64'], ['st_ctim.tv_nsec', 112, 'i64']], 'struct stat'),
  utsname: record(390, [['sysname', 0, 'u8', 65], ['nodename', 65, 'u8', 65],
    ['release', 130, 'u8', 65], ['version', 195, 'u8', 65], ['machine', 260, 'u8', 65],
    ['domainname', 325, 'u8', 65]], 'struct utsname'),
  rlimit: record(16, [['rlim_cur', 0, 'u64'], ['rlim_max', 8, 'u64']], 'struct rlimit'),
  rusage: record(144, [['ru_utime.tv_sec', 0, 'i64'], ['ru_utime.tv_usec', 8, 'i64'],
    ['ru_stime.tv_sec', 16, 'i64'], ['ru_stime.tv_usec', 24, 'i64'],
    ...['ru_maxrss','ru_ixrss','ru_idrss','ru_isrss','ru_minflt','ru_majflt','ru_nswap',
      'ru_inblock','ru_oublock','ru_msgsnd','ru_msgrcv','ru_nsignals','ru_nvcsw','ru_nivcsw']
      .map((name, i) => [name, 32 + i * 8, 'i64'])], 'struct rusage'),
  itimerval: record(32, [['it_interval.tv_sec', 0, 'i64'], ['it_interval.tv_usec', 8, 'i64'],
    ['it_value.tv_sec', 16, 'i64'], ['it_value.tv_usec', 24, 'i64']], 'struct itimerval'),
  ntsync_sem: record(8, [['count', 0, 'u32'], ['max', 4, 'u32']], 'struct ntsync_sem_args'),
  ntsync_mutex: record(8, [['owner', 0, 'u32'], ['count', 4, 'u32']], 'struct ntsync_mutex_args'),
  ntsync_event: record(8, [['manual', 0, 'u32'], ['signaled', 4, 'u32']], 'struct ntsync_event_args'),
  ntsync_wait: record(40, [['timeout', 0, 'u64'], ['objs', 8, 'u64'], ['count', 16, 'u32'],
    ['index', 20, 'u32'], ['flags', 24, 'u32'], ['owner', 28, 'u32'],
    ['alert', 32, 'u32'], ['pad', 36, 'u32']], 'struct ntsync_wait_args')
});

function makeCodec(table) {
  const views = new WeakMap();
  function view(storage) {
    let v = views.get(storage);
    if (!v) { v = new DataView(storage.buffer, storage.byteOffset, storage.byteLength); views.set(storage, v); }
    return v;
  }
  function bounds(storage, position) {
    return storage instanceof Uint8Array && Number.isInteger(position) && position >= 0 &&
      position <= storage.length - table.size;
  }
  function read(storage, position, target) {
    if (!bounds(storage, position)) return -14;
    const v = view(storage);
    for (let fieldIndex = 0; fieldIndex < table.fields.length; fieldIndex++) {
      const field = table.fields[fieldIndex];
      const name = field[0], offset = field[1], type = field[2], count = field[3] ?? 1;
      const p = position + offset;
      if (type.endsWith('64')) {
        const pair = target[name] ?? (target[name] = [0, 0]); getPair(storage, p, pair);
      } else if (count > 1) {
        const array = target[name] ?? (target[name] = new Uint8Array(count));
        for (let octet = 0; octet < count; octet++) array[octet] = storage[p + octet];
      } else target[name] = type === 'i32' ? v.getInt32(p, true) :
        type === 'u32' ? v.getUint32(p, true) : type === 'u16' ? v.getUint16(p, true) : v.getUint8(p);
    }
    return 0;
  }
  function write(storage, position, source) {
    if (!bounds(storage, position)) return -14;
    if (!validSource(source, table.fields)) return -22;
    const v = view(storage);
    storage.fill(0, position, position + table.size);
    for (let fieldIndex = 0; fieldIndex < table.fields.length; fieldIndex++) {
      const field = table.fields[fieldIndex];
      const name = field[0], offset = field[1], type = field[2], count = field[3] ?? 1;
      const p = position + offset, value = source[name];
      if (value === undefined) continue;
      if (type.endsWith('64')) putPair(storage, p, value[0], value[1]);
      else if (count > 1) { for (let octet = 0; octet < count; octet++) storage[p + octet] = value[octet]; }
      else if (type === 'i32') v.setInt32(p, value, true);
      else if (type === 'u32') v.setUint32(p, value, true);
      else if (type === 'u16') v.setUint16(p, value, true);
      else v.setUint8(p, value);
    }
    return 0;
  }
  return Object.freeze({ ...table, read, write });
}
function validSource(source, fields) {
  if (!source || typeof source !== 'object') return false;
  for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex++) {
    const field = fields[fieldIndex], item = source[field[0]];
    if (item === undefined) continue;
    const type = field[2], width = field[3] ?? 1;
    if (type.endsWith('64')) {
      if (!item || item.length !== 2 || !Number.isInteger(item[0]) || !Number.isInteger(item[1]) ||
          item[0] < 0 || item[1] < 0 || item[0] > 4294967295 || item[1] > 4294967295) return false;
    } else if (width > 1) {
      if (!item || item.length !== width) return false;
      for (let octet = 0; octet < width; octet++) if (!Number.isInteger(item[octet]) || item[octet] < 0 || item[octet] > 255) return false;
    } else {
      const low = type === 'i32' ? -2147483648 : 0;
      const high = type === 'i32' ? 2147483647 : type === 'u32' ? 4294967295 : type === 'u16' ? 65535 : 255;
      if (!Number.isInteger(item) || item < low || item > high) return false;
    }
  }
  return true;
}
export function createLayouts() {
  return Object.freeze(Object.fromEntries(Object.entries(TABLES).map(([name, table]) => [name, makeCodec(table)])));
}
