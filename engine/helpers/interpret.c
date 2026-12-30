// The interpreter for code that has not run often enough to be worth compiling. A program executes most of its code only a few times (start-up
// code above all), and compiling an instruction costs as much as interpreting it some dozens of times.
//
// It keeps nothing of its own: registers, lazy flags and memory are used exactly as the compiled code uses them, so the two can call each other
// at any instruction. From the Intel SDM, volume 2. An instruction that is not here is left to the compiler.
#include <wasm_simd128.h>
enum { COUNTS = 4096, COUNT_BITS = 17, WARM = 3272, STARTS = 3328, NESTED = 128, CODE_COPY = 3280, MAX_CALLS = 600, EXECUTABLE = 4, TWO_READ = 16, TWO_WRITE = 32 };
#define INLINE static inline __attribute__((always_inline))
IMPORT(syscall) i32 system_call(void);          // the SYSCALL or INT 80h at RIP; 0: go on at the new RIP

// a op b with a as the first operand for certain (C may swap the two): of two values that are not numbers the processor keeps the first one.
#define ORDERED(name, a, b) ({ __typeof__(a) r_; __asm__("local.get %1\n local.get %2\n " name "\n local.set %0" : "=r"(r_) : "r"(a), "r"(b)); r_; })
/// Which instructions touched the last page before a gap, or before a page with fewer rights: 65,536 bits by address. The compiler gives them the exact check.
enum { SLOW = 659456 };
static __attribute__((noinline)) i32 slowly(u32 cpu, u32 rip, u64 at, u32 how) {
  if (!check(at, how)) return 0;
  u32 h = (rip ^ rip >> 16) & 65535; AT(u8, cpu + SLOW + (h >> 3)) |= 1 << (h & 7); return 1;
}
INLINE i32 ok_at(u32 cpu, u32 rip, u32 pages, u64 at, u32 size, i32 write) { return !(at >> 32) && AT(u8, pages + (u32)(at >> 12)) & (write ? TWO_WRITE : TWO_READ) ? 1 : slowly(cpu, rip, at, 2 * size + write); }
INLINE u64 ones(u32 size) { return size == 8 ? ~0ull : (1ull << 8 * size) - 1; }
INLINE i64 extend(u64 v, u32 size) { return size == 1 ? (i64)(int8_t)v : size == 2 ? (i64)(int16_t)v : size == 4 ? (i64)(i32)v : (i64)v; }
INLINE u32 byte_at(u32 cpu, u32 n, u32 rex) { return cpu + GPR + (!rex && n >= 4 ? 8 * (n - 4) + 1 : 8 * n); }
INLINE u64 get(u32 cpu, u32 n, u32 size, u32 rex) { return size == 4 ? AT(u32, cpu + GPR + 8 * n) : size == 8 ? R(n) : size == 2 ? AT(u16, cpu + GPR + 8 * n) : AT(u8, byte_at(cpu, n, rex)); }
INLINE void set(u32 cpu, u32 n, u32 size, u32 rex, u64 v) { if (size == 4) R(n) = (u32)v; else if (size == 8) R(n) = v; else if (size == 2) AT(u16, cpu + GPR + 8 * n) = v; else AT(u8, byte_at(cpu, n, rex)) = v; }
INLINE void note(u32 cpu, u32 op, u32 size, u64 a, u64 b) { AT(i32, cpu + CC_OP) = op | __builtin_ctz(size); AT(u64, cpu + CC_A) = a; AT(u64, cpu + CC_B) = b; }
static u32 now_flags(u32 cpu) { return flags(AT(i32, cpu + CC_OP), AT(u64, cpu + CC_A), AT(u64, cpu + CC_B)); }
/// The same for an instruction that only passes some of them on
static u32 old_flags(u32 cpu) { return flags(AT(i32, cpu + CC_OP) | QUIET, AT(u64, cpu + CC_A), AT(u64, cpu + CC_B)); }
static void set_flags(u32 cpu, u32 f) { AT(i32, cpu + CC_OP) = BITS; AT(u64, cpu + CC_A) = f; AT(u64, cpu + CC_B) = 0; }
static i32 condition(u32 cpu, u32 c) {
  u32 op = AT(u32, cpu + CC_OP), r, not = c & 1;
  if ((op & ~3) == SUB) {
    u32 shift = 64 - (8 << (op & 3)); u64 a = AT(u64, cpu + CC_A) << shift, b = AT(u64, cpu + CC_B) << shift;
    if (c >> 1 == 1) return (a < b) ^ not;
    if (c >> 1 == 2) return (a == b) ^ not;
    if (c >> 1 == 3) return (a <= b) ^ not;
    if (c >> 1 == 4) return ((i64)(a - b) < 0) ^ not;
    if (c >> 1 == 6) return ((i64)a < (i64)b) ^ not;
    if (c >> 1 == 7) return ((i64)a <= (i64)b) ^ not;
  } else if ((op & ~3) == LOGIC) {
    i64 a = AT(u64, cpu + CC_A) << (64 - (8 << (op & 3)));
    if (c >> 1 == 2) return (a == 0) ^ not;
    if (c >> 1 == 4 || c >> 1 == 6) return (a < 0) ^ not;
    if (c >> 1 == 7) return (a <= 0) ^ not;
  }
  u32 f = now_flags(cpu);
  if (c >> 1 == 0) r = f & OF; else if (c >> 1 == 1) r = f & CF; else if (c >> 1 == 2) r = f & ZF; else if (c >> 1 == 3) r = f & (CF | ZF); else if (c >> 1 == 4) r = f & SF;
  else if (c >> 1 == 5) r = f & PF; else { r = !(f & SF) != !(f & OF); if (c >> 1 == 7) r |= f & ZF; }
  return (r != 0) ^ not;
}
// ADD OR ADC SBB AND SUB XOR CMP on zero-extended operands
INLINE u64 arithmetic(u32 cpu, u32 kind, u32 size, u64 a, u64 b) {
  u64 m = ones(size), r; u32 top = 8 * size - 1;
  if (kind == 0) { r = a + b & m; note(cpu, ADD, size, a, b); return r; }
  if (kind == 5 || kind == 7) { r = a - b & m; note(cpu, SUB, size, a, b); return r; }
  if (kind == 1 || kind == 4 || kind == 6) { r = kind == 1 ? a | b : kind == 4 ? a & b : a ^ b; note(cpu, LOGIC, size, r, 0); return r; }
  u32 carry = now_flags(cpu) & CF, out, over;
  if (kind == 2) { r = a + b + carry & m; out = carry ? r <= a : r < a; over = ((a ^ r) & (b ^ r)) >> top & 1; } else { r = a - b - carry & m; out = carry ? a <= b : a < b; over = ((a ^ b) & (a ^ r)) >> top & 1; }
  set_flags(cpu, zsp(r, size) | out | (a ^ b ^ r) & AF | over << 11); return r;
}
static u32 atomic_kind(u32 kind) { return kind == 0 ? 0 : kind == 5 ? 1 : kind == 4 ? 2 : kind == 1 ? 3 : 4; }
// ROL ROR RCL RCR SHL SHR SAL SAR; the count is not zero after masking
static u64 shifted(u32 cpu, u32 kind, u32 size, u64 a, u32 count) {
  u32 bits = 8 * size; u64 m = ones(size), r; u32 carry, over;
  if (kind >= 4) {
    if (kind == 5) { carry = count <= bits && a >> (count - 1) & 1; r = count < bits ? a >> count : 0; over = a >> (bits - 1) & 1; }
    else if (kind == 7) { i64 s = extend(a, size); u32 n = count < bits ? count : bits - 1; carry = s >> (count - 1) & 1; r = s >> n & m; over = 0; }
    else { carry = count <= bits && a >> (bits - count) & 1; r = count < bits ? a << count & m : 0; over = (r >> (bits - 1) & 1) ^ carry; }
    note(cpu, SHIFT, size, r, carry | over << 11); return r;
  }
  u32 old = kind < 2 ? old_flags(cpu) : now_flags(cpu);
  if (kind < 2) {
    u32 n = count & (bits - 1); if (kind == 1) n = bits - n & (bits - 1);
    r = n ? (a << n | a >> (bits - n)) & m : a; carry = kind == 0 ? r & 1 : r >> (bits - 1) & 1; over = kind == 0 ? (r >> (bits - 1) & 1) ^ carry : (r >> (bits - 1) ^ r >> (bits - 2)) & 1;
  } else {
    carry = old & CF; count %= bits + 1; r = a; if (!count) return a;
    if (kind == 2) for (u32 n = 0; n < count; n++) { u32 out = r >> (bits - 1) & 1; r = (r << 1 | carry) & m; carry = out; } else for (u32 n = 0; n < count; n++) { u32 out = r & 1; r = r >> 1 | (u64)carry << (bits - 1); carry = out; }
    over = kind == 2 ? (r >> (bits - 1) & 1) ^ carry : (r >> (bits - 1) ^ r >> (bits - 2)) & 1;
  }
  set_flags(cpu, old & ~(CF | OF) | carry | over << 11); return r;
}
static u64 shifted_double(u32 cpu, i32 left, u32 size, u64 a, u64 b, u32 count) {
  u32 bits = 8 * size; u64 m = ones(size), r; u32 carry;
  if (left) { r = (a << count | b >> (bits - count)) & m; carry = a >> (bits - count) & 1; } else { r = (a >> count | b << (bits - count)) & m; carry = a >> (count - 1) & 1; }
  note(cpu, SHIFT, size, r, carry | ((r ^ a) >> (bits - 1) & 1) << 11); return r;
}
// F6 and F7 /4 to /7 on rAX and rDX. 1: division error
static i32 multiply_divide(u32 cpu, u32 kind, u32 size, u64 v) {
  if (kind < 6) {
    u64 a = get(cpu, RAX, size, 1), low, high; i32 over;
    if (kind == 4) { low = a * v; high = size == 8 ? mul_high(a, v) : low >> 8 * size; over = (high & ones(size)) != 0; }
    else { i64 x = extend(a, size), y = extend(v, size); low = x * y; if (size == 8) { high = mul_high_signed(x, y); over = (i64)high != (i64)low >> 63; } else { high = (i64)low >> 8 * size; over = (i64)low != extend(low, size); } }
    if (size == 1) AT(u16, cpu + GPR) = low; else { set(cpu, RAX, size, 1, low); set(cpu, RDX, size, 1, high); }
    note(cpu, SHIFT, size, low & ones(size), over ? CF | OF : 0); return 0;
  }
  if (size == 8) {
    AT(u64, cpu + SCRATCH) = R(RAX); AT(u64, cpu + SCRATCH + 8) = R(RDX); if (kind == 6 ? div_unsigned(cpu, v, 8) : div_signed(cpu, v, 8)) return 1;
    R(RAX) = AT(u64, cpu + SCRATCH); R(RDX) = AT(u64, cpu + SCRATCH + 8); return 0;
  }
  if (!(v & ones(size))) return divide_error(cpu);
  u32 bits = 8 * size; u64 n = size == 1 ? AT(u16, cpu + GPR) : get(cpu, RDX, size, 1) << bits | get(cpu, RAX, size, 1), q, rest;
  if (kind == 6) { q = n / v; rest = n % v; if (q > ones(size)) return divide_error(cpu); }
  else {
    i64 x = extend(n, 2 * size), y = extend(v, size); if (y == -1 && x == (i64)(1ull << 63)) return divide_error(cpu);
    i64 s = x / y; q = s; rest = x % y; if (s != extend(s, size)) return divide_error(cpu);
  }
  if (size == 1) AT(u16, cpu + GPR) = (q & 255) | (rest & 255) << 8; else { set(cpu, RAX, size, 1, q & ones(size)); set(cpu, RDX, size, 1, rest & ones(size)); }
  return 0;
}
INLINE i32 to_i32(double v) { return v > -2147483649.0 && v < 2147483648.0 ? (i32)v : (i32)(1u << 31); }
INLINE i64 to_i64(double v) { return v >= -9223372036854775808.0 && v < 9223372036854775808.0 ? (i64)v : (i64)(1ull << 63); }
static double by_mode(double v, u32 mode) { return mode == 0 ? __builtin_rint(v) : mode == 1 ? __builtin_floor(v) : mode == 2 ? __builtin_ceil(v) : __builtin_trunc(v); }
#define V(n) AT(v128_t, cpu + XMM + 16 * (n))
static void packed_integer(u32 op, v128_t *to, v128_t b);

INLINE u64 go(region *f, u32 cpu, u32 depth, u32 to) { u64 r = follow(cpu, depth, f(cpu, depth, to)); return r == STOP ? r : r & PLACE; }
/// Has this address been reached often enough? Otherwise it is counted.
INLINE i32 is_warm(u32 cpu, u64 rip) { u16 *c = &AT(u16, cpu + COUNTS + 2 * (((u32)rip ^ (u32)rip >> COUNT_BITS) & ((1 << COUNT_BITS) - 1))); if (*c >= AT(u32, cpu + WARM)) return 1; ++*c; return 0; }

/// Notes where a call or jump through a pointer went, for the compiler: {site, up to four addresses, 1 when there were more}. The site is the address behind
/// the call, or the jump's own. 0: there were more, so nothing can be done.
enum { TARGETS = 528384, TARGET_BITS = 12 };
static u32 went(u32 cpu, u32 site, u32 to) {
  u32 t = cpu + TARGETS + 32 * ((site ^ site >> TARGET_BITS) & ((1 << TARGET_BITS) - 1));
  if (AT(u32, t) != site) { AT(u32, t) = site; AT(u32, t + 4) = to; AT(u32, t + 8) = AT(u32, t + 12) = AT(u32, t + 16) = AT(u32, t + 20) = 0; return 1; }
  for (u32 n = 1; n <= 4; n++) { u32 was = AT(u32, t + 4 * n); if (was == to) return !AT(u32, t + 20); if (!was) { AT(u32, t + 4 * n) = to; return 1; } }
  AT(u32, t + 20) = 1; return 0;
}
/// Does the code behind a call read flags: Jcc, SETcc, CMOVcc, ADC, SBB, PUSHF, LAHF, perhaps behind a few moves between registers? Only hand-written code has that.
INLINE i32 takes_flags(u32 pages, u32 at, i32 m64) {
  for (u32 n = 0; n < 4; n++) {
    if ((at & 4095) > 4080 || !(AT(u8, pages + (at >> 12)) & EXECUTABLE)) return 0;
    u32 rex = m64 && AT(u8, at) >> 4 == 4 ? AT(u8, at) : 0; at += rex != 0; u32 a = AT(u8, at), b = AT(u8, at + 1);
    if (a >> 4 == 7 || (a & 0xF6) == 0x10 || (a & 0xF6) == 0x12 || (a & 0xF6) == 0x14 || a == 0x9C || a == 0x9F || a == 0x0F && (b >> 4 == 8 || b >> 4 == 9 || b >> 4 == 4)) return 1;
    if ((a == 0x89 || a == 0x8B) && b >= 0xC0) at += 2; else if (a >> 3 == 0x17) at += rex & 8 ? 9 : 5; else return 0;
  }
  return 0;
}
INLINE u64 cold(u32 cpu, u32 depth, const i32 m64) {
  const u32 pages = page_table(), word = m64 ? 8 : 4; const u64 wrap = m64 ? ~0ull : 0xFFFFFFFF;
  u64 rip = AT(u64, cpu + RIP), next, at, target, behind; u32 known = ~0u, nested = 0, start = AT(u32, cpu + LEFT); region *f;     // start: where the guest function begins that this is in
#define CALLED (AT(u32, cpu + STARTS + 4 * (nested++ % NESTED)) = start, start = (u32)rip)
  PRESERVED(was, R);
  u32 p, begin, op, map, rex, size, modrm, mod, reg, rm, narrow, seg; i32 size16, rep, repne, lock;
instruction:
  if ((u32)(rip >> 12) != known) {
    if (rip >> 32 || !(AT(u8, pages + (u32)(rip >> 12)) & EXECUTABLE)) goto unknown;
    known = (u32)(rip >> 12);
  }
  p = (u32)rip;
  if ((rip & 4095) > 4080) {        // may reach into the next page: then it is read from a copy
    if (known == 0xFFFFF || !(AT(u8, pages + known + 1) & EXECUTABLE)) goto unknown;
    p = cpu + CODE_COPY; wasm_v128_store((void *)(uintptr_t)p, wasm_v128_load((void *)(uintptr_t)(u32)rip));
  }
  begin = p; rex = 0; size16 = rep = repne = lock = 0; seg = 0; narrow = 0; map = 0;
prefix:
  op = AT(u8, p++);
  if (m64 && op >> 4 == 4) { rex = op; op = AT(u8, p++); }
  else if (op == 0x66) { size16 = 1; goto prefix; } else if (op == 0xF3) { rep = 1; repne = 0; goto prefix; } else if (op == 0xF2) { repne = 1; rep = 0; goto prefix; } else if (op == 0xF0) { lock = 1; goto prefix; }
  else if (op == 0x64) { seg = 1; goto prefix; } else if (op == 0x65) { seg = 2; goto prefix; } else if (op == 0x67) { if (!m64) goto unknown; narrow = 1; goto prefix; } else if (op == 0x2E || op == 0x36 || op == 0x3E || op == 0x26) goto prefix;
  size = m64 && rex & 8 ? 8 : size16 ? 2 : 4;
  if (op == 0x0F) { op = AT(u8, p++); map = 1; }

// The rest of the instruction. `after`: bytes of an immediate that follows (for addresses relative to the next instruction).
#define MODRM(after) do { \
    modrm = AT(u8, p++); mod = modrm >> 6; reg = (modrm >> 3 & 7) | (rex & 4) << 1; rm = modrm & 7; at = 0; \
    if (mod == 3) rm |= (rex & 1) << 3; \
    else { \
      if (rm == 4) { u32 sib = AT(u8, p++), index = (sib >> 3 & 7) | (rex & 2) << 2; if (index != 4) at = R(index) << (sib >> 6); if ((sib & 7) == 5 && mod == 0) { at += (i64)AT(i32, p); p += 4; } else at += R((sib & 7) | (rex & 1) << 3); } \
      else if (rm == 5 && mod == 0) { at = (i64)AT(i32, p); p += 4; if (m64) at += rip + (p - begin) + (after); } \
      else at = R(rm | (rex & 1) << 3); \
      if (mod == 1) { at += (i64)AT(int8_t, p); p++; } else if (mod == 2) { at += (i64)AT(i32, p); p += 4; } \
      if (!m64 || narrow) at = (u32)at; \
      if (seg) { at += AT(u64, cpu + (seg == 1 ? FS_BASE : GS_BASE)); if (!m64) at = (u32)at; } \
    } } while (0)
#define NEED(address, bytes, write) do { if (!ok_at(cpu, (u32)rip, pages, address, bytes, write)) goto denied; } while (0)
#define RM(bytes) (mod == 3 ? get(cpu, rm, bytes, rex) : load((u32)at, bytes))
#define DONE do { rip = rip + (p - begin) & wrap; goto instruction; } while (0)
#define TO_RM(bytes, value) do { if (mod == 3) set(cpu, rm, bytes, rex, value); else store((u32)at, bytes, value); } while (0)
#define IMMEDIATE(bytes) ({ u64 v_; if ((bytes) == 1) { v_ = (i64)AT(int8_t, p); p++; } else if ((bytes) == 2) { v_ = (i64)AT(int16_t, p); p += 2; } else { v_ = (i64)AT(i32, p); p += 4; } v_; })
#define PUSH(value) do { u64 v__ = (value), sp = R(RSP) - word & wrap; NEED(sp, word, 1); if (m64) AT(u64, (u32)sp) = v__; else AT(u32, (u32)sp) = v__; R(RSP) = sp; } while (0)

  if (map) goto two_bytes;
  switch (op) {
    case 0x00: case 0x01: case 0x08: case 0x09: case 0x10: case 0x11: case 0x18: case 0x19: case 0x20: case 0x21: case 0x28: case 0x29: case 0x30: case 0x31: case 0x38: case 0x39: {   // r/m, r
      u32 s = op & 1 ? size : 1, kind = op >> 3; MODRM(0); u64 b = get(cpu, reg, s, rex);
      if (mod != 3) NEED(at, s, kind != 7);
      if (lock) { if (mod == 3 || kind == 2 || kind == 3 || kind == 7) goto unknown; u64 a = split((u32)at, atomic_kind(kind) | s << 8, b, 0); arithmetic(cpu, kind, s, a, b); DONE; }
      u64 r = arithmetic(cpu, kind, s, RM(s), b); if (kind != 7) TO_RM(s, r);
      DONE;
    }
    case 0x02: case 0x03: case 0x0A: case 0x0B: case 0x12: case 0x13: case 0x1A: case 0x1B: case 0x22: case 0x23: case 0x2A: case 0x2B: case 0x32: case 0x33: case 0x3A: case 0x3B: {   // r, r/m
      u32 s = op & 1 ? size : 1, kind = op >> 3; MODRM(0); if (mod != 3) NEED(at, s, 0);
      u64 r = arithmetic(cpu, kind, s, get(cpu, reg, s, rex), RM(s)); if (kind != 7) set(cpu, reg, s, rex, r);
      DONE;
    }
    case 0x04: case 0x05: case 0x0C: case 0x0D: case 0x14: case 0x15: case 0x1C: case 0x1D: case 0x24: case 0x25: case 0x2C: case 0x2D: case 0x34: case 0x35: case 0x3C: case 0x3D: {   // rAX, immediate
      u32 s = op & 1 ? size : 1, kind = op >> 3; u64 b = IMMEDIATE(s) & ones(s), r = arithmetic(cpu, kind, s, get(cpu, RAX, s, 1), b); if (kind != 7) set(cpu, RAX, s, 1, r);
      DONE;
    }
    case 0x40: case 0x41: case 0x42: case 0x43: case 0x44: case 0x45: case 0x46: case 0x47: case 0x48: case 0x49: case 0x4A: case 0x4B: case 0x4C: case 0x4D: case 0x4E: case 0x4F: {   // 32-bit code only: INC and DEC
      u32 n = op & 7, down = op >> 3 & 1; u64 carry = old_flags(cpu) & CF, r = get(cpu, n, size, 1) + (down ? -1 : 1) & ones(size);
      note(cpu, down ? DEC : INC, size, r, carry); set(cpu, n, size, 1, r); DONE;
    }
    case 0x50: case 0x51: case 0x52: case 0x53: case 0x54: case 0x55: case 0x56: case 0x57: if (size16) goto unknown; PUSH(R(op & 7 | (rex & 1) << 3)); DONE;
    case 0x58: case 0x59: case 0x5A: case 0x5B: case 0x5C: case 0x5D: case 0x5E: case 0x5F: {
      if (size16) goto unknown; u64 sp = R(RSP) & wrap; NEED(sp, word, 0); u64 v = load((u32)sp, word); R(RSP) = sp + word & wrap; R(op & 7 | (rex & 1) << 3) = v; DONE;
    }
    case 0x63: if (!m64) goto unknown; MODRM(0); if (mod != 3) NEED(at, 4, 0); set(cpu, reg, size, 1, (i64)(i32)RM(4)); DONE;
    case 0x68: case 0x6A: { if (size16) goto unknown; u64 v = IMMEDIATE(op == 0x68 ? 4 : 1); PUSH(v & wrap); DONE; }
    case 0x69: case 0x6B: {
      u32 one = op == 0x6B ? 1 : size == 2 ? 2 : 4; MODRM(one); if (mod != 3) NEED(at, size, 0); i64 a = extend(RM(size), size), b = IMMEDIATE(one); u64 r = a * b;
      i32 over = size == 8 ? mul_high_signed(a, b) != (i64)r >> 63 : (i64)r != extend(r, size);
      set(cpu, reg, size, 1, r & ones(size)); note(cpu, SHIFT, size, r & ones(size), over ? CF | OF : 0); DONE;
    }
    case 0x70: case 0x71: case 0x72: case 0x73: case 0x74: case 0x75: case 0x76: case 0x77: case 0x78: case 0x79: case 0x7A: case 0x7B: case 0x7C: case 0x7D: case 0x7E: case 0x7F: {
      i64 d = AT(int8_t, p); p++; next = rip + (p - begin) & wrap; if (!condition(cpu, op & 15)) { rip = next; goto instruction; }
      target = next + d & wrap; goto jump;
    }
    case 0x80: case 0x81: case 0x83: {
      u32 s = op == 0x80 ? 1 : size, one = op == 0x81 ? (size == 2 ? 2 : 4) : 1; MODRM(one); u32 kind = modrm >> 3 & 7; if (mod != 3) NEED(at, s, kind != 7); u64 b = IMMEDIATE(one) & ones(s);
      if (lock) { if (mod == 3 || kind == 2 || kind == 3 || kind == 7) goto unknown; u64 a = split((u32)at, atomic_kind(kind) | s << 8, b, 0); arithmetic(cpu, kind, s, a, b); DONE; }
      u64 r = arithmetic(cpu, kind, s, RM(s), b); if (kind != 7) TO_RM(s, r);
      DONE;
    }
    case 0x84: case 0x85: { u32 s = op & 1 ? size : 1; MODRM(0); if (mod != 3) NEED(at, s, 0); note(cpu, LOGIC, s, RM(s) & get(cpu, reg, s, rex), 0); DONE; }
    case 0x86: case 0x87: {
      u32 s = op & 1 ? size : 1; MODRM(0); u64 b = get(cpu, reg, s, rex);
      if (mod == 3) { u64 a = get(cpu, rm, s, rex); set(cpu, rm, s, rex, b); set(cpu, reg, s, rex, a); } else { NEED(at, s, 1); u64 a = split((u32)at, 5 | s << 8, b, 0); set(cpu, reg, s, rex, a); }
      DONE;
    }
    case 0x88: case 0x89: { u32 s = op & 1 ? size : 1; MODRM(0); if (mod != 3) NEED(at, s, 1); TO_RM(s, get(cpu, reg, s, rex)); DONE; }
    case 0x8A: case 0x8B: { u32 s = op & 1 ? size : 1; MODRM(0); if (mod != 3) NEED(at, s, 0); set(cpu, reg, s, rex, RM(s)); DONE; }
    case 0x8D: seg = 0; MODRM(0); if (mod == 3) goto unknown; set(cpu, reg, size, 1, at & ones(size)); DONE;
    case 0x8F: {
      if (size16 || AT(u8, p) >> 6 == 3 || (AT(u8, p) >> 3 & 7)) goto unknown; u64 sp = R(RSP) & wrap; NEED(sp, word, 0); u64 v = load((u32)sp, word);
      R(RSP) = sp + word & wrap; MODRM(0); if (!ok_at(cpu, (u32)rip, pages, at, word, 1)) { R(RSP) = sp; goto denied; } store((u32)at, word, v); DONE;
    }
    case 0x90: if (!(rex & 1)) DONE; __attribute__((fallthrough));
    case 0x91: case 0x92: case 0x93: case 0x94: case 0x95: case 0x96: case 0x97: { u32 n = op & 7 | (rex & 1) << 3; u64 a = get(cpu, RAX, size, 1), b = get(cpu, n, size, 1); set(cpu, RAX, size, 1, b); set(cpu, n, size, 1, a); DONE; }
    case 0x98: set(cpu, RAX, size, 1, extend(R(RAX), size / 2)); DONE;
    case 0x99: set(cpu, RDX, size, 1, extend(R(RAX), size) >> 63); DONE;
    case 0x9B: DONE;
    case 0xA0: case 0xA1: case 0xA2: case 0xA3: {
      if (narrow) goto unknown; u32 s = op & 1 ? size : 1; if (m64) { at = AT(u64, p); p += 8; } else { at = AT(u32, p); p += 4; } if (seg) at = at + AT(u64, cpu + (seg == 1 ? FS_BASE : GS_BASE)) & wrap;
      NEED(at, s, op >= 0xA2); if (op >= 0xA2) store((u32)at, s, get(cpu, RAX, s, 1)); else set(cpu, RAX, s, 1, load((u32)at, s)); DONE;
    }
    case 0xA4: case 0xA5: case 0xA6: case 0xA7: case 0xAA: case 0xAB: case 0xAC: case 0xAD: case 0xAE: case 0xAF: {
      i32 kind = (op & 0xFE) | (op & 1 ? size : 1) << 8 | repne << 16 | (m64 && !narrow ? 8 : 4) << 20 | seg << 24, stopped; u64 count = R(RCX);
      if (rep || repne) stopped = string(cpu, kind); else { R(RCX) = 1; stopped = string(cpu, kind); R(RCX) = count; }
      if (stopped) goto denied; DONE;
    }
    case 0xA8: case 0xA9: { u32 s = op & 1 ? size : 1; u64 b = IMMEDIATE(s) & ones(s); note(cpu, LOGIC, s, get(cpu, RAX, s, 1) & b, 0); DONE; }
    case 0xB0: case 0xB1: case 0xB2: case 0xB3: case 0xB4: case 0xB5: case 0xB6: case 0xB7: { u32 v = AT(u8, p); p++; set(cpu, op & 7 | (rex & 1) << 3, 1, rex, v); DONE; }
    case 0xB8: case 0xB9: case 0xBA: case 0xBB: case 0xBC: case 0xBD: case 0xBE: case 0xBF: {
      u64 v; if (size == 8) { v = AT(u64, p); p += 8; } else v = IMMEDIATE(size); set(cpu, op & 7 | (rex & 1) << 3, size, 1, v & ones(size)); DONE;
    }
    case 0xC0: case 0xC1: case 0xD0: case 0xD1: case 0xD2: case 0xD3: {
      u32 s = op & 1 ? size : 1, count; MODRM(op < 0xD0); if (mod != 3) NEED(at, s, 1); if (op < 0xD0) { count = AT(u8, p); p++; } else count = op < 0xD2 ? 1 : AT(u8, cpu + GPR + 8);
      count &= s == 8 ? 63 : 31; if (!count) { if (s == 4 && mod == 3) set(cpu, rm, 4, 1, get(cpu, rm, 4, 1)); DONE; }
      u64 r = shifted(cpu, modrm >> 3 & 7, s, RM(s), count); TO_RM(s, r); DONE;
    }
    case 0xC2: case 0xC3: {
      if (size16) goto unknown; u32 extra = 0; if (op == 0xC2) { extra = AT(u16, p); p += 2; }
      u64 sp = R(RSP) & wrap; NEED(sp, word, 0); target = load((u32)sp, word); R(RSP) = sp + word + extra & wrap; goto back;
    }
    case 0xC6: case 0xC7: { u32 s = op & 1 ? size : 1, one = s == 8 ? 4 : s; MODRM(one); if (modrm >> 3 & 7) goto unknown; if (mod != 3) NEED(at, s, 1); u64 v = IMMEDIATE(one) & ones(s); TO_RM(s, v); DONE; }
    case 0xC9: { if (size16) goto unknown; u64 sp = R(RBP) & wrap; NEED(sp, word, 0); u64 v = load((u32)sp, word); R(RSP) = sp + word & wrap; R(RBP) = v; DONE; }
    case 0xCD: if (m64 || AT(u8, p) != 0x80) goto unknown; goto kernel;
    case 0xE0: case 0xE1: case 0xE2: case 0xE3: {
      if (narrow) goto unknown; i64 d = AT(int8_t, p); p++; next = rip + (p - begin) & wrap; target = next + d & wrap; i32 taken;
      if (op == 0xE3) taken = !(R(RCX) & wrap); else { R(RCX) = R(RCX) - 1 & wrap; taken = R(RCX) != 0; if (op == 0xE0) taken &= !condition(cpu, 4); if (op == 0xE1) taken &= condition(cpu, 4); }
      if (taken) goto jump; rip = next; goto instruction;
    }
    case 0xE8: { if (size16) goto unknown; i64 d = AT(i32, p); p += 4; next = rip + (p - begin) & wrap; target = next + d & wrap; goto call; }
    case 0xE9: { if (size16) goto unknown; i64 d = AT(i32, p); p += 4; target = rip + (p - begin) + d & wrap; goto jump; }
    case 0xEB: { i64 d = AT(int8_t, p); p++; target = rip + (p - begin) + d & wrap; goto jump; }
    case 0xF5: set_flags(cpu, now_flags(cpu) ^ CF); DONE;
    case 0xF8: set_flags(cpu, old_flags(cpu) & ~CF); DONE;
    case 0xF9: set_flags(cpu, old_flags(cpu) | CF); DONE;
    case 0xFC: case 0xFD: AT(i32, cpu + DF) = op & 1; DONE;
    case 0xF6: case 0xF7: {
      u32 s = op & 1 ? size : 1, kind = AT(u8, p) >> 3 & 7, one = kind < 2 ? s == 8 ? 4 : s : 0; if (lock) goto unknown; MODRM(one); if (mod != 3) NEED(at, s, kind == 2 || kind == 3); u64 a = RM(s);
      if (kind < 2) { u64 b = IMMEDIATE(one) & ones(s); note(cpu, LOGIC, s, a & b, 0); DONE; }
      if (kind == 2) { TO_RM(s, ~a & ones(s)); DONE; }
      if (kind == 3) { TO_RM(s, -a & ones(s)); note(cpu, SUB, s, 0, a); DONE; }
      if (multiply_divide(cpu, kind, s, a)) goto denied; DONE;
    }
    case 0xFE: case 0xFF: {
      u32 s = op & 1 ? size : 1, kind = AT(u8, p) >> 3 & 7;
      if (kind < 2) {
        MODRM(0); if (mod != 3) NEED(at, s, 1); u64 carry = old_flags(cpu) & CF, r;
        if (lock) { if (mod == 3) goto unknown; r = split((u32)at, kind | s << 8, 1, 0) + (kind ? -1 : 1) & ones(s); } else { r = RM(s) + (kind ? -1 : 1) & ones(s); TO_RM(s, r); }
        note(cpu, kind ? DEC : INC, s, r, carry); DONE;
      }
      if (op == 0xFE || size16 || kind == 3 || kind == 5 || kind == 7) goto unknown;
      MODRM(0); if (mod != 3) NEED(at, word, 0); u64 v = RM(word); next = rip + (p - begin) & wrap;
      if (kind == 6) { PUSH(v); rip = next; goto instruction; }
      target = v; went(cpu, kind == 2 ? (u32)next : (u32)rip, (u32)v); if (kind == 2) goto call; goto jump;
    }
    case 0xD8: case 0xD9: case 0xDA: case 0xDB: case 0xDC: case 0xDD: case 0xDE: case 0xDF: {   // x87: what the calling convention and simple code use
      u32 esc = op & 7, peek = AT(u8, p), kind = peek >> 3 & 7;
      if (peek < 0xC0) {
        if ((esc == 1 || esc == 5) && (kind == 0 || kind == 2 || kind == 3)) {
          u32 s = esc == 5 ? 8 : 4; MODRM(0); NEED(at, s, kind != 0);
          if (kind == 0) push(cpu, s == 8 ? AT(double, (u32)at) : AT(float, (u32)at)); else { double v = ST(0); if (s == 8) AT(double, (u32)at) = v; else AT(float, (u32)at) = v; if (kind == 3) pop(cpu); }
          DONE;
        }
        if ((esc == 3 && kind == 0) || (esc == 7 && (kind == 0 || kind == 5))) { u32 s = esc == 3 ? 4 : kind ? 8 : 2; MODRM(0); NEED(at, s, 0); i64 v = extend(load((u32)at, s), s); push(cpu, (double)v); DONE; }
        if ((esc == 3 && kind < 4) || (esc == 7 && (kind < 4 || kind == 7))) {   // FISTTP, FIST, FISTP
          u32 s = esc == 3 ? 4 : kind == 7 ? 8 : 2; MODRM(0); NEED(at, s, 1); double v = by_mode(ST(0), kind == 1 ? 3 : AT(u16, cpu + FPU_CW) >> 10 & 3);
          store((u32)at, s, s == 8 ? (u64)to_i64(v) : s == 4 ? (u32)to_i32(v) : v >= -32768 && v <= 32767 ? (u32)(i32)v : 0x8000); if (kind != 2) pop(cpu); DONE;
        }
        if (esc == 1 && kind == 5) { MODRM(0); NEED(at, 2, 0); AT(u16, cpu + FPU_CW) = AT(u16, (u32)at); DONE; }
        if (esc == 1 && kind == 7) { MODRM(0); NEED(at, 2, 1); AT(u16, (u32)at) = AT(u16, cpu + FPU_CW); DONE; }
        if (!(esc & 1) && (kind & 6) != 2) {
          u32 s = esc == 0 || esc == 2 ? 4 : esc == 4 ? 8 : 2; MODRM(0); NEED(at, s, 0); double a = ST(0), b = esc == 0 ? AT(float, (u32)at) : esc == 4 ? AT(double, (u32)at) : (double)extend(load((u32)at, s), s);
          ST(0) = kind == 0 ? a + b : kind == 1 ? a * b : kind == 4 ? a - b : kind == 5 ? b - a : kind == 6 ? a / b : b / a; DONE;
        }
        goto unknown;
      }
      u32 n = peek & 7; p++;
      if (esc == 1 && kind == 0) { double v = ST(n); push(cpu, v); DONE; }
      if (esc == 1 && kind == 1) { double a = ST(0), b = ST(n); ST(0) = b; ST(n) = a; DONE; }
      if (esc == 1 && kind == 5 && (n == 0 || n == 6)) { push(cpu, n ? 0.0 : 1.0); DONE; }
      if (esc == 1 && kind == 4 && n < 2) { ST(0) = n ? __builtin_fabs(ST(0)) : -ST(0); DONE; }
      if ((esc == 0 || esc == 4 || esc == 6) && (kind & 6) != 2) {
        double a = ST(0), b = ST(n), r = kind == 0 ? a + b : kind == 1 ? a * b : kind == 4 ? a - b : kind == 5 ? b - a : kind == 6 ? a / b : b / a;
        if (esc == 0) ST(0) = r; else { ST(n) = r; if (esc == 6) pop(cpu); } DONE;
      }
      if ((esc == 3 || esc == 7) && (kind == 5 || kind == 6)) { AT(i32, cpu + CC_OP) = FCMP | 3; AT(u64, cpu + CC_A) = as_bits(ST(0)); AT(u64, cpu + CC_B) = as_bits(ST(n)); if (esc == 7) pop(cpu); DONE; }
      if (esc == 5 && kind == 3) { double v = ST(0); ST(n) = v; AT(u16, cpu + FPU_TAGS) |= 1 << ((TOP + n) & 7); pop(cpu); DONE; }
      goto unknown;
    }
    default: goto unknown;
  }

two_bytes:
  switch (op) {
    case 0x05: if (!m64) goto unknown; goto kernel;
    case 0x0D: case 0x18: case 0x1E: case 0x1F: MODRM(0); DONE;
    case 0x40: case 0x41: case 0x42: case 0x43: case 0x44: case 0x45: case 0x46: case 0x47: case 0x48: case 0x49: case 0x4A: case 0x4B: case 0x4C: case 0x4D: case 0x4E: case 0x4F: {
      MODRM(0); if (mod != 3) NEED(at, size, 0); u64 v = RM(size); if (!condition(cpu, op & 15)) v = get(cpu, reg, size, 1); set(cpu, reg, size, 1, v); DONE;
    }
    case 0x80: case 0x81: case 0x82: case 0x83: case 0x84: case 0x85: case 0x86: case 0x87: case 0x88: case 0x89: case 0x8A: case 0x8B: case 0x8C: case 0x8D: case 0x8E: case 0x8F: {
      if (size16) goto unknown; i64 d = AT(i32, p); p += 4; next = rip + (p - begin) & wrap; if (!condition(cpu, op & 15)) { rip = next; goto instruction; } target = next + d & wrap; goto jump;
    }
    case 0x90: case 0x91: case 0x92: case 0x93: case 0x94: case 0x95: case 0x96: case 0x97: case 0x98: case 0x99: case 0x9A: case 0x9B: case 0x9C: case 0x9D: case 0x9E: case 0x9F: MODRM(0); if (mod != 3) NEED(at, 1, 1); TO_RM(1, condition(cpu, op & 15)); DONE;
    case 0xA3: case 0xAB: case 0xB3: case 0xBB: case 0xBA: {   // BT BTS BTR BTC
      u32 kind, one = op == 0xBA; i64 bit;
      MODRM(one); if (one) { kind = modrm >> 3 & 3; if (!(modrm & 32)) goto unknown; bit = AT(u8, p) & (8 * size - 1); p++; } else { kind = op >> 3 & 3; bit = extend(get(cpu, reg, size, 1), size); }
      if (mod != 3) { if (!one) at = at + (bit >> (size == 8 ? 6 : size == 4 ? 5 : 4)) * size & (m64 && !narrow ? ~0ull : 0xFFFFFFFF); NEED(at, size, kind != 0); }
      bit &= 8 * size - 1; u64 mask = 1ull << bit, a;
      if (lock) { if (mod == 3 || !kind) goto unknown; a = split((u32)at, (kind == 1 ? 3 : kind == 2 ? 2 : 4) | size << 8, kind == 2 ? ~mask & ones(size) : mask, 0); }
      else { a = RM(size); if (kind) TO_RM(size, kind == 1 ? a | mask : kind == 2 ? a & ~mask : a ^ mask); }
      set_flags(cpu, old_flags(cpu) & ~CF | (a & mask ? CF : 0)); DONE;
    }
    case 0xA4: case 0xA5: case 0xAC: case 0xAD: {
      MODRM(!(op & 1)); if (mod != 3) NEED(at, size, 1); u32 count; if (op & 1) count = AT(u8, cpu + GPR + 8); else { count = AT(u8, p); p++; } count &= size == 8 ? 63 : 31;
      if (count >= 8 * size) goto unknown; u64 a = RM(size); if (!count) { if (size == 4 && mod == 3) set(cpu, rm, 4, 1, a); DONE; }
      u64 r = shifted_double(cpu, op < 0xA8, size, a, get(cpu, reg, size, 1), count); TO_RM(size, r); DONE;
    }
    case 0xAE: { u32 b = AT(u8, p); if (b < 0xE8 || rep || repne || size16) goto unknown; p++; __atomic_thread_fence(__ATOMIC_SEQ_CST); DONE; }
    case 0xAF: {
      MODRM(0); if (mod != 3) NEED(at, size, 0); i64 a = extend(get(cpu, reg, size, 1), size), b = extend(RM(size), size); u64 r = a * b; i32 over = size == 8 ? mul_high_signed(a, b) != (i64)r >> 63 : (i64)r != extend(r, size);
      set(cpu, reg, size, 1, r & ones(size)); note(cpu, SHIFT, size, r & ones(size), over ? CF | OF : 0); DONE;
    }
    case 0xB0: case 0xB1: {
      u32 s = op & 1 ? size : 1; MODRM(0); if (mod == 3) goto unknown; NEED(at, s, 1); u64 want = get(cpu, RAX, s, 1), b = get(cpu, reg, s, rex), a;
      if (lock) a = split((u32)at, 6 | s << 8, b, want); else { a = load((u32)at, s); if (a == want) store((u32)at, s, b); }
      if (a != want) set(cpu, RAX, s, 1, a); note(cpu, SUB, s, want, a); DONE;
    }
    case 0xB6: case 0xB7: case 0xBE: case 0xBF: { u32 s = op & 1 ? 2 : 1; MODRM(0); if (mod != 3) NEED(at, s, 0); u64 v = RM(s); set(cpu, reg, size, 1, (op & 8 ? (u64)extend(v, s) : v) & ones(size)); DONE; }
    case 0xB8: if (!rep) goto unknown; { MODRM(0); if (mod != 3) NEED(at, size, 0); u64 v = RM(size); set(cpu, reg, size, 1, __builtin_popcountll(v)); set_flags(cpu, v ? 0 : ZF); DONE; }
    case 0xBC: case 0xBD: {
      MODRM(0); if (mod != 3) NEED(at, size, 0); u64 v = RM(size);
      if (rep) { u32 n = op == 0xBC ? v ? __builtin_ctzll(v) : 8 * size : (v ? __builtin_clzll(v) : 64) - (64 - 8 * size); set(cpu, reg, size, 1, n); set_flags(cpu, (v ? 0 : CF) | (n ? 0 : ZF)); DONE; }
      if (!v) goto unknown; set(cpu, reg, size, 1, op == 0xBC ? __builtin_ctzll(v) : 63 - __builtin_clzll(v)); note(cpu, LOGIC, size, v, 0); DONE;
    }
    case 0xC0: case 0xC1: {
      u32 s = op & 1 ? size : 1; MODRM(0); if (mod == 3) goto unknown; NEED(at, s, 1); u64 b = get(cpu, reg, s, rex), a; if (lock) a = split((u32)at, s << 8, b, 0); else { a = load((u32)at, s); store((u32)at, s, a + b); }
      set(cpu, reg, s, rex, a); note(cpu, ADD, s, a, b); DONE;
    }
    case 0xC8: case 0xC9: case 0xCA: case 0xCB: case 0xCC: case 0xCD: case 0xCE: case 0xCF: { u32 n = op & 7 | (rex & 1) << 3; if (size == 2) goto unknown; if (size == 8) R(n) = __builtin_bswap64(R(n)); else R(n) = __builtin_bswap32((u32)R(n)); DONE; }

    // ---- SSE ----
#define ALIGNED() do { if (at & 15) { AT(i32, cpu + STATUS) = PROTECTION; goto denied; } } while (0)
#define SOURCE(name) v128_t name; if (mod == 3) name = V(rm); else { NEED(at, 16, 0); ALIGNED(); name = wasm_v128_load((void *)(uintptr_t)(u32)at); }
#define FROM (mod == 3 ? cpu + XMM + 16 * rm : (u32)at)
#define TO (cpu + XMM + 16 * reg)
    case 0x10: case 0x11: {
      MODRM(0); u32 s = rep ? 4 : repne ? 8 : 16; if (mod != 3) NEED(at, s, op & 1);
      if (op == 0x10) {
        if (s == 16) V(reg) = wasm_v128_load((void *)(uintptr_t)FROM);
        else if (mod == 3) { if (s == 4) AT(u32, TO) = AT(u32, FROM); else AT(u64, TO) = AT(u64, FROM); }
        else { AT(u64, TO) = s == 4 ? AT(u32, (u32)at) : AT(u64, (u32)at); AT(u64, TO + 8) = 0; }
      } else if (s == 16) wasm_v128_store((void *)(uintptr_t)FROM, V(reg)); else if (s == 4) AT(u32, FROM) = AT(u32, TO); else AT(u64, FROM) = AT(u64, TO);
      DONE;
    }
    case 0x12: case 0x16: { if (rep || repne) goto unknown; MODRM(0); if (mod != 3) NEED(at, 8, 0); AT(u64, TO + (op == 0x16 ? 8 : 0)) = AT(u64, FROM + (mod == 3 && op == 0x12 ? 8 : 0)); DONE; }
    case 0x13: case 0x17: { MODRM(0); if (mod == 3) goto unknown; NEED(at, 8, 1); AT(u64, (u32)at) = AT(u64, TO + (op == 0x17 ? 8 : 0)); DONE; }
    case 0x14: case 0x15: { MODRM(0); SOURCE(b); v128_t a = V(reg); V(reg) = size16 ? op == 0x14 ? wasm_i64x2_shuffle(a, b, 0, 2) : wasm_i64x2_shuffle(a, b, 1, 3) : op == 0x14 ? wasm_i32x4_shuffle(a, b, 0, 4, 1, 5) : wasm_i32x4_shuffle(a, b, 2, 6, 3, 7); DONE; }
    case 0x28: { MODRM(0); SOURCE(b); V(reg) = b; DONE; }
    case 0x29: case 0x2B: case 0xE7: { if (op == 0xE7 && !size16) goto unknown; MODRM(0); if (mod != 3) { NEED(at, 16, 1); ALIGNED(); } wasm_v128_store((void *)(uintptr_t)FROM, V(reg)); DONE; }
    case 0x2A: {
      if (!rep && !repne) goto unknown; MODRM(0); u32 s = size == 8 ? 8 : 4; if (mod != 3) NEED(at, s, 0); i64 v = extend(RM(s), s);
      if (rep) AT(float, TO) = (float)v; else AT(double, TO) = (double)v; DONE;
    }
    case 0x2C: case 0x2D: {
      if (!rep && !repne) goto unknown; MODRM(0); if (mod != 3) NEED(at, rep ? 4 : 8, 0); double v = rep ? AT(float, FROM) : AT(double, FROM);
      if (op == 0x2D) v = by_mode(v, AT(u32, cpu + MXCSR) >> 13 & 3); if (size == 8) R(reg) = to_i64(v); else R(reg) = (u32)to_i32(v); DONE;
    }
    case 0x2E: case 0x2F: {
      MODRM(0); if (mod != 3) NEED(at, size16 ? 8 : 4, 0); double x = size16 ? AT(double, TO) : AT(float, TO), y = size16 ? AT(double, FROM) : AT(float, FROM);
      AT(i32, cpu + CC_OP) = FCMP | 3; AT(u64, cpu + CC_A) = as_bits(x); AT(u64, cpu + CC_B) = as_bits(y); DONE;
    }
    case 0x50: { MODRM(0); if (mod != 3) goto unknown; R(reg) = size16 ? wasm_i64x2_bitmask(V(rm)) : wasm_i32x4_bitmask(V(rm)); DONE; }
    case 0x51: case 0x58: case 0x59: case 0x5C: case 0x5E: {
      MODRM(0);
      if (rep) { if (mod != 3) NEED(at, 4, 0); float a = AT(float, TO), b = AT(float, FROM); AT(float, TO) = op == 0x51 ? __builtin_sqrtf(b) : op == 0x58 ? ORDERED("f32.add", a, b) : op == 0x59 ? ORDERED("f32.mul", a, b) : op == 0x5C ? a - b : a / b; DONE; }
      if (repne) { if (mod != 3) NEED(at, 8, 0); double a = AT(double, TO), b = AT(double, FROM); AT(double, TO) = op == 0x51 ? __builtin_sqrt(b) : op == 0x58 ? ORDERED("f64.add", a, b) : op == 0x59 ? ORDERED("f64.mul", a, b) : op == 0x5C ? a - b : a / b; DONE; }
      SOURCE(b); v128_t a = V(reg);
      if (size16) V(reg) = op == 0x51 ? wasm_f64x2_sqrt(b) : op == 0x58 ? ORDERED("f64x2.add", a, b) : op == 0x59 ? ORDERED("f64x2.mul", a, b) : op == 0x5C ? wasm_f64x2_sub(a, b) : wasm_f64x2_div(a, b);
      else V(reg) = op == 0x51 ? wasm_f32x4_sqrt(b) : op == 0x58 ? ORDERED("f32x4.add", a, b) : op == 0x59 ? ORDERED("f32x4.mul", a, b) : op == 0x5C ? wasm_f32x4_sub(a, b) : wasm_f32x4_div(a, b);
      DONE;
    }
    case 0x54: case 0x55: case 0x56: case 0x57: { MODRM(0); SOURCE(b); v128_t a = V(reg); V(reg) = op == 0x54 ? wasm_v128_and(a, b) : op == 0x55 ? wasm_v128_andnot(b, a) : op == 0x56 ? wasm_v128_or(a, b) : wasm_v128_xor(a, b); DONE; }
    case 0x5A: {
      if (!rep && !repne) goto unknown; MODRM(0); if (mod != 3) NEED(at, rep ? 4 : 8, 0); if (rep) AT(double, TO) = AT(float, FROM); else AT(float, TO) = AT(double, FROM); DONE;
    }
    case 0x5D: case 0x5F: {   // the second operand wins when one is not a number or both are zero
      MODRM(0);
      if (rep) { if (mod != 3) NEED(at, 4, 0); float a = AT(float, TO), b = AT(float, FROM); AT(float, TO) = op == 0x5D ? a < b ? a : b : a > b ? a : b; DONE; }
      if (repne) { if (mod != 3) NEED(at, 8, 0); double a = AT(double, TO), b = AT(double, FROM); AT(double, TO) = op == 0x5D ? a < b ? a : b : a > b ? a : b; DONE; }
      SOURCE(b); v128_t a = V(reg); V(reg) = size16 ? op == 0x5D ? wasm_f64x2_pmin(b, a) : wasm_f64x2_pmax(b, a) : op == 0x5D ? wasm_f32x4_pmin(b, a) : wasm_f32x4_pmax(b, a); DONE;
    }
    case 0x5B: { if (rep || repne || size16) goto unknown; MODRM(0); SOURCE(b); V(reg) = wasm_f32x4_convert_i32x4(b); DONE; }
    case 0x6E: { if (!size16) goto unknown; MODRM(0); u32 s = size == 8 ? 8 : 4; if (mod != 3) NEED(at, s, 0); u64 v = RM(s); AT(u64, TO) = v; AT(u64, TO + 8) = 0; DONE; }
    case 0x7E: {
      MODRM(0);
      if (rep) { if (mod != 3) NEED(at, 8, 0); u64 v = AT(u64, FROM); AT(u64, TO) = v; AT(u64, TO + 8) = 0; DONE; }
      if (!size16) goto unknown; u32 s = size == 8 ? 8 : 4; if (mod != 3) NEED(at, s, 1); u64 v = AT(u64, TO); if (s == 4) v = (u32)v; TO_RM(s, v); DONE;
    }
    case 0xD6: { if (!size16) goto unknown; MODRM(0); if (mod != 3) NEED(at, 8, 1); u64 v = AT(u64, TO); AT(u64, FROM) = v; if (mod == 3) AT(u64, FROM + 8) = 0; DONE; }
    case 0x6F: { if (!size16 && !rep) goto unknown; MODRM(0); if (mod != 3) { NEED(at, 16, 0); if (!rep) ALIGNED(); } V(reg) = wasm_v128_load((void *)(uintptr_t)FROM); DONE; }
    case 0x7F: { if (!size16 && !rep) goto unknown; MODRM(0); if (mod != 3) { NEED(at, 16, 1); if (!rep) ALIGNED(); } wasm_v128_store((void *)(uintptr_t)FROM, V(reg)); DONE; }
    case 0x70: {
      if (!size16) goto unknown; MODRM(1); SOURCE(b); u32 k = AT(u8, p), to = TO; p++; AT(v128_t, cpu + SCRATCH) = b;
      for (u32 n = 0; n < 4; n++, k >>= 2) AT(u32, to + 4 * n) = AT(u32, cpu + SCRATCH + 4 * (k & 3)); DONE;
    }
    case 0xC6: {
      MODRM(1); SOURCE(b); u32 k = AT(u8, p), to = TO; p++; AT(v128_t, cpu + SCRATCH + 16) = b; AT(v128_t, cpu + SCRATCH) = V(reg);
      if (size16) { AT(u64, to) = AT(u64, cpu + SCRATCH + 8 * (k & 1)); AT(u64, to + 8) = AT(u64, cpu + SCRATCH + 16 + 8 * (k >> 1 & 1)); DONE; }
      for (u32 n = 0; n < 4; n++, k >>= 2) AT(u32, to + 4 * n) = AT(u32, cpu + SCRATCH + (n < 2 ? 0 : 16) + 4 * (k & 3)); DONE;
    }
    case 0xD7: { if (!size16) goto unknown; MODRM(0); if (mod != 3) goto unknown; R(reg) = wasm_i8x16_bitmask(V(rm)); DONE; }
    case 0x60: case 0x61: case 0x62: case 0x63: case 0x64: case 0x65: case 0x66: case 0x67: case 0x68: case 0x69: case 0x6A: case 0x6B: case 0x6C: case 0x6D: case 0x74: case 0x75: case 0x76: case 0xD4: case 0xD5: case 0xDB: case 0xDF: case 0xEB: case 0xEF:
    case 0xF8: case 0xF9: case 0xFA: case 0xFB: case 0xFC: case 0xFD: case 0xFE: case 0xDA: case 0xDE: case 0xEA: case 0xEE: {
      if (!size16) goto unknown; MODRM(0); SOURCE(b); packed_integer(op, &V(reg), b); DONE;
    }
    default: goto unknown;
  }

kernel:
  AT(u64, cpu + RIP) = rip; if (system_call()) return STOP;
  rip = AT(u64, cpu + RIP); known = ~0u; goto instruction;
jump:                       // forward: go on here; backward, so perhaps a loop: is it compiled, or should it be?
  if (target > rip) { rip = target; goto instruction; }
  rip = target;
  if (AT(i32, cpu + CONTROL)) goto stop;
  f = look_up(cpu, rip); if (!f) { if (!is_warm(cpu, rip)) goto instruction; AT(u64, cpu + RIP) = rip; AT(u32, cpu + LEFT) = start; f = (region *)(uintptr_t)ask(cpu); if (!f) goto instruction; }
elsewhere:                  // the compiled code at `rip` takes over; when this is somebody's nested guest call, it comes back here afterwards
  AT(u64, cpu + RIP) = rip;         // compiled code may stop at its very first step, and then this is where the thread goes on
  if (!nested) goto leave;
  if (depth >= MAX_CALLS) goto stop;
  target = go(f, cpu, depth, 1); if (target == STOP) return STOP; known = ~0u;
back:                       // a guest function has returned to `target`
  if (nested) { start = AT(u32, cpu + STARTS + 4 * (--nested % NESTED)); rip = target; goto instruction; }
  if (target >> 32) { AT(u64, cpu + RIP) = target; f = 0; goto leave; }       // no address of ours, and it must not look like STOP or JUMP: slot 0 finds out
  AT(u32, cpu + GIVEN) = start; return RETURNED(was, target);
leave:                      // the rest of the function is somebody else's
  AT(u32, cpu + LEFT) = start; AT(u32, cpu + SAVED_MASK) = ~0u;
#define SAVE(n, v) AT(u64, cpu + SAVED + 8 * (n)) = v
  SAVE(RSP, was_sp); SAVE(RBX, was_3); SAVE(RBP, was_5); SAVE(m64 ? 12 : RSI, was_a); SAVE(m64 ? 13 : RDI, was_b); if (m64) { SAVE(14, was_c); SAVE(15, was_d); }
  return JUMP((uintptr_t)f);
call:
  PUSH(next); rip = target; behind = next;
  if (AT(i32, cpu + CONTROL)) goto stop;
  f = look_up(cpu, rip); if (!f) { if (rip >> 32 || !is_warm(cpu, rip)) { CALLED; goto instruction; } AT(u64, cpu + RIP) = rip; AT(u32, cpu + LEFT) = rip; f = (region *)(uintptr_t)ask(cpu); if (!f) { CALLED; goto instruction; } }
  if (depth >= MAX_CALLS) goto stop;
  i32 takes = takes_flags(pages, (u32)behind, m64); if (takes) { wants_flags(rip); AT(u32, cpu + GIVEN) = 0; }        // compiled functions keep their flags to themselves otherwise
  AT(u64, cpu + RIP) = rip; rip = go(f, cpu, depth, (u32)target); if (rip == STOP) return STOP; known = ~0u;
  if (takes ? !AT(u32, cpu + GIVEN) : AT(u32, cpu + GIVEN) != (u32)target) AT(i32, cpu + CC_OP) = LOST;     // or they say that they gave them back, they or one that they jumped to
  AT(u32, cpu + GIVEN) = 0; goto instruction;
unknown:                    // the compiler takes it from here
  f = look_up(cpu, rip); if (!f) { AT(u64, cpu + RIP) = rip; AT(u32, cpu + LEFT) = start; f = (region *)(uintptr_t)find(cpu); } goto elsewhere;
stop:
  AT(i32, cpu + STATUS) = 0;
denied:                     // the reason is in the CPU block; nothing of the instruction has happened
  AT(u64, cpu + RIP) = rip; return STOP;
}
static void packed_integer(u32 op, v128_t *to, v128_t b) {
  v128_t a = *to, r;
  switch (op) {
    case 0x60: r = wasm_i8x16_shuffle(a, b, 0, 16, 1, 17, 2, 18, 3, 19, 4, 20, 5, 21, 6, 22, 7, 23); break;
    case 0x61: r = wasm_i16x8_shuffle(a, b, 0, 8, 1, 9, 2, 10, 3, 11); break;
    case 0x62: r = wasm_i32x4_shuffle(a, b, 0, 4, 1, 5); break;
    case 0x63: r = wasm_i8x16_narrow_i16x8(a, b); break;
    case 0x64: r = wasm_i8x16_gt(a, b); break;
    case 0x65: r = wasm_i16x8_gt(a, b); break;
    case 0x66: r = wasm_i32x4_gt(a, b); break;
    case 0x67: r = wasm_u8x16_narrow_i16x8(a, b); break;
    case 0x68: r = wasm_i8x16_shuffle(a, b, 8, 24, 9, 25, 10, 26, 11, 27, 12, 28, 13, 29, 14, 30, 15, 31); break;
    case 0x69: r = wasm_i16x8_shuffle(a, b, 4, 12, 5, 13, 6, 14, 7, 15); break;
    case 0x6A: r = wasm_i32x4_shuffle(a, b, 2, 6, 3, 7); break;
    case 0x6B: r = wasm_i16x8_narrow_i32x4(a, b); break;
    case 0x6C: r = wasm_i64x2_shuffle(a, b, 0, 2); break;
    case 0x6D: r = wasm_i64x2_shuffle(a, b, 1, 3); break;
    case 0x74: r = wasm_i8x16_eq(a, b); break;
    case 0x75: r = wasm_i16x8_eq(a, b); break;
    case 0x76: r = wasm_i32x4_eq(a, b); break;
    case 0xD4: r = wasm_i64x2_add(a, b); break;
    case 0xD5: r = wasm_i16x8_mul(a, b); break;
    case 0xDA: r = wasm_u8x16_min(a, b); break;
    case 0xDB: r = wasm_v128_and(a, b); break;
    case 0xDE: r = wasm_u8x16_max(a, b); break;
    case 0xDF: r = wasm_v128_andnot(b, a); break;
    case 0xEA: r = wasm_i16x8_min(a, b); break;
    case 0xEB: r = wasm_v128_or(a, b); break;
    case 0xEE: r = wasm_i16x8_max(a, b); break;
    case 0xEF: r = wasm_v128_xor(a, b); break;
    case 0xF8: r = wasm_i8x16_sub(a, b); break;
    case 0xF9: r = wasm_i16x8_sub(a, b); break;
    case 0xFA: r = wasm_i32x4_sub(a, b); break;
    case 0xFB: r = wasm_i64x2_sub(a, b); break;
    case 0xFC: r = wasm_i8x16_add(a, b); break;
    case 0xFD: r = wasm_i16x8_add(a, b); break;
    default: r = wasm_i32x4_add(a, b); break;
  }
  *to = r;
}
static __attribute__((noinline)) u64 cold32(u32 cpu, u32 depth) { return cold(cpu, depth, 0); }
static __attribute__((noinline)) u64 cold64(u32 cpu, u32 depth) { return cold(cpu, depth, 1); }
// Slot 0 of the table, and every slot whose region is not compiled yet.
EXPORT(enter) u64 enter(u32 cpu, u32 depth, u32 to) {
  if (to > 1) AT(u64, cpu + RIP) = to;
  u64 rip = AT(u64, cpu + RIP); u32 slot;
  if (to != 1) AT(u32, cpu + LEFT) = rip;      // a call: here a function begins
  AT(u32, cpu + SAVED_MASK) = 0;               // all registers are as they were at the call
  if (rip >> 32) return JUMP(find(cpu));
  if (is_warm(cpu, rip) && (slot = ask(cpu))) return JUMP(slot);
  if (AT(i32, cpu + CONTROL)) return STOP;
  if (depth >= MAX_CALLS) return STOP;         // everybody returns, and the outermost loop goes on here
  return wide_code() ? cold64(cpu, depth + 1) : cold32(cpu, depth + 1);
}
// Slot 2: compiled code left its function because the short check of an access did not answer. The instruction is done here, with the exact check, and what follows until compiled code takes over again.
EXPORT(retry) u64 retry(u32 cpu, u32 depth, u32 to) { (void)to; missed((u32)AT(u64, cpu + RIP)); if (depth >= MAX_CALLS) return STOP; return wide_code() ? cold64(cpu, depth + 1) : cold32(cpu, depth + 1); }
// Compiled code calls through a pointer, and the target is none of those it was compiled for: every 256th time this looks where from and where to, and whether the thread has to stop.
EXPORT(h14) i32 sample(u32 cpu, u32 to) { u32 site = AT(u32, (u32)R(RSP)); AT(i32, cpu + SAMPLES) = 256; if (went(cpu, site, to)) aim(site); return AT(i32, cpu + CONTROL) != 0; }
