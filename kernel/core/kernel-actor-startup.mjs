import {sharedHelperStartupUnit, sharedHelperUnit} from '../wire/shared-helper-work.mjs';
const originalActors = new WeakMap();

export function kernelActorIdentityV1(kernel) {return originalActors.get(kernel)?.identity ?? null;}
export function kernelActorMutationV1(kernel, operation) {
 const actor = originalActors.get(kernel);
 if (!actor) throw new TypeError('original kernel actor required');
 return sharedHelperUnit(actor.coordinator, operation);
}

export function startKernelActor(Kernel, options, originalCoordinator) {
 // this guards constructor writes only; it grants no post-startup actor or source admission.
 if (!originalCoordinator) throw new TypeError('kernel startup coordinator');
 for (const name of ['runUnit','write']) {
  const method=originalCoordinator[name];
  const kind=Object.prototype.toString.call(method);
  if (typeof method!=='function' || kind==='[object AsyncFunction]' ||
      kind==='[object GeneratorFunction]' || kind==='[object AsyncGeneratorFunction]') {
   throw new TypeError('kernel startup coordinator');
  }
 }
 // Begin the original unit before any HostKernel control/ledger/clock/shared-handle initialization.
 return sharedHelperStartupUnit(originalCoordinator, () => {
  const kernel = new Kernel(options);
  originalActors.set(kernel, {coordinator:originalCoordinator, identity:Object.freeze({})});
  return kernel;
 });
}
