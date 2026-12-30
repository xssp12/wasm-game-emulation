// The guest has 48 canonical bits, populated mappings and no protection keys.
const WORD = 4294967296;
const unsigned = value => Number.isInteger(value) && value >= 0 && value < WORD;

function accessError() {
 const error = new TypeError('guest memory access');
 error.code = 'MEMORY_ACCESS';
 throw error;
}

function denied(low, high, access, mapped, present) {
 const error = 4 + (access === 'write' ? 2 : access === 'execute' ? 16 : 0) + present;
 const fault = Object.freeze({signal:11, code:mapped ? 2 : 1, addressLow:low,
  addressHigh:high, vector:14, error});
 return Object.freeze({status:-14, fault});
}

function noncanonical(high) {
 return high >= 0x8000 && high < 0xffff8000;
}

// The P bit of a page-fault error code is set at every address from TASK_SIZE_MAX (0x7ffffffff000, the last user page) up, and
// clear at every other unmapped user address: 5 for a read, 7 for a write, 21 for a fetch there.
function aboveUserRange(high, low) {
 return high > 0x7fff || high === 0x7fff && low >= 0xfffff000;
}

export function classifyGuestMemoryRangeV1(ranges, low, high, length, access) {
 // Only a caller defect throws (a word that is no u32, a zero or over-wide length, an unknown kind). Every (low, high) pair is an address a guest can form, so every such range is answered.
 if (!unsigned(low) || !unsigned(high) || !unsigned(length) || length === 0 || !['read','write','execute'].includes(access)) accessError();
 // a range that wraps past 2^64 (lastHigh reaches 2^32) starts in the kernel half (high word 0xffffffff); the CPU faults on its first byte before it reaches the wrap
 // (native Linux: SIGSEGV, SEGV_MAPERR, the first byte), so it is the kernel-half denial below and never reaches the mapping rows.
 const lastLow = low + length - 1, lastHigh = high + Math.floor(lastLow / WORD);
 if (noncanonical(high) || noncanonical(lastHigh)) {
  // A noncanonical memory operand raises #GP; Linux reports SI_KERNEL and a zero signal address.
  return Object.freeze({status:-14, fault:Object.freeze({signal:11, code:128,
   addressLow:0, addressHigh:0, vector:13, error:0})});
 }
 // Guest VMAs use the low canonical half; a sign-extended kernel address never aliases Wasm memory.
 if (high >= 0xffff8000) return denied(low, high, access, false, 1);
 const end = high * WORD + low + length;
 let cursor = high * WORD + low;
 for (const row of ranges) {
  if (row.end <= cursor) continue;
  if (row.start > cursor) break;
  const permission = access === 'read' ? 7 : access === 'write' ? 2 : 4;
  if (!(row.prot & permission)) {
   // Linux keeps PROT_NONE entries non-present even when the underlying physical page is resident.
   return denied(cursor >>> 0, Math.floor(cursor / WORD), access, true, row.prot === 0 ? 0 : 1);
  }
  cursor = Math.min(end, row.end);
  if (cursor === end) return Object.freeze({status:0, fault:null});
 }
 const cursorLow = cursor >>> 0, cursorHigh = Math.floor(cursor / WORD);
 return denied(cursorLow, cursorHigh, access, false, aboveUserRange(cursorHigh, cursorLow) ? 1 : 0);
}
