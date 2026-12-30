// Kernel is the only order writer; a worker acknowledges an observed version.
import { C } from './layout.mjs';
export const DROP = Object.freeze({ VERSION: 22, ACKNOWLEDGED: 23 });
export function publishDrop(words,base,lo,hi) {
  if(!Number.isInteger(lo)||!Number.isInteger(hi)||lo<0||hi<=lo||hi>4294967296)return -22;
  const previous=Atomics.load(words,base+DROP.VERSION)>>>0;if(previous>=4294967294)return -75;
  Atomics.store(words,base+DROP.VERSION,previous+1);
  if((Atomics.load(words,base+DROP.ACKNOWLEDGED)>>>0)!==previous){lo=Math.min(lo,words[base+C.dropLo]>>>0);hi=Math.max(hi,(words[base+C.dropHi]>>>0)||4294967296);}
  words[base+C.dropLo]=lo;words[base+C.dropHi]=hi===4294967296?0:hi;
  Atomics.store(words,base+C.drop,1);Atomics.store(words,base+DROP.VERSION,previous+2);return previous+2;
}
export function consumeDrop(words,base,sink) {
  for(let attempt=0;attempt<8;attempt++){
    const version=Atomics.load(words,base+DROP.VERSION)>>>0;if(version&1)continue;
    if(version===(Atomics.load(words,base+DROP.ACKNOWLEDGED)>>>0))return 0;
    const lo=words[base+C.dropLo]>>>0,rawHi=words[base+C.dropHi]>>>0,hi=rawHi||4294967296;
    if(version!==(Atomics.load(words,base+DROP.VERSION)>>>0))continue;
    sink(lo,hi);Atomics.store(words,base+DROP.ACKNOWLEDGED,version);return 1;
  }
  return -11;
}
