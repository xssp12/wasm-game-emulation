// Original endpoint-local resident episodes. Correlation DATA never authenticates another endpoint.
const labels = Object.freeze({scope:'HOST_WIRE_ONLY',runtimeRequester:'OPEN',allocationGeneration:'OPEN',
 nativeEpoch:'OPEN',sourceCapability:0,component:'EXPERIMENTAL_ENDPOINT_CPU'});
const word = value => Number.isInteger(value) && value>=0 && value<=4294967295;
const fields = {
 begin:['budget'],read:['acquireRequest','addressLow','addressHigh','length'],
 commit:['acquireRequest','result'],cancel:['acquireRequest'],poison:['acquireRequest'],
 store:['acquireRequest','addressLow','addressHigh','bytes']
};

function valid(data, revision) {
 if (!data || typeof data!=='object' || Array.isArray(data) || data.version!==revision ||
     !word(data.request) || !data.request || !Object.hasOwn(fields,data.op)) return false;
 const keys = ['version','request','op',...fields[data.op]];
 if (Reflect.ownKeys(data).length!==keys.length || !keys.every(key => Object.hasOwn(data,key))) return false;
 if (data.op==='begin') return Number.isSafeInteger(data.budget) && data.budget>0;
 if (!word(data.acquireRequest) || !data.acquireRequest) return false;
 if (data.op==='read') return word(data.addressLow) && word(data.addressHigh) &&
  Number.isInteger(data.length) && data.length>0 && data.length<=16;
 if (data.op==='store') return word(data.addressLow) && word(data.addressHigh) &&
  Array.isArray(data.bytes) && data.bytes.length>0 && data.bytes.length<=16 &&
  data.bytes.every(byte => Number.isInteger(byte) && byte>=0 && byte<=255);
 return true;
}

function reserveHeld(bridge, operations, version, privateReadFaults = false) {
 const current = bridge.heldEpisode();
 if (!current) {const error = new Error('Original held source required');error.code = 'EFFECTS_PHASE';throw error;}
 // Only the listener's original episode reaches these closed reservation operations.
 if (version === 4) return operations.reserveGenericInstructionEffectsV1(current);
 if (version === 3) return operations.reserveInstructionEffectsV3(current);
 if (version === 2) return operations.reserveInstructionEffectsV2(current);
 return operations.reserveInstructionEffectsV1(current, privateReadFaults);
}

function createListener(port, task, owners, closed, operations, revision) {
 let phase = 'IDLE', episode = null, acquired = 0, last = 0, ended = false;
 const owner = owners.issue(task);
 function poison() {
  phase = 'POISONED';
  if (episode) {try {operations.poison(episode);} catch { /* Original poison retains custody. */ }}
 }
 function end() {ended = true;if (episode) poison();}
 function send(request, body) {
  if (ended) return;
  try {port.postMessage({...labels,
    ...(revision===3 ? {component:'EXPERIMENTAL_ENDPOINT_CPU_STORE_VIEW'} : {}),
    version:revision,request,...body});}
  catch {poison();end();port.close();}
 }
 const refused = (request, code) => send(request,{ok:false,code});
 async function begin(data) {
  if (phase!=='IDLE') return refused(data.request,'BUSY');
  phase = 'BEGINNING';
  try {
   episode = await operations.begin(task,data.budget);
   if (ended || !owners.owns(owner) || closed()) {poison();return refused(data.request,'POISONED');}
   const description = describe(operations, episode, revision);acquired = data.request;phase = 'HELD';
   send(data.request,{ok:true,op:'acquired',acquireRequest:acquired,...description});
  } catch (error) {
   if (episode || closed()) poison();else phase = 'IDLE';
   refused(data.request,error.code ?? 'POISONED');
  }
 }
 function finish(data) {
  if (phase!=='HELD' || acquired!==data.acquireRequest) return refused(data.request,'EPISODE');
  phase = 'ENDING';
  try {
   if (data.op==='commit') operations.commit(episode,Object.freeze({...data.result}));
   else operations.cancel(episode);
   // Fulfillment means the original READ has actually ended; no ACK is sent merely for a posted request.
   episode = null;phase = 'IDLE';
   if (closed()) return refused(data.request,'POISONED');
   send(data.request,{ok:true,op:'released',acquireRequest:acquired});
  } catch (error) {poison();refused(data.request,error.code ?? 'POISONED');}
 }
 const listener = event => {
  const data = event.data, request = word(data?.request) ? data.request : 0;
  if (ended) return;
  if (!owners.owns(owner)) {if (episode) poison();return refused(request,'OWNER');}
  if (closed() || phase==='POISONED') return refused(request,'POISONED');
  if (!valid(data, revision)) {
   if (episode && data?.op==='commit') poison();
   return refused(request,'MESSAGE');
  }
  if (request<=last) return refused(request,'REPLAY');last = request;
  if (data.op==='store') return refused(request,'UNBOUND_STORE');
  if (data.op==='begin') {void begin(data);return;}
  if (data.op==='commit' || data.op==='cancel') {finish(data);return;}
  if (phase!=='HELD' || acquired!==data.acquireRequest) return refused(request,'EPISODE');
  if (data.op==='poison') {poison();return refused(request,'POISONED');}
  try {
   send(request,{ok:true,op:'read',acquireRequest:acquired,
    ...operations.read(episode,data.addressLow,data.addressHigh,data.length)});
  } catch (error) {if (closed()) poison();refused(request,error.code ?? 'POISONED');}
 };
 return {listener,end, heldEpisode() {
  // only this original listener can reveal its current episode to the resident companion.
  if (ended || phase !== 'HELD') return null;
  if (!owners.owns(owner) || closed()) {poison();const error = new Error('source owner');
   error.code = 'POISONED';throw error;}
  return episode;
 },reserveInstructionEffectsV1(privateReadFaults=false) {
  return reserveHeld(this, operations, 1, privateReadFaults);
 },reserveInstructionEffectsV2() {
  return reserveHeld(this, operations, 2);
 },reserveInstructionEffectsV3() {
  return reserveHeld(this, operations, 3);
 },reserveGenericInstructionEffectsV1() {
  return reserveHeld(this, operations, 4);
 }};
}

function describe(operations, episode, revision) {
 const description = operations.describe(episode);
 if (revision===2) return description;
 // Only the resident original hold supplies memory/view; request DATA cannot choose either.
 return {...description,storeViewData:operations.storeView(episode)};
}

export function createSourceListenerV2(port, task, owners, closed, operations) {
 return createListener(port, task, owners, closed, operations, 2);
}

export function createSourceListenerV3(port, task, owners, closed, operations) {
 return createListener(port, task, owners, closed, operations, 3);
}
