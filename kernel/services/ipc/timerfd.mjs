// A disarmed timer capability; arming needs the kernel's existing authoritative timer service.
import {WatchSource} from '../../core/watch-index.mjs';

export class TimerDescriptor {
  constructor(clockId, uid, gid, refuse) {
    this.kind = 'timerfd';
    this.clockId = clockId;
    this.ownerUid = uid;
    this.ownerGid = gid;
    this.source = new WatchSource();
    this.seekable = false;
    this.closed = false;
    this.state = new Uint8Array(32);
    this.refuse = refuse;
  }

  ioAdmission(write, count, positional) {
    // Positional I/O is refused even at count zero; no buffer is accessed.
    if (positional) return -29;
    return write || count < 8 ? -22 : -11;
  }

  seek(whence) {
    // anon-inode noop seek ignores its offset for every accepted whence.
    return whence < 0 || whence > 4 ? -22 : 0;
  }

  // The vector route is explicitly unavailable until it has been compared with Linux.
  vectorAdmission() { return this.refuse('timerfd.vector-io'); }

  // sendfile output cannot fall through to an absent method or silently consume its input.
  write() { return this.refuse('timerfd.write-transfer'); }

  pollMask() { return 0; }

  stat() {
    // Virtual metadata uses the guest device/owner model, not a native host inode.
    return {kind: 'timerfd', mode: 384, size: 0, nlink: 1, ino: 0, dev: 2049, rdev: 0,
      uid: this.ownerUid, gid: this.ownerGid, mtime: [0, 0]};
  }

  release() {
    this.closed = true;
    this.source.change(1 | 16);
  }
}
