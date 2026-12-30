// Linux's encoded signed twelve-bit operands; validate before any atomic effect.
export function wakeOperation(encoded,out){
 const operation=encoded>>>28,compare=(encoded>>>24)&15;if((operation&7)>4||compare>5)return -38;
 let argument=(encoded>>>12)&4095,operand=encoded&4095;if(argument&2048)argument-=4096;if(operand&2048)operand-=4096;
 if(operation&8){if(argument<0||argument>31)return -22;argument=1<<argument;}
 out[0]=operation&7;out[1]=argument;out[2]=compare;out[3]=operand;return 0;
}
export function atomicWakeOperation(words,index,decoded,atomics=Atomics){
 const arg=decoded[1];switch(decoded[0]){case 0:return atomics.exchange(words,index,arg);case 1:return atomics.add(words,index,arg);case 2:return atomics.or(words,index,arg);case 3:return atomics.and(words,index,~arg);case 4:return atomics.xor(words,index,arg);}return 0;
}
export function wakeCompare(old,decoded){const value=decoded[3];switch(decoded[2]){case 0:return old===value;case 1:return old!==value;case 2:return old<value;case 3:return old<=value;case 4:return old>value;case 5:return old>=value;}return false;}
