// How much address space a program starts with.
import {MAP} from '../abi/consts.mjs';
import {VaLayer} from '../services/mm/va-layer.mjs';
export function memoryPolicy({isolated=false,shared=false,type=2}={}){
 if(isolated)return {pages:65536,shared:false};if(shared&&type===3)return {pages:65536,shared:true};
 return {pages:65536,shared:false,translated:false};   // programs get addresses below 4 GiB only
}

export function createImageSpace(kernel, spec, elf) {
 const policy = memoryPolicy({shared: kernel.sharedSpace, type: elf.type, isolated: !!spec.isolated});
 if (policy.shared && kernel.serviceSpace) return kernel.serviceSpace;
 const space = kernel.newSpace(policy.pages, 2, policy.translated === true);   // translated images may share a memory
 if (typeof space === 'number') return space;
 if (policy.translated) new VaLayer(space);   // attaches itself as space.va
 if (policy.shared || spec.isolated) {
  for (let page = 0; page < 2; page++) {
   // These are the emulator's own compatibility pages, not Linux guest VMAs.
   const result = space.mapInternal(0, 2147352576 + page * 4096, 4096, page ? 3 : 1,
    MAP.FIXED | MAP.ANONYMOUS, '[kuser]', null, 0, true);
   if (result < 0) {kernel.releaseSpace(space);return result;}
  }
 }
 if (policy.shared) kernel.serviceSpace = space;
 return space;
}
