// core transport custody only; services supply original owners and closed-admission checks.
import {createSourceListenerV2,createSourceListenerV3} from './source-channel.mjs';
const Channel = globalThis.MessageChannel;
const residents = new WeakMap();
const requestFields = ['version', 'request', 'op', 'addressLow', 'addressHigh', 'length'];
const labels = Object.freeze({scope:'HOST_WIRE_ONLY',runtimeRequester:'OPEN',allocationGeneration:'OPEN',
 nativeEpoch:'OPEN',sourceCapability:0});
const word = value => Number.isInteger(value) && value >= 0 && value <= 4294967295;

export class SourceChannelError extends Error {
 constructor(code) {
  super('source channel ' + code.toLowerCase());this.name = 'SourceChannelError';this.code = code;
  this.scope = 'HOST_WIRE_ONLY';this.component = 'CONTROL_ONLY';this.sourceCapability = 0;
 }
}

export function sourceChannelMode(value) {
 if (value === undefined) return false;
 if (typeof value !== 'boolean' || value && typeof Channel !== 'function') {
  throw new SourceChannelError('CONFIG');
 }
 return value;
}

export function sourceChannelVersion(value, enabled) {
 if (value===undefined) return 1;
 if (![1,2,3].includes(value) || value>1 && !enabled) throw new SourceChannelError('CONFIG');
 return value;
}

export function sourceChannelRevision(kernel) {return residents.get(kernel)?.version ?? 1;}

export function matchesIssuedSourcePeerV2(kernel, task, peer) {
 return matchesIssuedSourcePeer(kernel, task, peer, 2);
}

export function matchesIssuedSourcePeerV3(kernel, task, peer) {
 return matchesIssuedSourcePeer(kernel, task, peer, 3);
}

function matchesIssuedSourcePeer(kernel, task, peer, revision) {
 const resident=residents.get(kernel),record=resident?.channels.get(task);
 return !!(resident&&resident.version===revision&&!resident.closed()&&record&&!record.retired&&
  record.peer===peer&&resident.owners.owns(record.owner));
}

export function bindSourceChannels(kernel, enabled, closed, fetch, version = 1, operations = null, effects = null) {
 if (!enabled) return;
 const resident = {owners:kernel.taskService.workers.sources, closed, fetch,
  channels:new WeakMap(), live:new Set(), version, operations, effects};
 residents.set(kernel, resident);
 const workers = kernel.taskService.workers, gone = workers.gone;
 workers.gone = function(index, serial, generation) {
  const lease = workers.leases[index];
  const accepted = gone.call(workers, index, serial, generation);
  // Logical owner retirement cannot close transport; original matched worker retirement can.
  if (accepted && lease) retireChannel(resident, lease.task);
  return accepted;
 };
}

function retireChannel(resident, task) {
 const record = resident.channels.get(task);
 if (!record || record.retired) return;
 closeChannel(resident, record);
 // Keep only a terminal reservation marker, never the ended callback/ports/owner closure.
 resident.channels.set(task, {retired:true});
}

function closeChannel(resident, record) {
 if (record.retired) return;
 record.retired = true;
 record.effects?.close();
 record.end?.();
 record.kernel.removeEventListener('message', record.listener);
 if (record.end) {
  record.kernel.removeEventListener('messageerror',record.end);
  record.kernel.removeEventListener('close',record.end);
 }
 record.kernel.close();record.peer.close();
 resident.live.delete(record);
 record.kernel = null;record.peer = null;record.listener = null;record.end = null;
}

export function closeSourceChannels(kernel) {
 const resident = residents.get(kernel);
 if (!resident) return;
 if (!resident.closed()) throw new SourceChannelError('LIVE');
 // closing transport is terminal admission only; memory/worker holds remain quarantined.
 for (const record of resident.live) closeChannel(resident, record);
}

function message(data) {
 return data && typeof data === 'object' && !Array.isArray(data) &&
  Object.keys(data).length === requestFields.length && requestFields.every(key => Object.hasOwn(data, key)) &&
  data.version === 1 && word(data.request) && data.request > 0 && data.op === 'fetch' &&
  word(data.addressLow) && word(data.addressHigh) && word(data.length) && data.length > 0 &&
  data.length <= 1048576;
}

function reply(port, request, code) {
 // Only bounded primitive DATA crosses the resident endpoint; no owner token or callback is serialized.
 try {port.postMessage({...labels, version:1, request, ok:false, code});}
 catch {port.close();}
}

export function sourceChannelFor(kernel, task) {
 const resident = residents.get(kernel);
 if (!resident) return undefined;
 if (resident.closed()) throw new SourceChannelError('POISONED');
 const owner = resident.owners.issue(task);
 const prior = resident.channels.get(task);
 // The peer endpoint may already be transferred; an original incarnation can reserve it only once.
 if (prior) throw new SourceChannelError('DUPLICATE');
 const {port1, port2} = new Channel();
 const record = {kernel:port1, peer:port2, retired:false, listener:null, end:null};
 if(resident.version>1)record.owner=owner;
 const legacy = event => {
  // A delivered event queued before close cannot revive ended endpoint custody.
  if (record.retired) return;
  const data = event.data, request = word(data?.request) ? data.request : 0;
  if (!message(data)) return reply(port1, request, 'MESSAGE');
  // Custody is the original channel/owner closure, never serial/cell/generation fields supplied by a caller.
  if (!resident.owners.owns(owner)) return reply(port1, request, 'OWNER');
  if (resident.closed()) return reply(port1, request, 'POISONED');
  // Resident019 authenticates original MM custody, but still refuses before a READ or guest byte access.
  try {resident.fetch(task, data.addressLow, data.addressHigh, data.length);}
  catch (error) {return reply(port1, request, typeof error?.code === 'string' ? error.code : 'POISONED');}
  // A callback return is not a lease/commit grant; this control-only carrier cannot issue source success.
  return reply(port1, request, 'UNBOUND_WRITERS');
 };
 const factory = resident.version===3 ? createSourceListenerV3 : createSourceListenerV2;
 const held = resident.version>1 ? factory(port1,task,resident.owners,resident.closed,resident.operations) : null;
 try {record.effects = resident.effects?.issue(task, port2, held) ?? null;}
 catch (cause) {held?.end();port1.close();port2.close();throw cause;}
 const listener = held?.listener ?? legacy;record.end = held?.end ?? null;
 if (held) {
  port1.addEventListener('messageerror',held.end);
  port1.addEventListener('close',held.end);
 }
 record.listener = listener;port1.addEventListener('message', listener);
 port1.start();
 if (typeof port1.unref === 'function') port1.unref();
 resident.channels.set(task, record);
 resident.live.add(record);
 return port2;
}

// the companion belongs to the original source peer/incarnation, never to matching frame fields.
export function instructionEffectsFor(kernel, task) {
 const resident = residents.get(kernel), record = resident?.channels.get(task);
 if (!record?.effects || record.retired || resident.closed()) return undefined;
 return record.effects.handle;
}
export function matchesIssuedInstructionEffectsV1(kernel, task, sourcePeer, handle) {
 const resident = residents.get(kernel), record = resident?.channels.get(task);
 return !!(record && !record.retired && resident.effects && record.peer === sourcePeer &&
  resident.effects.matches(task, sourcePeer, handle));
}

// Kernel-side DATA observation only: exact original custody is required, and nothing accepts this DATA as a run grant.
export function describeIssuedPreciseRunReservationV1(kernel, task, sourcePeer, handle) {
 const resident = residents.get(kernel);
 if (!matchesIssuedInstructionEffectsV1(kernel, task, sourcePeer, handle)) return null;
 return resident.effects.describePreciseRunReservationV1(task, sourcePeer, handle);
}

// No caller addresses or sequence enter this original held-READ observation, and it clears nothing.
export function observeIssuedPreciseFaultExitV2(kernel, task, sourcePeer, handle) {
 const resident = residents.get(kernel);
 if (!matchesIssuedInstructionEffectsV1(kernel, task, sourcePeer, handle)) return null;
 return resident.effects.observePreciseFaultExitV2(task, sourcePeer, handle);
}

