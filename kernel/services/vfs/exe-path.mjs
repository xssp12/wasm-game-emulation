// /proc/PID/exe, the path a process was started or exec'd from, canonical as Linux reports it:
// absolute, without `.` or `..`, with every symlink resolved (the directories' and the file's own). Computed once, at start and at exec,
// from the path and the working directory of that moment. Programs find their data directory through it.
export function canonicalPath(tree, path, cwd = tree.root) {
  if (typeof path !== 'string' || !path) return null;
  for (let hops = 0; hops < 40; hops++) {
    const slash = path.lastIndexOf('/'), directoryPart = slash < 0 ? '.' : path.slice(0, slash) || '/', base = path.slice(slash + 1);
    if (!base || base === '.' || base === '..') return null;
    const directory = tree.resolve(directoryPart, cwd, true);
    if (typeof directory === 'number' || directory.kind !== 'dir') return null;
    const node = tree.resolve(base, directory, false);
    if (typeof node === 'number') return null;
    if (node.kind !== 'symlink') { const at = tree.path(directory); return (at === '/' ? '' : at) + '/' + base; }
    path = node.target; cwd = directory;
  }
  return null;                                                   // a symlink loop: no answer, as a failed exec would have had
}
