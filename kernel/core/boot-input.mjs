// Own the opaque initial CPU image; descriptor offsets remain the CPU accessor's job.
export function snapshotBootState(state,descriptor){
 if(state===null||state===undefined)return null;
 if(!(state instanceof Uint8Array)||state.byteLength!==descriptor?.cpuState?.size)return -22;
 return new Uint8Array(state);
}
export function validBootEpoch(epoch){return epoch===null||epoch===undefined||typeof epoch==='number'&&Number.isFinite(epoch)&&epoch>=0;}
