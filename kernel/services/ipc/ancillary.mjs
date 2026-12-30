// Credentials that travel with AF_UNIX messages (SCM_CREDENTIALS, SO_PASSCRED), kept beside the socket queue of services/ipc/socket.mjs.
// Linux rule (net/unix/af_unix.c, maybe_add_creds): a message carries the sender's credentials when the sender or the receiver has SO_PASSCRED at
// the time of the send, or when the sender gave them explicitly in an SCM_CREDENTIALS control message. A receiver with SO_PASSCRED gets them as an
// SCM_CREDENTIALS control message; a message without them reads as "nobody" (pid 0, uid and gid 65534). A stream read does not glue messages whose
// credentials differ.
// The queue records are owned by socket.mjs / unix.mjs, so the credentials of a message live in a side array of the RECEIVING socket, indexed by queue
// slot (`credStore`, created when the first message with credentials arrives). The one hook is a wrapper of UnixSocket.prototype.put that fills the
// slot of the message it has just queued: every message goes through put, so a stale entry of an earlier message is never read.
// SO_PASSCRED itself is stored by the option table (`socket.passcred`, services/ipc/unix-options.mjs) and inherited at connect (unix.mjs).
import {UnixSocket} from './unix.mjs';

export const NOBODY = Object.freeze({pid: 0, uid: 65534, gid: 65534});
const noCaller = () => null;
let callerOf = noCaller, ids = {uid: 0, gid: 0}, explicit = null, installed = false;

// callerOf() -> the process whose system call is running ({pid}) or null. `identity` is {uid, gid} of the guest user.
// UnixSocket (services/ipc/unix.mjs) queues every message through put(bytes, rights, address, sender, charge) on the RECEIVING socket; the wrapper below
// runs after it and fills the slot of the message that was just queued.
export function installCredentialStamps(caller, identity) {
  callerOf = caller; ids = identity;
  if (installed) return;
  installed = true;
  const queue = UnixSocket.prototype.put;
  UnixSocket.prototype.put = function put(bytes, rights, address, sender, charge) {
    queue.call(this, bytes, rights, address, sender, charge);
    const slots = this.messageSlots, slot = slots[(this.messageTail + slots.length - 1) & (slots.length - 1)];
    let creds = explicit;
    if (!creds && (sender.passcred || this.passcred)) {
      const caller = callerOf();
      creds = {pid: caller ? caller.pid : sender.pid, uid: ids.uid, gid: ids.gid};
    }
    if (creds || this.credStore) (this.credStore ??= new Array(slots.length).fill(null))[slot] = creds;
  };
}

// Run fn() with `creds` as the explicit credentials of every message it queues.
export function withCredentials(creds, fn) {
  if (!creds) return fn();
  explicit = creds;
  try { return fn(); } finally { explicit = null; }
}

// The credentials of the message `index` places behind the head of the receive queue of `socket`: {pid, uid, gid}, or null if none were attached.
export function credentialsOf(socket, index = 0) {
  const store = socket.credStore;
  if (!store || index >= socket.messageCount) return null;
  const slots = socket.messageSlots;
  return store[slots[(socket.messageHead + index) & (slots.length - 1)]];
}

export function sameCredentials(a, b) {
  return a === b || a !== null && b !== null && a.pid === b.pid && a.uid === b.uid && a.gid === b.gid;
}

// How many bytes of the receive queue one stream read may take: the messages from the head on whose credentials equal the head's.
export function gluedBytes(socket, limit) {
  const first = credentialsOf(socket, 0);
  let bytes = 0;
  for (let index = 0; index < socket.messageCount && bytes < limit; index++) {
    // A read ends with a message that carries rights; the credentials rule adds the other stop (a later message with rights is taken by a second step
    // of syscalls/messages.mjs, as the first step ends before it).
    if (index && !sameCredentials(first, credentialsOf(socket, index))) break;
    bytes += socket.message(index).length;
    if (socket.message(index).rights.length) break;
  }
  return Math.min(bytes, limit);
}
