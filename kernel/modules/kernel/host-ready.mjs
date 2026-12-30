// One public factory composes the existing admitted adapters; no new dispatcher or service signature.
import {createHostPriorityOptions} from './host-priority.mjs';
import {createHostUmaskOptions} from './host-umask.mjs';

export function createHostReadyOptions({extendedSchedulerQueries = false} = {}) {
  const priority = createHostPriorityOptions({extendedSchedulerQueries});
  const umask = createHostUmaskOptions();
  return Object.freeze({
    syscallProfile: priority.syscallProfile,
    syscallModules: Object.freeze([...priority.syscallModules, ...umask.syscallModules]),
    syscallOwners: Object.freeze([...priority.syscallOwners, ...umask.syscallOwners]),
  });
}
