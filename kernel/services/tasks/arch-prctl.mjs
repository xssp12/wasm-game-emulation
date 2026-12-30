// Architectural bases use exact words; guest output uses original admission.
export function archControl(kernel, call) {
 const operation=call.u32(0), cpu=call.task.cpu;
 if(operation===4097||operation===4098){
  const low=call.lo(1)>>>0, high=call.hi(1)>>>0;
  // TASK_SIZE_MAX excludes the final userspace guard page at 0x7ffffffff000.
  if(high>32767||high===32767&&low>=4294963200)return -1;
  return cpu.writeBase(operation===4098?'fsBase':'gsBase',low,high);
 }
 if(operation===4099||operation===4100){
  const pointer=kernel.uapi.pointer(call,1), memory=call.task.mem;
  if(pointer<=0||!memory.range(pointer,8,'write'))return -14;
  const status=cpu.readBase(operation===4099?'fsBase':'gsBase',kernel.uapi.pair);
  return status<0?status:memory.putPair(pointer,kernel.uapi.pair);
 }
 // GET_CPUID exposes the enabled default instruction policy.
 if(operation===4113)return 1;
 return -22;
}
