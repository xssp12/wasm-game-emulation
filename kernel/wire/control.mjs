export const CONTROL = Object.freeze({ PARKED: -4294967297, STOP: -4294967298, RESUME: -4294967299 });
export const THREAD_CONTROL = Object.freeze({ CONTINUE: 0, RESUME: 1, STOP: 2, PARKED: 3 });
export const CLOCK_REQUEST = 0x46574301;
export const FAULT_REQUEST = 0x46574302;
export const INTERRUPT_REQUEST = 0x46574303;
export const REALTIME_REQUEST = 0x46574304;
export const PAGE_EVENT = Object.freeze({ WORKER_GONE: 1 });
export const DIAGNOSTIC = Object.freeze({ passes: 16, requests: 17, failures: 18, idleUs: 19, gapCount: 20, gapMsTotal: 21, gapMsMax: 22, workersGone: 23, maxLatencyUs: 24 });
export function packedGone(index, serial) {
  if (!Number.isInteger(index) || index < 0 || index >= 1024 || !Number.isInteger(serial) || serial < 1 || serial > 65535) return -75;
  return (index << 16) | serial;
}

// Known diagnostics occupy16..24;25..31 stay reserved and are returned as raw
// words until a reviewed writer is assigned. All counters wrap as unsigned32.
export function readDiagnostics(view,out){
 if(!out||out.length<16)return -22;
 for(let position=0;position<16;position++)out[position]=Atomics.load(view.words,16+position)>>>0;
 return 0;
}
