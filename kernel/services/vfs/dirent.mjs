// Linux directory entry type values, shared by records and adapter inspection.
const types=Object.freeze({__proto__:null,fifo:1,char:2,dir:4,block:6,file:8,symlink:10,socket:12});
export function direntType(kind){return types[kind]??0;}
