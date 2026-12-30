// Copy and validate timespec before futex word/bitset checks on both paths.
export function futexTime(mem,pointer,out,pairedDeadline=false){
 if(!mem.range(pointer,16))return -14;
 mem.pair(pointer,out);const seconds=(out[1]|0)*4294967296+out[0];
 mem.pair(pointer+8,out);const nanos=(out[1]|0)*4294967296+out[0];
 if(seconds<0||nanos<0||nanos>=1000000000)return -22;
 // Realtime conversion subtracts whole seconds before scaling the remaining delta.
 if(!Number.isSafeInteger(seconds)||!pairedDeadline&&!Number.isSafeInteger(seconds*1000000000+nanos))return -22;
 out[0]=seconds;out[1]=nanos;return 0;
}
