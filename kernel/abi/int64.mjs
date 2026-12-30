// Number-pair integer codecs; unsafe conversions return an error value. No imports.
const BASE = 4294967296;
export function toUnsigned(lo, hi) {
  const result = (hi >>> 0) * BASE + (lo >>> 0);
  return Number.isSafeInteger(result) ? result : NaN;
}
export function toSigned(lo, hi) {
  const result = (hi | 0) * BASE + (lo >>> 0);
  return Number.isSafeInteger(result) ? result : NaN;
}
export function fromNumber(value, out) {
  if (!Number.isSafeInteger(value)) return -75;
  const high = Math.floor(value / BASE);
  out[0] = value - high * BASE; out[1] = high >>> 0;
  return 0;
}
export function putPair(bytes, offset, lo, hi) {
  if (!Number.isInteger(offset) || offset < 0 || offset + 8 > bytes.length) return -14;
  for (let byte = 0; byte < 4; byte++) {
    bytes[offset + byte] = lo >>> (8 * byte);
    bytes[offset + 4 + byte] = hi >>> (8 * byte);
  }
  return 0;
}
export function getPair(bytes, offset, out) {
  if (!Number.isInteger(offset) || offset < 0 || offset + 8 > bytes.length) return -14;
  let low = 0, high = 0;
  for (let byte = 0; byte < 4; byte++) {
    low |= bytes[offset + byte] << (8 * byte);
    high |= bytes[offset + 4 + byte] << (8 * byte);
  }
  out[0] = low >>> 0; out[1] = high >>> 0;
  return 0;
}
// Long division in16-bit limbs keeps every intermediate below2^53.
export function divideUnsigned(lo,hi,divisor,out){
 if(!Number.isInteger(divisor)||divisor<=0||divisor>4294967295||!out||out.length<2)return -22;
 let quotient=0,remainder=0;
 for(let limb=3;limb>=0;limb--){const word=limb>=2?hi:lo,part=(word>>>((limb&1)*16))&65535;
  const wide=remainder*65536+part,digit=Math.floor(wide/divisor);remainder=wide-digit*divisor;quotient=quotient*65536+digit;
  if(!Number.isSafeInteger(quotient))return -75;}
 out[0]=quotient;out[1]=remainder;return 0;
}
