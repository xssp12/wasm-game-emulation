// Transient inode attributes. Durable Linux-volume encoding is a separate persistence gate.
const PATH_ONLY = 2097152;

function readAttributeName(k, call) {
  const address = k.uapi.pointer(call, 1);
  if (address <= 0) return -14;
  const name = call.task.mem.string(address, 256);
  if (typeof name === 'number') return name === -36 ? -34 : name;
  if (!name) return -34;
  return name;
}

function supportedAttributeName(name, refuse) {
  // Only the measured user namespace and ASCII byte names are currently supported.
  if (!name.startsWith('user.') || name.length === 5) return refuse('xattr.namespace');
  for (let index = 0; index < name.length; index++) {
    if (name.charCodeAt(index) > 127) return refuse('xattr.byte-name');
  }
  return name;
}

function attributeName(k, call, refuse) {
  const name = readAttributeName(k, call);
  return typeof name === 'number' ? name : supportedAttributeName(name, refuse);
}

function inode(k, call, mutate, refuse) {
  const description = call.task.process.fds.get(call.i32(0));
  if (!description || description.flags & PATH_ONLY) return -9;
  const node = description.file.node;
  if (!node) return description.file.kind === 'pipe' ? (mutate ? -1 : -61) : refuse('xattr.device');
  return checkedInode(node, mutate, refuse);
}

function checkedInode(node, mutate, refuse) {
  // A non-following user-attribute query on a link reports no attribute.
  if (!mutate && node.kind === 'symlink') return node;
  if (node.kind !== 'file' && node.kind !== 'dir') return refuse('xattr.inode-kind');
  // The general DAC/credential model is not inferred from owner-writable fixture files.
  if (!(node.mode & (mutate ? 128 : 256))) return refuse('xattr.permissions');
  return node;
}

function changed(k, node) {
  // Attribute changes enter the journal without changing file content or its mtime.
  node.dirty = true;
  node.writeSeq++;
  k.tree.mutationSeq++;
  for (const path of node.aliases) k.tree.changed.add(path);
}

function setAttribute(k, call, refuse) {
  // Prepare syscall arguments before descriptor or inode-state admission.
  const flags = call.u32(4);
  if (flags & ~3) return -22;
  const name = attributeName(k, call, refuse);
  if (typeof name === 'number') return name;
  const length = call.lo(3), address = k.uapi.pointer(call, 2), mem = call.task.mem;
  if (call.hi(3) || length > 65536) return -7;
  if (length && (address <= 0 || !mem.range(address, length))) return -14;
  let bytes;
  try {
    bytes = new Uint8Array(length);
  } catch {
    return -12;
  }
  // Copy before commit: caller writes and failed reads cannot mutate retained attribute bytes.
  if (length) {
    const status = mem.copyTo(address, bytes);
    if (status < 0) return status;
  }
  const node = inode(k, call, true, refuse);
  if (typeof node === 'number') return node;
  // CREATE wins for an existing name, REPLACE requires an existing name.
  const present = node.xattrs?.has(name) ?? false;
  if (present && flags & 1) return -17;
  if (!present && flags & 2) return -61;
  // the capacity of the guest volume follows tmpfs on the native host. A value up to 65,536 bytes is stored (above that the E2BIG above applies) and the oracle found no
  // limit on the number or total size of the values of a file.
  let attributes;
  try {
    attributes = node.xattrs ?? new Map();
  } catch {
    return -12;
  }
  attributes.set(name, bytes);
  node.xattrs = attributes;
  changed(k, node);
  return 0;
}

function getAttribute(k, call, refuse, source = null, admittedName = null) {
  // Name length/fault admission precedes FD lookup, including invalid/O_PATH descriptors.
  const name = admittedName ?? readAttributeName(k, call);
  if (typeof name === 'number') return name;
  const node = source ?? inode(k, call, false, refuse);
  if (typeof node === 'number') return node;
  const supported = supportedAttributeName(name, refuse);
  if (typeof supported === 'number') return supported;
  const bytes = node.xattrs?.get(name);
  if (!bytes) return -61;
  // A zero size is a length query and never touches the supplied destination.
  if (!call.lo(3) && !call.hi(3)) return bytes.length;
  if (!call.hi(3) && call.lo(3) < bytes.length) return -34;
  if (!bytes.length) return 0;
  const address = k.uapi.pointer(call, 2), mem = call.task.mem;
  if (address <= 0) return -14;
  if (!mem.range(address, bytes.length)) {
    // Partial-copy ownership is deferred; do not manufacture a copied-prefix success.
    return mem.range(address, 1) ? refuse('xattr.partial-copy') : -14;
  }
  const status = mem.copyFrom(address, bytes);
  return status < 0 ? status : bytes.length;
}

export function registerXattrs(k, put) {
  const reported = new Set();
  const refuse = feature => {
    if (!reported.has(feature)) {
      reported.add(feature);
      k.emit({type: 'unsupported', code: 'UNIMPLEMENTED', feature});
      k.ports.events?.log?.('warning', feature + ' is unimplemented');
    }
    return -38;
  };
  put(190, call => setAttribute(k, call, refuse));
  put(193, call => getAttribute(k, call, refuse));
  for (const number of [191, 192]) put(number, call => {
    // Preserve the admitted name across later path resolution; do not reread mutable caller bytes.
    const name = readAttributeName(k, call);
    if (typeof name === 'number') return name;
    const address = k.uapi.pointer(call, 0);
    if (address <= 0) return -14;
    const path = call.task.mem.string(address);
    if (typeof path === 'number') return path;
    const resolved = k.tree.resolve(path, call.task.fs.cwd, number === 191);
    if (typeof resolved === 'number') return resolved;
    const node = checkedInode(resolved, false, refuse);
    return typeof node === 'number' ? node : getAttribute(k, call, refuse, node, name);
  });
  put(199, call => {
    const node = inode(k, call, true, refuse);
    if (typeof node === 'number') return node;
    const name = attributeName(k, call, refuse);
    if (typeof name === 'number') return name;
    if (!node.xattrs?.has(name)) return -61;
    node.xattrs.delete(name);
    changed(k, node);
    return 0;
  });
}
