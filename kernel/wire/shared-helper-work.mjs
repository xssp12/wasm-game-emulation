// One actor facade coordinates bounded helper and translator writes.
const contexts = new WeakMap();
const mutations = new Set(['store', 'add', 'sub', 'and', 'or', 'xor', 'exchange', 'compareExchange', 'notify']);
function refuse(context, reason) {
  context.failed = true;
  throw new Error(`SHARED_HELPER_WORK: ${reason}`);
}
function synchronous(context, value) {
  if (value && typeof value.then === 'function') {
    // Consume a rejected native Promise without admitting a retained async write.
    if (value instanceof Promise) value.catch(() => {});
    refuse(context, 'asynchronous operation');
  }
  return value;
}
function live(context) {
  if (context.failed) refuse(context, 'poisoned facade');
}
function invokeOnce(context, method, operation, writing) {
  let called = false, accepting = true, result;
  try {
    synchronous(context, method.call(context.original, () => {
      live(context);
      if (!accepting || called) refuse(context, 'duplicate or late callback');
      called = true;
      context.writing = writing;
      try { result = synchronous(context, operation()); }
      catch (error) { context.failed = true; throw error; }
      finally { context.writing = false; }
    }));
    live(context);
    if (!called) refuse(context, 'skipped callback');
    return result;
  } catch (error) {
    context.failed = true;
    throw error;
  } finally { accepting = false; }
}
export function createThreadHelperSharedWorkV1(original) {
  if (original === null || original === undefined) return null;
  if (contexts.has(original)) return contexts.get(original).facade;
  if (typeof original.runUnit !== 'function' || typeof original.write !== 'function') {
    throw new TypeError('shared helper original runUnit/write facade');
  }
  const context = { original, run: original.runUnit, write: original.write,
    active: false, writing: false, failed: false, facade: null };
  const facade = Object.freeze({
    runUnit(operation) {
      live(context);
      if (context.active) refuse(context, 'reentrant unit');
      context.active = true;
      try { return invokeOnce(context, context.run, operation, false); }
      finally { context.active = false; }
    },
    write(operation) {
      live(context);
      if (!context.active || context.writing) refuse(context, 'write outside unit or reentrant write');
      return invokeOnce(context, context.write, operation, true);
    },
    // Inject these ports into families that cannot import the wire implementation.
    perform(operation) { return sharedHelperUnit(facade, operation); },
    wait(operation) { return sharedHelperWait(facade, operation); },
    atomics(port = Atomics) { return sharedHelperAtomics(facade, port); }
  });
  context.facade = facade;
  contexts.set(original, context);
  contexts.set(facade, context);
  return facade;
}
export function sharedHelperStartupUnit(original, operation) {
  const facade = createThreadHelperSharedWorkV1(original), context = contexts.get(facade);
  // Startup must inspect the captured original methods, including an already wrapped facade.
  for (const method of [context.run, context.write]) {
    const kind = Object.prototype.toString.call(method);
    if (kind === '[object AsyncFunction]' || kind === '[object GeneratorFunction]' ||
        kind === '[object AsyncGeneratorFunction]') throw new TypeError('shared startup coordinator');
  }
  return facade.runUnit(() => facade.write(operation));
}
export function sharedHelperUnit(original, operation) {
  const facade = createThreadHelperSharedWorkV1(original);
  if (!facade) return operation();
  const context = contexts.get(facade);
  live(context);
  // A nested bounded helper joins the translator's existing guarded write.
  if (context.writing) {
    try { return synchronous(context, operation()); }
    catch (error) { context.failed = true; throw error; }
  }
  return facade.runUnit(() => facade.write(operation));
}
export function sharedHelperWait(original, operation) {
  const facade = createThreadHelperSharedWorkV1(original);
  if (!facade) return operation();
  const context = contexts.get(facade);
  live(context);
  // indefinite waits and retry loops cannot be hidden inside a unit.
  if (context.active) refuse(context, 'wait inside unit');
  return synchronous(context, operation());
}
export function sharedHelperAtomics(original, atomics = Atomics) {
  const facade = createThreadHelperSharedWorkV1(original);
  if (!facade) return atomics;
  const wrapped = {};
  for (const name of ['load', ...mutations, 'wait', 'isLockFree']) {
    const method = atomics[name];
    if (typeof method !== 'function') continue;
    wrapped[name] = (...args) => {
      const operation = () => method.apply(atomics, args);
      if (name === 'wait') return sharedHelperWait(facade, operation);
      return mutations.has(name) ? sharedHelperUnit(facade, operation) : operation();
    };
  }
  return Object.freeze(wrapped);
}
