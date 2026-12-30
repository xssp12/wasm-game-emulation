// Mechanical ABI1 adapter; the actual requester FS association stays core-owned.
import {registerSyscallModule} from '../../core/syscall-modules.mjs';
import component from './filesystem-context.mjs';

export function createHostUmaskOptions() {
  const definition = registerSyscallModule({
    abi: 1,
    id: 'kernel3-linux-umask-host-v1',
    requires: ['scalarArguments', 'localFilesystemState'],
    handlers: [{
      number: 95,
      variant: 'linux',
      handle(context, a0, a1, a2, a3, a4, a5) {
        // The component's thread parameter is unnecessary for this request-bound service.
        const filesystem = {
          exchangeUmask(_thread, mask) { return context.services.exchangeUmask(mask); },
        };
        return component.handlers[0].handle({filesystem}, context.argumentU32(0));
      },
    }],
  });
  return Object.freeze({
    syscallModules: Object.freeze([definition]),
    syscallOwners: Object.freeze([Object.freeze({number: 95, variant: 'linux', owner: definition.id})]),
  });
}
