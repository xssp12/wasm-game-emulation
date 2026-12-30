// Linux memfd names allow at most 249 bytes before NUL. Each inspected byte is copied through guest admission.
export function checkMemfdName(memory, address) {
 if (address <= 0) return -14;
 for (let n = 0; n < 250; n++) {
  const status = memory.copyTo(address + n, memory.staging, 0, 1);
  if (status < 0) return status;
  if (memory.staging[0] === 0) return 0;
 }
 return -22;
}
