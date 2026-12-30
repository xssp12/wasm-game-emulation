// The kernel is built with these definitions; nothing is added later.
import {createHostReadyOptions} from './kernel/host-ready.mjs';
import {createRefusals} from './refusals.mjs';
import {createMoreRefusals} from './more-refusals.mjs';
import {installSyscallModules} from '../core/syscall-modules.mjs';

export function installDefaultModules(kernel, supplied, owners, profile) {
 if (supplied !== undefined) return installSyscallModules(kernel, supplied, owners ?? [], profile);
 const selectors = createHostReadyOptions({extendedSchedulerQueries: profile?.extendedSchedulerQueries ?? false});
 const batch = createRefusals(), breadth = createMoreRefusals();
 // Concatenate both arrays; spreading option objects would silently drop a bundle.
 const definitions = [...selectors.syscallModules,
  ...batch.syscallModules, ...breadth.syscallModules];
 const ownership = owners ?? [...selectors.syscallOwners, ...batch.syscallOwners, ...breadth.syscallOwners];
 return installSyscallModules(kernel, definitions, ownership, profile ?? selectors.syscallProfile);
}
