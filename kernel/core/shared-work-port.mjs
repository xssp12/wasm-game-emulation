// Core accepts an original actor coordinator port without importing wire ownership.
export function sharedWorkPort(sharedWork = null) {
  if (sharedWork === null) return null;
  if (typeof sharedWork.perform !== 'function') throw new TypeError('shared helper perform port');
  return sharedWork.perform.bind(sharedWork);
}
export function sharedWaitPort(sharedWork = null) {
  if (sharedWork === null) return null;
  if (typeof sharedWork.wait !== 'function') throw new TypeError('shared helper wait port');
  return sharedWork.wait.bind(sharedWork);
}
