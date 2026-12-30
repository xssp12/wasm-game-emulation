// The cleared facade borrows the same originals as legacy request views.
export function descriptorProvider(views) {
 const table = views.table;
 const original = token => {
  const description = views.originalDescriptions.get(token);
  return description && !description.closed && description.refs > 0 ? description : null;
 };
 const requireOriginal = token => {
  views.check();
  const description = original(token);
  if (!description) throw new TypeError('descriptor original description');
  return description;
 };
 return Object.freeze({
  limit() {views.check();return table.capacity();},
  reserve(count, minimum) {views.check();return table.reserve(count, minimum);},
  validateReservation(token) {views.check();return table.validateReservation(token);},
  ownsDescription(token) {views.check();return original(token) !== null;},
  prepare(token, descriptions, closeOnExec) {
   views.check();
   return table.prepare(token, descriptions.map(requireOriginal), closeOnExec);
  },
  publish(token) {views.check();return table.publish(token);},
  // Private dispatcher cleanup ends admitted claims even after the public request retires.
  cancel(token) {return table.cancel(token);},
  lookup(fd) {
   views.check();
   const description = table.get(fd);
   if (!description || description.closed || description.refs <= 0) return null;
   return {...views.state(description), generation: table.generation[fd],
    closeOnExec: table.cloexec[fd] !== 0};
  },
  retain(token) {return views.pin(requireOriginal(token), 2);},
  release(token) {
   const description = views.originalDescriptions.get(token);
   return description ? views.unpin(description, 2) : -9;
  },
  inspect(token) {return views.state(requireOriginal(token));},
  retire(fd, generation) {
   views.check();
   if (table.generation[fd] !== generation || !table.get(fd)) return {status: -9, detached: false};
   const status = table.close(fd);
   return {status, detached: table.generation[fd] !== generation};
  }
 });
}
