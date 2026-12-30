// The parts that are not worth inline code: the run loop, the exact page check, lazy flags, wide division, string instructions, the rarer
// x87 instructions, CPUID and friends. Freestanding C for wasm32, one instance per guest thread, working on the guest's own memory.
#include <stdint.h>
typedef uint8_t u8; typedef uint16_t u16; typedef uint32_t u32; typedef uint64_t u64; typedef int32_t i32; typedef int64_t i64;

// ---- where things are (the same numbers as in compiler/src/op.rs) ----
enum { RIP = 24, GPR = 32, XMM = 448, MXCSR = 972, GS_BASE = 992, FS_BASE = 1000, CC_OP = 1008, DF = 1012, CC_A = 1016, CC_B = 1024, FPU_TOP = 1032, FPU_SW = 1036,
       FPU = 1056, FPU_CW = 1200, FPU_TAGS = 1202, STATUS = 3072, FAULT = 3080, FAULT_WRITE = 3088, SCRATCH = 3104, STORED = 3232, CAREFUL = 3248, LEFT = 3300, GIVEN = 3304, PASSED = 3308, SAMPLES = 3312, SAVED = 3840, SAVED_MASK = 3968, YMM_HIGH = 192, LOOKUP = 266240, LOOKUP_BITS = 15 };
enum { DENIED = 2, DIVIDE = 3, UNKNOWN = 4, PROTECTION = 7 };
enum { BITS = 0, ADD = 4, SUB = 8, LOGIC = 12, INC = 16, DEC = 20, SHIFT = 24, FCMP = 28, LOST = 32, QUIET = 64 };          // LOST: a compiled function or its caller kept its flags to itself; whoever reads them has to be heard
enum { CF = 1, PF = 4, AF = 16, ZF = 64, SF = 128, OF = 2048 };
enum { MAY_READ = 1, MAY_WRITE = 2, MAPPED_WRITABLE = 128 };   // page table bits; the last one: the mapping allows stores, though somebody may have to be told (pages.mjs)
enum { RAX, RCX, RDX, RBX, RSP, RBP, RSI, RDI };

#define AT(type, address) (*(type *)(uintptr_t)(address))
#define R(n) AT(u64, cpu + GPR + 8 * (n))
#define IMPORT(name) __attribute__((import_module("env"), import_name(#name)))
#define EXPORT(name) __attribute__((export_name(#name)))

IMPORT(find) u32 find(u32 cpu);                 // the table slot for the guest address at RIP; compiles it when needed
IMPORT(ask) u32 ask(u32 cpu);                   // the same for an address that has become warm; 0: not yet, go on interpreting
IMPORT(math) double math(i32 op, double x, double y);
IMPORT(learn) void learn(u32 back, u32 more);  // the function called just before `back` took so many bytes off the stack besides its return address
IMPORT(wants_flags) void wants_flags(u32 at);   // the caller of the function `at` reads flags that the function sets
IMPORT(aim) void aim(u32 site);                 // a call through a pointer, `site` behind it, goes somewhere else than its code expects
IMPORT(missed) void missed(u32 at);              // the short check of the instruction at `at` did not answer
IMPORT(lost_flags) void lost_flags(void);       // somebody reads flags that were not handed over: from now on all are
IMPORT(now) double now(void);                   // milliseconds

// Per instance, given when it is made: this thread's CPU block and the page table.
__asm__(".globaltype cpu_block, i32, immutable\n.import_module cpu_block, env\n.import_name cpu_block, cpu\n"
        ".globaltype page_table, i32, immutable\n.import_module page_table, env\n.import_name page_table, pages\n");
static inline u32 cpu_block(void) { u32 v; __asm__("global.get cpu_block\nlocal.set %0" : "=r"(v)); return v; }
__asm__(".globaltype wide_code, i32, immutable\n.import_module wide_code, env\n.import_name wide_code, wide\n");
static inline i32 wide_code(void) { i32 v; __asm__("global.get wide_code\nlocal.set %0" : "=r"(v)); return v; }        // 1: 64-bit code
static inline u32 page_table(void) { u32 v; __asm__("global.get page_table\nlocal.set %0" : "=r"(v)); return v; }

// A compiled region: (CPU block, how deep calls are nested, the guest address it is called for; 0: that is in RIP; 1: the same, and it is no call but a jump) -> the next guest address,
// STOP, or JUMP minus the table slot to go on in (RIP is stored then).
typedef u64 region(u32 cpu, u32 depth, u32 to);

enum { CONTROL = 1773568 };
#define STOP (~0ull)
// So no tail call ever goes into another module (compiler/src/op.rs says why).
#define JUMP(slot) ((u64)(-2ll - (i64)(slot)))
static inline region *slot_of(u64 r) { return (region *)(uintptr_t)(u32)(-2ll - (i64)r); }
static u64 follow(u32 cpu, u32 depth, u64 r) { while ((i64)r < -1) r = slot_of(r)(cpu, depth, 1); return r; }
// What a guest call comes back with: the address behind it. The next bits say how many bytes besides the return address the function took off the
// stack. UNUSUAL: the stack pointer or one of the registers that a function has to preserve is not what the caller goes by.
#define UNUSUAL (1ull << 62)
#define MORE_AT (wide_code() ? 48 : 32)
#define PLACE ((1ull << MORE_AT) - 1)
#define AS_WORD(v) (wide_code() ? (u64)(v) : (u64)(u32)(v))
// The preserved registers and the stack pointer, as they were when a function was called
#define PRESERVED(name, from) u64 name##_sp = from(RSP), name##_3 = from(RBX), name##_5 = from(RBP), name##_a = from(wide_code() ? 12 : RSI), name##_b = from(wide_code() ? 13 : RDI), name##_c = wide_code() ? from(14) : 0, name##_d = wide_code() ? from(15) : 0
// The guest is at `to` now: what does the function return that was called with these?
#define RETURNED(name, to) ({ u64 to_ = (to), more_ = AS_WORD(R(RSP) - name##_sp - (wide_code() ? 8 : 4)); \
    u64 other_ = AS_WORD((name##_3 ^ R(RBX)) | (name##_5 ^ R(RBP)) | (name##_a ^ R(wide_code() ? 12 : RSI)) | (name##_b ^ R(wide_code() ? 13 : RDI)) | (wide_code() ? (name##_c ^ R(14)) | (name##_d ^ R(15)) : 0)); \
    more_ < 16384 && !other_ ? to_ | more_ << MORE_AT : to_ | UNUSUAL; })
#define SAVED_OR_NOW(n) (mask >> (n) & 1 ? AT(u64, cpu + SAVED + 8 * (n)) : R(n))
// A region called `r` instead of what its caller expects. It goes on where that leads. 0: it is as expected after all; else what the caller has to return.
EXPORT(h12) u64 settle(u32 cpu, u32 depth, u64 r, u64 expected) {
  if (r == STOP) return r;
  if ((i64)r < -1) {
    u32 mask = AT(u32, cpu + SAVED_MASK); PRESERVED(was, SAVED_OR_NOW);
    r = follow(cpu, depth, r); if (r == STOP) return r;
    r = RETURNED(was, r & PLACE);
  }
  if (r == expected) return 0;
  if ((r & PLACE) != (expected & PLACE)) return (r & PLACE) | UNUSUAL;      // somebody further out waits for this address, or the run loop goes on there
  if (!(r & UNUSUAL)) learn(expected & PLACE, r >> MORE_AT);
  AT(u64, cpu + RIP) = expected & PLACE; return JUMP(0);                    // here, but with other registers: the rest of this function is entered anew
}
// A region that cannot start: the thread has to stop, or the calls nest too deeply for the browser's stack; then everybody returns and the
// outermost loop goes on at this address.
EXPORT(h11) u64 pause(u32 to) { AT(u64, cpu_block() + RIP) = to; return STOP; }
// Out of a compiled function by a jump: what whoever goes on has to know of its beginning (interpret.c, `leave`)
EXPORT(h13) u64 leave_function(u32 cpu, u32 start, u32 kept, u64 to, u32 b, u32 sp, u32 bp, u32 si, u32 di) {
  AT(u32, cpu + LEFT) = start; AT(u32, cpu + SAVED_MASK) = kept;
  AT(u32, cpu + SAVED + 8 * RBX) = b; AT(u32, cpu + SAVED + 8 * RSP) = sp; AT(u32, cpu + SAVED + 8 * RBP) = bp; AT(u32, cpu + SAVED + 8 * RSI) = si; AT(u32, cpu + SAVED + 8 * RDI) = di; return to;
}
// Slot 1: stop the run.
EXPORT(stop) u64 stop(u32 cpu, u32 depth, u32 to) { return (void)cpu, (void)depth, (void)to, STOP; }

static inline region *look_up(u32 cpu, u64 rip) {
  u32 a = (u32)rip, h = (a ^ a >> LOOKUP_BITS) & ((1 << LOOKUP_BITS) - 1);
  u64 e = AT(u64, cpu + LOOKUP + 8 * h);
  return (region *)(uintptr_t)((e & 0xFFFFFFFF) == rip ? (u32)(e >> 32) : 0);
}
EXPORT(run) i32 run(u32 cpu) {
  for (;;) {
    AT(u32, cpu + 3276)++;       // how often the outer loop goes round: a high number means calls that do not return to their callers
    AT(u32, cpu + LEFT) = 0;     // nobody knows which function this address belongs to
    u64 next = follow(cpu, 0, look_up(cpu, AT(u64, cpu + RIP))(cpu, 0, 1));
    if (next == STOP) return AT(i32, cpu + STATUS);
    AT(u64, cpu + RIP) = next & PLACE;
  }
}

// ---- memory ----
static i32 refuse(u64 address, i32 write) {
  u32 cpu = cpu_block();
  AT(i32, cpu + STATUS) = DENIED; AT(u64, cpu + FAULT) = address; AT(i32, cpu + FAULT_WRITE) = write;
  return 0;
}
// Careful: one instruction alone. It may also store to a page with compiled code or a watched page; what it stored there is noted for the caller.
static __attribute__((noinline)) i32 allowed(u64 address, u32 size, i32 write) {
  i32 careful = AT(i32, cpu_block() + CAREFUL);
  u32 need = write ? careful ? MAPPED_WRITABLE : MAY_WRITE : MAY_READ, noted = 0;
  u64 last = address + size - 1;
  if (last < address || last >> 32) return refuse(address >> 32 ? address : 1ull << 32, write);
  for (u32 p = (u32)(address >> 12); p <= (u32)(last >> 12); p++) {
    u32 page = AT(u8, page_table() + p);
    if (!(page & need)) return refuse(p == (u32)(address >> 12) ? address : (u64)p << 12, write);
    if (write && !(page & MAY_WRITE)) noted = 1;
  }
  if (noted) {
    u32 cpu = cpu_block(); u64 from = AT(u64, cpu + STORED), to = AT(u64, cpu + STORED + 8);
    if (to == 0 || address < from) AT(u64, cpu + STORED) = address;
    if (last + 1 > to) AT(u64, cpu + STORED + 8) = last + 1;
  }
  return 1;
}
EXPORT(h0) i32 check(u64 address, i32 how) {
  // the last page of a mapping, and the access stays inside it: the usual reason to be asked
  if (!(address >> 32) && AT(u8, page_table() + (u32)(address >> 12)) & (how & 1 ? MAY_WRITE : MAY_READ) && ((u32)address & 4095) + (how >> 1) <= 4096) return 1;
  return allowed(address, how >> 1, how & 1);
}

// ---- flags ----
static u32 zsp(u64 r, u32 size) {
  u64 m = size == 8 ? ~0ull : (1ull << 8 * size) - 1;
  return (r & m ? 0 : ZF) | (r >> (8 * size - 1) & 1 ? SF : 0) | (__builtin_popcount(r & 255) & 1 ? 0 : PF);
}
EXPORT(h1) i32 flags(i32 op, u64 a, u64 b) {
  u32 size = 1u << (op & 3), top = 8 * size - 1; u64 m = size == 8 ? ~0ull : (1ull << 8 * size) - 1, r;
  if ((op & ~3) != (LOST | QUIET)) op &= ~QUIET;
  switch (op & ~3) {
    case BITS: return (i32)a;
    case LOST: lost_flags(); return 0;
    case LOST | QUIET: AT(u32, cpu_block() + PASSED)++; return 0;
    case ADD: r = (a + b) & m; return zsp(r, size) | (r < a) | ((a ^ b ^ r) & AF) | ((a ^ r) & (b ^ r)) >> top << 11 & OF;
    case SUB: r = (a - b) & m; return zsp(r, size) | (a < b) | ((a ^ b ^ r) & AF) | ((a ^ b) & (a ^ r)) >> top << 11 & OF;
    case LOGIC: return zsp(a, size);
    case INC: return zsp(a, size) | (b & CF) | ((a & 15) == 0 ? AF : 0) | (a == 1ull << top ? OF : 0);
    case DEC: return zsp(a, size) | (b & CF) | ((a & 15) == 15 ? AF : 0) | (a == (1ull << top) - 1 ? OF : 0);
    case SHIFT: return zsp(a, size) | (b & (CF | AF | OF));
    default: { double x, y; __builtin_memcpy(&x, &a, 8); __builtin_memcpy(&y, &b, 8); return x != x || y != y ? ZF | PF | CF : x < y ? CF : x == y ? ZF : 0; }
  }
}

// ---- wide arithmetic ----
EXPORT(h6) u64 mul_high(u64 a, u64 b) {
  u64 al = (u32)a, ah = a >> 32, bl = (u32)b, bh = b >> 32, m = ah * bl + (al * bl >> 32), n;
  __asm__("" : "+r"(m));             // keeps the compiler from turning this into a call of a 128-bit multiplication that is not there
  n = al * bh + (u32)m;
  return ah * bh + (m >> 32) + (n >> 32);
}
EXPORT(h7) i64 mul_high_signed(i64 a, i64 b) { return (i64)(mul_high(a, b) - (a < 0 ? b : 0) - (b < 0 ? a : 0)); }
// 128 / 64 bits, bit by bit; the caller has made sure that the quotient fits.
static u64 divide(u64 hi, u64 lo, u64 d, u64 *rest) {
  for (i32 n = 0; n < 64; n++) { u64 carry = hi >> 63; hi = hi << 1 | lo >> 63; lo <<= 1; if (carry || hi >= d) { hi -= d; lo |= 1; } }
  *rest = hi; return lo;
}
static i32 protection(u32 cpu) { AT(i32, cpu + STATUS) = PROTECTION; return 1; }
static i32 divide_error(u32 cpu) { AT(i32, cpu + STATUS) = DIVIDE; return 1; }
EXPORT(h3) i32 div_unsigned(u32 cpu, u64 d, i32 size) {
  (void)size; u64 lo = AT(u64, cpu + SCRATCH), hi = AT(u64, cpu + SCRATCH + 8);
  if (hi >= d) return divide_error(cpu);
  AT(u64, cpu + SCRATCH) = divide(hi, lo, d, &AT(u64, cpu + SCRATCH + 8)); return 0;
}
EXPORT(h4) i32 div_signed(u32 cpu, u64 d, i32 size) {
  (void)size; u64 lo = AT(u64, cpu + SCRATCH), hi = AT(u64, cpu + SCRATCH + 8), rest;
  i32 n_neg = (i64)hi < 0, d_neg = (i64)d < 0;
  if (n_neg) { lo = -lo; hi = ~hi + (lo == 0); }
  if (d_neg) d = -d;
  if (hi >= d) return divide_error(cpu);
  u64 q = divide(hi, lo, d, &rest);
  if (n_neg != d_neg ? q > 1ull << 63 : q >> 63) return divide_error(cpu);
  AT(u64, cpu + SCRATCH) = n_neg != d_neg ? -q : q; AT(u64, cpu + SCRATCH + 8) = n_neg ? -rest : rest; return 0;
}

// ---- REP string instructions ----
static u64 load(u32 at, u32 size) { return size == 1 ? AT(u8, at) : size == 2 ? AT(u16, at) : size == 4 ? AT(u32, at) : AT(u64, at); }
static void store(u32 at, u32 size, u64 v) { if (size == 1) AT(u8, at) = v; else if (size == 2) AT(u16, at) = v; else if (size == 4) AT(u32, at) = v; else AT(u64, at) = v; }
EXPORT(h5) i32 string(u32 cpu, i32 kind) {
  u32 op = kind & 0xFE, size = kind >> 8 & 15, repne = kind >> 16 & 1, narrow = (kind >> 20 & 15) == 4, seg = kind >> 24 & 3;
  u64 mask = narrow ? 0xFFFFFFFF : ~0ull, count = R(RCX) & mask, si = R(RSI) & mask, di = R(RDI) & mask, base = seg == 1 ? AT(u64, cpu + FS_BASE) : seg == 2 ? AT(u64, cpu + GS_BASE) : 0;
  i32 down = AT(i32, cpu + DF), uses_si = op == 0xA4 || op == 0xA6 || op == 0xAC, uses_di = op != 0xAC, denied = 0, done = 0;
  i64 step = down ? -(i64)size : size;
  while (count && !done) {
    // as many elements as fit into the pages at hand (at least one)
    u64 n = count, s = si + base;
    if (uses_si) { u64 room = down ? ((s & 4095) + size) / size : (4096 - (s & 4095)) / size; if (room < n) n = room ? room : 1; }
    if (uses_di) { u64 room = down ? ((di & 4095) + size) / size : (4096 - (di & 4095)) / size; if (room < n) n = room ? room : 1; }
    u64 s0 = down ? s - (n - 1) * size : s, d0 = down ? di - (n - 1) * size : di;
    if (uses_si && !allowed(s0, n * size, 0) || uses_di && !allowed(d0, n * size, op == 0xA4 || op == 0xAA)) {
      if (n == 1) { denied = 1; break; }
      n = 1; s0 = s; d0 = di;   // element by element up to the one that is refused
      if (uses_si && !allowed(s0, size, 0) || uses_di && !allowed(d0, size, op == 0xA4 || op == 0xAA)) { denied = 1; break; }
    }
    u32 a = (u32)s, d = (u32)di; u64 made = n;
    switch (op) {
      case 0xA4:
        if (!down && (d <= a || d >= a + n * size) || down && (d >= a || d + n * size <= a)) __builtin_memmove((void *)(uintptr_t)(u32)d0, (void *)(uintptr_t)(u32)s0, n * size);
        else for (u64 k = 0; k < n; k++) store(d + k * step, size, load(a + k * step, size));
        break;
      case 0xAA: {
        u64 v = R(RAX);
        if (size == 1) __builtin_memset((void *)(uintptr_t)(u32)d0, (u8)v, n); else for (u64 k = 0; k < n; k++) store((u32)d0 + k * size, size, v);
        break;
      }
      case 0xAC: { u64 v = load(a + (n - 1) * step, size); if (size == 8) R(RAX) = v; else if (size == 4) R(RAX) = (u32)v; else store(cpu + GPR, size, v); break; }
      default: {
        u64 m = size == 8 ? ~0ull : (1ull << 8 * size) - 1, x = R(RAX) & m, y = 0;
        for (made = 0; made < n; ) {
          if (op == 0xA6) x = load(a + made * step, size);
          y = load(d + made * step, size); made++;
          if ((x == y) == repne) { done = 1; break; }
        }
        AT(i32, cpu + CC_OP) = SUB | __builtin_ctz(size); AT(u64, cpu + CC_A) = x; AT(u64, cpu + CC_B) = y;
      }
    }
    count -= made;
    if (uses_si) si = (si + made * step) & mask;
    if (uses_di) di = (di + made * step) & mask;
  }
  R(RCX) = count; if (uses_si) R(RSI) = si; if (uses_di) R(RDI) = di;
  if (!denied) AT(i32, cpu + STATUS) = 0;
  return denied;
}

// ---- x87 ----
static double as_double(u64 v) { double d; __builtin_memcpy(&d, &v, 8); return d; }
static u64 as_bits(double d) { u64 v; __builtin_memcpy(&v, &d, 8); return v; }
static double from80(u32 at) {
  u64 m = AT(u64, at); u16 se = AT(u16, at + 8); u64 sign = (u64)(se >> 15) << 63; i32 e = se & 0x7FFF;
  if (e == 0x7FFF) return as_double(sign | 0x7FFull << 52 | (m << 1 ? 1ull << 51 | m >> 11 & ((1ull << 51) - 1) : 0));
  if (!m) return as_double(sign);
  i32 z = __builtin_clzll(m); m <<= z; e -= z;
  i32 x = e - 16383 + 1023, drop = 11;
  if (x >= 0x7FF) return as_double(sign | 0x7FFull << 52);
  if (x <= 0) { drop += 1 - x; x = 0; if (drop > 64) return as_double(sign); }
  u64 keep = drop == 64 ? 0 : m >> drop, half = 1ull << (drop - 1), rest = m & (half | (half - 1));
  if (x) keep &= (1ull << 52) - 1;
  keep |= (u64)x << 52;
  if (rest > half || rest == half && keep & 1) keep++;      // may carry into the exponent, which is right
  return as_double(sign | keep);
}
static void to80(u32 at, double d) {
  u64 v = as_bits(d), m = v & ((1ull << 52) - 1); i32 e = v >> 52 & 0x7FF; u16 sign = v >> 63 << 15;
  if (e == 0x7FF) { m = 1ull << 63 | m << 11; e = 0x7FFF; }
  else if (e) { m = 1ull << 63 | m << 11; e += 16383 - 1023; }
  else if (m) { i32 z = __builtin_clzll(m); m <<= z; e = 16383 - 1022 + 11 - z; }
  AT(u64, at) = m; AT(u16, at + 8) = sign | e;
}
#define TOP AT(i32, cpu + FPU_TOP)
#define ST(n) AT(double, cpu + FPU + 16 * ((TOP + (n)) & 7))
static void push(u32 cpu, double v) { TOP = (TOP - 1) & 7; AT(u16, cpu + FPU_TAGS) |= 1 << TOP; ST(0) = v; }
static double pop(u32 cpu) { double v = ST(0); AT(u16, cpu + FPU_TAGS) &= ~(1 << TOP); TOP = (TOP + 1) & 7; return v; }
static u32 status_word(u32 cpu) { return AT(u32, cpu + FPU_SW) | TOP << 11; }
static void set_status_word(u32 cpu, u32 v) { AT(u32, cpu + FPU_SW) = v & ~0x3800; TOP = v >> 11 & 7; }
static void conditions(u32 cpu, u32 c) { AT(u32, cpu + FPU_SW) = AT(u32, cpu + FPU_SW) & ~0x4700 | c; }
static u32 full_tags(u32 cpu) {
  u32 t = 0;
  for (u32 n = 0; n < 8; n++) {
    double v = AT(double, cpu + FPU + 16 * n); u32 e = as_bits(v) >> 52 & 0x7FF;
    t |= (!(AT(u16, cpu + FPU_TAGS) >> n & 1) ? 3 : v == 0 ? 1 : e == 0 || e == 0x7FF ? 2 : 0) << 2 * n;
  }
  return t;
}
static u32 environment(u32 cpu, u32 at, u32 size, i32 save) {
  if (size == 2) {
    if (save) { AT(u16, at) = AT(u16, cpu + FPU_CW); AT(u16, at + 2) = status_word(cpu); AT(u16, at + 4) = full_tags(cpu); for (u32 n = 6; n < 14; n += 2) AT(u16, at + n) = 0; }
    else { AT(u16, cpu + FPU_CW) = AT(u16, at); set_status_word(cpu, AT(u16, at + 2)); u32 t = 0; for (u32 n = 0; n < 8; n++) if ((AT(u16, at + 4) >> 2 * n & 3) != 3) t |= 1 << n; AT(u16, cpu + FPU_TAGS) = t; }
    return at + 14;
  }
  if (save) { AT(u32, at) = 0xFFFF0000 | AT(u16, cpu + FPU_CW); AT(u32, at + 4) = 0xFFFF0000 | status_word(cpu); AT(u32, at + 8) = 0xFFFF0000 | full_tags(cpu); for (u32 n = 12; n < 28; n += 4) AT(u32, at + n) = n == 24 ? 0xFFFF0000 : 0; }
  else { AT(u16, cpu + FPU_CW) = AT(u16, at); set_status_word(cpu, AT(u16, at + 4)); u32 t = 0; for (u32 n = 0; n < 8; n++) if ((AT(u16, at + 8) >> 2 * n & 3) != 3) t |= 1 << n; AT(u16, cpu + FPU_TAGS) = t; }
  return at + 28;
}
static void init(u32 cpu) { AT(u16, cpu + FPU_CW) = 0x37F; AT(u16, cpu + FPU_TAGS) = 0; AT(u32, cpu + FPU_SW) = 0; TOP = 0; }
enum { M_SIN, M_COS, M_TAN, M_ATAN2, M_EXP2M1, M_LOG2, M_LOG2P1, M_REM, M_REM1, M_SCALE };
// What JavaScript calculates; an invalid operation gives the processor's NaN, which is negative.
static double library(i32 op, double x, double y) { double r = math(op, x, y); return r != r && x == x && y == y ? as_double(0xFFF8ull << 48) : r != r ? x != x ? x : y : r; }
EXPORT(h8) i32 x87(u32 cpu, u32 at, i32 op) {
  switch (op & 0x1FF) {
    case 0x35: push(cpu, from80(at)); break;
    case 0x37: to80(at, pop(cpu)); break;
    case 0x74: { double v = 0, p = 1; for (u32 n = 0; n < 9; n++) { u8 b = AT(u8, at + n); v += (b & 15) * p; p *= 10; v += (b >> 4) * p; p *= 10; } push(cpu, AT(u8, at + 9) & 128 ? -v : v); break; }
    case 0x76: { double v = __builtin_rint(pop(cpu)); AT(u8, at + 9) = as_bits(v) >> 63 ? 128 : 0; u64 q = (u64)__builtin_fabs(v); for (u32 n = 0; n < 9; n++) { u32 lo = q % 10; q /= 10; u32 hi = q % 10; q /= 10; AT(u8, at + n) = hi << 4 | lo; } break; }
    case 0x14: environment(cpu, at, op >> 9 & 15, 0); break;
    case 0x16: environment(cpu, at, op >> 9 & 15, 1); AT(u16, cpu + FPU_CW) |= 63; break;
    case 0x54: at = environment(cpu, at, op >> 9 & 15, 0); for (u32 n = 0; n < 8; n++) ST(n) = from80(at + 10 * n); break;
    case 0x56: at = environment(cpu, at, op >> 9 & 15, 1); for (u32 n = 0; n < 8; n++) to80(at + 10 * n, ST(n)); init(cpu); break;
    case 0x1E5: { u64 v = as_bits(ST(0)); u32 e = v >> 52 & 0x7FF, m = (v << 12) != 0, s = v >> 63 << 9; conditions(cpu, s | (!(AT(u16, cpu + FPU_TAGS) >> TOP & 1) ? 0x4100 : e == 0x7FF ? m ? 0x100 : 0x500 : e ? 0x400 : m ? 0x4400 : 0x4000)); break; }
    case 0x1F0: ST(0) = library(M_EXP2M1, ST(0), 0); break;
    case 0x1F1: { double x = pop(cpu); ST(0) = ST(0) * library(M_LOG2, x, 0); break; }
    case 0x1F2: ST(0) = library(M_TAN, ST(0), 0); push(cpu, 1); conditions(cpu, 0); break;
    case 0x1F3: { double x = pop(cpu); ST(0) = library(M_ATAN2, ST(0), x); break; }
    case 0x1F4: {
      double v = ST(0);
      if (v == 0) { ST(0) = -__builtin_inf(); push(cpu, v); break; }
      if (v != v || v - v != 0) { ST(0) = v != v ? v : __builtin_inf(); push(cpu, v); break; }
      u64 b = as_bits(v); i32 e = b >> 52 & 0x7FF; if (!e) { b = as_bits(v * 0x1p54); e = (b >> 52 & 0x7FF) - 54; }
      ST(0) = e - 1023; push(cpu, as_double(b & ~(0x7FFull << 52) | 1023ull << 52)); break;
    }
    case 0x1F5: case 0x1F8: {   // the whole remainder in one step; C0, C3 and C1 get the lowest bits of the quotient
      double x = ST(0), y = ST(1), d = __builtin_fabs(y), r = library((op & 15) == 5 ? M_REM1 : M_REM, x, y); u32 b = 0;
      if (x - x == 0 && y - y == 0 && y != 0) {
        double e = d < 0x1p1000 ? library(M_REM, __builtin_fabs(x), 8 * d) : __builtin_fabs(x), rest = library(M_REM, e, d);
        b = (u32)((e - rest) / d + 0.5);
        if ((op & 15) == 5 && (rest > d - rest || rest == d - rest && b & 1)) b++;
      }
      ST(0) = r; conditions(cpu, (b >> 2 & 1) << 8 | (b >> 1 & 1) << 14 | (b & 1) << 9); break;
    }
    case 0x1F9: { double x = pop(cpu); ST(0) = ST(0) * library(M_LOG2P1, x, 0); break; }
    case 0x1FB: { double x = ST(0); ST(0) = library(M_SIN, x, 0); push(cpu, library(M_COS, x, 0)); conditions(cpu, 0); break; }
    case 0x1FD: ST(0) = library(M_SCALE, ST(0), __builtin_trunc(ST(1))); break;
    case 0x1FE: ST(0) = library(M_SIN, ST(0), 0); conditions(cpu, 0); break;
    case 0x1FF: ST(0) = library(M_COS, ST(0), 0); conditions(cpu, 0); break;
  }
  return 0;
}

// ---- the rest ----
static void cpuid(u32 cpu) {
  u32 leaf = R(RAX), sub = R(RCX), a = 0, b = 0, c = 0, d = 0;
  switch (leaf) {
    case 0: a = 13; b = 0x756E6547; d = 0x49656E69; c = 0x6C65746E; break;                         // "GenuineIntel": what programs expect SSE from
    case 1: a = 0x000106E5; b = 0x00010800; d = 0x07808151 | 1 << 26 | 1 << 11 | 1 << 13 | 1 << 14 | 1 << 19;
            c = 1 | 1 << 9 | 1 << 12 | 1 << 13 | 1 << 19 | 1 << 20 | 1 << 22 | 1 << 23 | 1 << 26 | 1 << 27 | 1 << 28 | 1 << 29 | 1u << 31; break;   // SSE3 SSSE3 FMA CX16 SSE4.1 SSE4.2 MOVBE POPCNT XSAVE OSXSAVE AVX F16C, and "runs under a hypervisor"
    case 2: a = 0x00FEFF01; break;
    case 4: if (sub == 0) { a = 0x121; b = 7 << 22 | 63; c = 63; } else if (sub == 1) { a = 0x122; b = 7 << 22 | 63; c = 63; } else if (sub == 2) { a = 0x143; b = 7 << 22 | 63; c = 2047; } else if (sub == 3) { a = 0x163; b = 15 << 22 | 63; c = 8191; } break;
    case 7: if (sub == 0) b = 1 | 1 << 3 | 1 << 5 | 1 << 8 | 1 << 9; break;                          // FSGSBASE BMI1 AVX2 BMI2, fast REP MOVSB
    case 13: if (sub == 0) { a = 7; b = c = 832; } else if (sub == 1) { a = 7; b = 832; } else if (sub == 2) { a = 256; b = 576; } break;
    case 0x80000000: a = 0x80000008; break;
    case 0x80000001: d = 1 << 11 | 1 << 20 | 1 << 27 | 1 << 29; c = 1 | 1 << 5; break;
    case 0x80000002: case 0x80000003: case 0x80000004: if (leaf == 0x80000002) { a = 0x41626557; b = 0x6D657373; c = 0x20796C62; d = 0x20555043; } break;   // "WebAssembly CPU "; no static data in this module
    case 0x80000006: c = 0x08006040; break;
    case 0x80000008: a = 0x3028; break;
  }
  R(RAX) = a; R(RBX) = b; R(RCX) = c; R(RDX) = d;
}
static void fxsave(u32 cpu, u32 at) {
  for (u32 n = 0; n < 32; n += 8) AT(u64, at + n) = 0;
  AT(u16, at) = AT(u16, cpu + FPU_CW); AT(u16, at + 2) = status_word(cpu); AT(u8, at + 4) = AT(u16, cpu + FPU_TAGS); AT(u32, at + 24) = AT(u32, cpu + MXCSR); AT(u32, at + 28) = 0xFFFF;
  for (u32 n = 0; n < 8; n++) { to80(at + 32 + 16 * n, ST(n)); AT(u16, at + 42 + 16 * n) = 0; AT(u32, at + 44 + 16 * n) = 0; }
  for (u32 n = 0; n < 256; n += 8) AT(u64, at + 160 + n) = AT(u64, cpu + XMM + n);
}
static void fxrstor(u32 cpu, u32 at) {
  AT(u16, cpu + FPU_CW) = AT(u16, at); set_status_word(cpu, AT(u16, at + 2)); AT(u16, cpu + FPU_TAGS) = AT(u8, at + 4); AT(u32, cpu + MXCSR) = AT(u32, at + 24) & 0xFFFF;
  for (u32 n = 0; n < 8; n++) ST(n) = from80(at + 32 + 16 * n);
  for (u32 n = 0; n < 256; n += 8) AT(u64, cpu + XMM + n) = AT(u64, at + 160 + n);
}
static i32 avx_in_use(u32 cpu) { u64 any = 0; for (u32 n = 0; n < 256; n += 8) any |= AT(u64, cpu + YMM_HIGH + n); return any != 0; }
static i32 xsave(u32 cpu, u32 at, i32 kind) {   // 4 XSAVE, 6 XSAVEOPT, 12 XSAVEC
  u32 want = R(RAX) & 7, used = 3 | (avx_in_use(cpu) ? 4 : 0);
  if (at & 63) return protection(cpu);
  if (want & 4 && !allowed((u64)at + 576, 256, 1)) return 1;
  if (want & 1) {
    AT(u16, at) = AT(u16, cpu + FPU_CW); AT(u16, at + 2) = status_word(cpu); AT(u16, at + 4) = AT(u16, cpu + FPU_TAGS) & 255; AT(u16, at + 6) = 0; AT(u64, at + 8) = 0; AT(u64, at + 16) = 0;
    for (u32 n = 0; n < 8; n++) { to80(at + 32 + 16 * n, ST(n)); AT(u16, at + 42 + 16 * n) = 0; AT(u32, at + 44 + 16 * n) = 0; }
  }
  if (want & (kind == 12 ? 2 : 6)) { AT(u32, at + 24) = AT(u32, cpu + MXCSR); AT(u32, at + 28) = 0xFFFF; }
  if (want & 2) for (u32 n = 0; n < 256; n += 8) AT(u64, at + 160 + n) = AT(u64, cpu + XMM + n);
  if (want & 4 && (kind == 4 || used & 4)) for (u32 n = 0; n < 256; n += 8) AT(u64, at + 576 + n) = AT(u64, cpu + YMM_HIGH + n);
  if (kind == 12) { AT(u64, at + 512) = want & used; AT(u64, at + 520) = 1ull << 63 | want; for (u32 n = 528; n < 576; n += 8) AT(u64, at + n) = 0; }
  else AT(u64, at + 512) = AT(u64, at + 512) & ~(u64)want | (want & used);
  return 0;
}
static i32 xrstor(u32 cpu, u32 at) {
  u32 want = R(RAX) & 7; u64 has = AT(u64, at + 512), form = AT(u64, at + 520); i32 packed = form >> 63;
  if (at & 63 || has & ~7ull || !packed && (form || AT(u64, at + 528)) || packed && (form & 0x7FFFFFFFFFFFFFF8ull || has & ~form)) return protection(cpu);
  if (want & 4 && !allowed((u64)at + 576, 256, 0)) return 1;
  if ((packed ? want & has & 2 : want & 6) && AT(u32, at + 24) >> 16) return protection(cpu);
  if (want & 1) {
    if (has & 1) { AT(u16, cpu + FPU_CW) = AT(u16, at); set_status_word(cpu, AT(u16, at + 2)); AT(u16, cpu + FPU_TAGS) = AT(u8, at + 4); for (u32 n = 0; n < 8; n++) ST(n) = from80(at + 32 + 16 * n); }
    else { AT(u16, cpu + FPU_CW) = 0x37F; set_status_word(cpu, 0); AT(u16, cpu + FPU_TAGS) = 0; for (u32 n = 0; n < 128; n += 8) AT(u64, cpu + FPU + n) = 0; }
  }
  if (packed) { if (want & 2) AT(u32, cpu + MXCSR) = has & 2 ? AT(u32, at + 24) : 0x1F80; } else if (want & 6) AT(u32, cpu + MXCSR) = AT(u32, at + 24);
  if (want & 2) for (u32 n = 0; n < 256; n += 8) AT(u64, cpu + XMM + n) = has & 2 ? AT(u64, at + 160 + n) : 0;
  if (want & 4) for (u32 n = 0; n < 256; n += 8) AT(u64, cpu + YMM_HIGH + n) = has & 4 ? AT(u64, at + 576 + n) : 0;
  return 0;
}
// PCMPESTRM, PCMPESTRI, PCMPISTRM, PCMPISTRI (SDM volume 2, 4.1). The operands are in the scratch cells.
static i32 element(u32 at, i32 n, i32 kind) { return kind == 0 ? AT(u8, at + n) : kind == 1 ? AT(u16, at + 2 * n) : kind == 2 ? AT(int8_t, at + n) : AT(int16_t, at + 2 * n); }
static i32 explicit_length(u64 v, i32 wide, i32 n) { i64 l = wide ? (i64)v : (i32)v; if (l < 0) l = l < -n ? n : -l; return l > n ? n : (i32)l; }
static void string_compare(u32 cpu, u32 op, u32 imm, i32 wide) {
  u32 a = cpu + SCRATCH, b = a + 16; i32 kind = imm & 3, n = kind & 1 ? 8 : 16, la = 0, lb = 0, r = 0;
  if (op & 2) { while (la < n && element(a, la, kind)) la++; while (lb < n && element(b, lb, kind)) lb++; }
  else { la = explicit_length(R(RAX), wide, n); lb = explicit_length(R(RDX), wide, n); }
  for (i32 j = 0; j < n; j++) {
    i32 hit = 0;
    switch (imm >> 2 & 3) {
      case 0: for (i32 i = 0; i < la && j < lb; i++) hit |= element(a, i, kind) == element(b, j, kind); break;
      case 1: for (i32 i = 0; i + 1 < la && j < lb; i += 2) hit |= element(a, i, kind) <= element(b, j, kind) && element(b, j, kind) <= element(a, i + 1, kind); break;
      case 2: hit = j < la && j < lb ? element(a, j, kind) == element(b, j, kind) : j >= la && j >= lb; break;
      default: hit = 1; for (i32 i = 0; i < la && i + j < n; i++) if (i + j >= lb || element(a, i, kind) != element(b, i + j, kind)) { hit = 0; break; }
    }
    r |= hit << j;
  }
  i32 all = (1 << n) - 1;
  if (imm & 16) r ^= imm & 32 ? (1 << lb) - 1 : all;
  AT(i32, cpu + CC_OP) = BITS; AT(u64, cpu + CC_A) = (r ? CF : 0) | (lb < n ? ZF : 0) | (la < n ? SF : 0) | (r & 1 ? OF : 0);
  if (op & 1) { R(RCX) = !r ? n : imm & 64 ? 31 - __builtin_clz(r) : __builtin_ctz(r); return; }
  u64 lo = r, hi = 0;
  if (imm & 64) { lo = 0; for (i32 j = 0; j < n; j++) if (r >> j & 1) { i32 w = kind & 1 ? 16 : 8, at = j * w; u64 m = (1ull << w) - 1; if (at < 64) lo |= m << at; else hi |= m << (at - 64); } }
  AT(u64, cpu + XMM) = lo; AT(u64, cpu + XMM + 8) = hi;
}
static u32 to_half(u32 f, u32 mode) {   // mode: 0 nearest, 1 down, 2 up, 3 toward zero
  u32 sign = f >> 16 & 0x8000, m = f & 0x7FFFFF; i32 e = (i32)(f >> 23 & 255);
  if (e == 255) return sign | 0x7C00 | (m ? 0x200 | m >> 13 : 0);
  if (e) m |= 1 << 23; else e = 1;
  e += 15 - 127; i32 away = mode == 1 ? sign != 0 : mode == 2 ? !sign : 0;
  if (e >= 31) return sign | (mode == 0 || away ? 0x7C00 : 0x7BFF);
  i32 shift = e <= 0 ? 14 - e : 13; if (shift > 25) shift = 25;
  u32 q = m >> shift, rest = m & ((1u << shift) - 1), half = 1u << (shift - 1);
  if (mode == 0 ? rest > half || rest == half && q & 1 : away && rest) q++;
  return sign | (e <= 0 ? q : ((u32)(e - 1) << 10) + q);
}
static void set_noneflag(u32 cpu, i32 equal) {
  u32 f = flags(AT(i32, cpu + CC_OP) | QUIET, AT(u64, cpu + CC_A), AT(u64, cpu + CC_B)) & ~ZF | (equal ? ZF : 0);
  AT(i32, cpu + CC_OP) = BITS; AT(u64, cpu + CC_A) = f;
}
// The BCD adjustments of 32-bit code (SDM volume 2, DAA to AAD).
static void decimal(u32 cpu, u32 op, u32 imm) {
  u32 f = flags(AT(i32, cpu + CC_OP), AT(u64, cpu + CC_A), AT(u64, cpu + CC_B)), ax = R(RAX) & 0xFFFF, al = ax & 255, ah = ax >> 8, old = al, cf = f & CF, af = f & AF;
  switch (op) {
    case 0x27: case 0x2F: { u32 add = op == 0x27, c = 0; if ((al & 15) > 9 || af) { c = add ? al > 0xF9 : al < 6; al = add ? al + 6 : al - 6; af = AF; } if (old > 0x99 || cf) { al = add ? al + 0x60 : al - 0x60; cf = 1; } else cf = c && !add; al &= 255; if (add) cf = old > 0x99 || (f & CF); break; }
    case 0x37: case 0x3F: if ((al & 15) > 9 || af) { ax = op == 0x37 ? ax + 0x106 : ax - 0x106; al = ax & 15; ah = ax >> 8 & 255; af = AF; cf = 1; } else { al &= 15; af = cf = 0; } break;
    case 0xD4: ah = al / imm; al = al % imm; cf = af = 0; break;
    case 0xD5: al = (al + ah * imm) & 255; ah = 0; cf = af = 0; break;
  }
  R(RAX) = R(RAX) & ~0xFFFFull | ah << 8 | al;
  AT(i32, cpu + CC_OP) = BITS; AT(u64, cpu + CC_A) = zsp(al, 1) | cf | af;
}
// x * y + z with one rounding. The product and the sums are kept as two doubles without an error (Dekker, Knuth); the last small part is
// rounded to an odd mantissa so that the final addition rounds only once (Boldo and Melquiond).
static double odd_sum(double a, double b) {
  double s = a + b, t = s - a, e = (a - (s - t)) + (b - t);
  if (e != 0 && !(as_bits(s) & 1)) s = as_double(as_bits(s) + ((e > 0) == (s > 0) ? 1 : -1));
  return s;
}
static double power(i32 n) { return n < -1022 ? 0 : n > 1023 ? __builtin_inf() : as_double((u64)(n + 1023) << 52); }
static i32 exponent(double *v) {   // *v becomes a value in [1, 2)
  i32 e = 0; if ((as_bits(*v) >> 52 & 0x7FF) == 0) { *v *= 0x1p64; e = -64; }
  e += (i32)(as_bits(*v) >> 52 & 0x7FF) - 1023; *v = as_double(as_bits(*v) & ~(0x7FFull << 52) | 1023ull << 52); return e;
}
static double fused(double x, double y, double z) {
  if (x - x == 0 && y - y == 0 && z - z != 0) return z;   // the product is finite, however large
  if (x - x != 0 || y - y != 0 || z - z != 0 || x == 0 || y == 0) return x * y + z;
  i32 e = exponent(&x) + exponent(&y), zero = z == 0, ez = zero ? 0 : exponent(&z) - e;
  if (!zero) { if (ez > 300) { e += ez - 300; ez = 300; x *= 0x1p-300; } z *= power(ez < -300 ? -300 : ez); }   // now everything is far from the ends of the range
  double p = x * y, a = 134217729.0 * x, b = 134217729.0 * y; a -= a - x; b -= b - y;
  double c = x - a, d = y - b, q = ((a * b - p) + a * d + c * b) + c * d;
  double u = z + q, t = u - z, v = (z - (u - t)) + (q - t);
  double r = p + u, k = r - p, l = (p - (r - k)) + (u - k), f = r + odd_sum(l, v);
  if (f == 0) return f;
  double m = f; i32 top = exponent(&m) + e;
  if (top < -1022) {   // a subnormal result has fewer places: rounded once against an anchor whose last place is the result's
    double none = f < 0 ? -0.0 : 0.0; if (top < -1076) return none;
    double n = f < 0 ? -power(-1022 - e) : power(-1022 - e), s = n + r, w = s - n, rest = (n - (s - w)) + (r - w); s = (s + odd_sum(rest, odd_sum(l, v))) - n;
    return s == 0 ? none : s * power(e / 2) * power(e - e / 2);
  }
  return top > 1023 ? f * 0x1p1023 * 0x1p1023 : m * power(top);
}
EXPORT(h9) i32 misc(u32 cpu, u32 at, i32 op) {
  switch (op & 0xFFFF) {
    case 0x1A2: cpuid(cpu); break;
    case 0x131: { u64 t = (u64)(now() * 1e6); R(RAX) = (u32)t; R(RDX) = t >> 32; break; }
    case 0x203: { u64 t = (u64)(now() * 1e6); R(RAX) = (u32)t; R(RDX) = t >> 32; R(RCX) = 0; break; }
    case 0x1AE: if (at & 15) return protection(cpu); if (op >> 16 & 7) fxrstor(cpu, at); else fxsave(cpu, at); break;
    case 0x201: { u32 which = R(RCX); if (which > 1) return protection(cpu); R(RAX) = which ? 3 | (avx_in_use(cpu) ? 4 : 0) : 7; R(RDX) = 0; break; }
    case 0x202: at -= 512; if (R(RAX) & 7 && !(at & 63) && !allowed(at, 512, op >> 16 != 5)) return 1; return op >> 16 == 5 ? xrstor(cpu, at) : xsave(cpu, at, op >> 16);
    case 0x360: case 0x361: case 0x362: case 0x363: string_compare(cpu, op & 3, op >> 16 & 255, op >> 24 & 1); break;
    case 0x2F0: {   // CRC32
      u32 crc = AT(u32, cpu + SCRATCH) ^ 0; u64 v = AT(u64, cpu + SCRATCH + 8);
      for (i32 n = op >> 16; n; n--, v >>= 8) { crc ^= v & 255; for (i32 k = 0; k < 8; k++) crc = crc >> 1 ^ (crc & 1 ? 0x82F63B78 : 0); }
      AT(u64, cpu + SCRATCH) = crc; break;
    }
    case 0x31D: { u32 imm = op >> 16, mode = imm & 4 ? AT(u32, cpu + MXCSR) >> 13 & 3 : imm & 3; u64 r = 0; for (i32 n = 0; n < 4; n++) r |= (u64)to_half(AT(u32, cpu + SCRATCH + 4 * n), mode) << 16 * n; AT(u64, cpu + SCRATCH) = r; break; }
    case 0x1C7: {
      if (op >> 16 == 8) {
        u64 want = R(RDX) << 32 | (u32)R(RAX), new = R(RCX) << 32 | (u32)R(RBX), old = at & 7 ? AT(u64, at) : __sync_val_compare_and_swap(&AT(u64, at), want, new);
        if (at & 7 && old == want) AT(u64, at) = new;
        if (old != want) { R(RAX) = (u32)old; R(RDX) = old >> 32; }
        set_noneflag(cpu, old == want); break;
      }
      // 16 bytes cannot be one atomic step in WebAssembly: a lock that all such instructions take keeps them whole among themselves
      if (at & 15) return protection(cpu);
      i32 *lock = &AT(i32, page_table() - 64); while (__sync_lock_test_and_set(lock, 1)) {}
      u64 lo = AT(u64, at), hi = AT(u64, at + 8); i32 equal = lo == R(RAX) && hi == R(RDX);
      if (equal) { AT(u64, at) = R(RBX); AT(u64, at + 8) = R(RCX); } else { R(RAX) = lo; R(RDX) = hi; }
      __sync_lock_release(lock); set_noneflag(cpu, equal); break;
    }
    case 0x2F5: {   // PEXT, PDEP
      u64 v = AT(u64, cpu + SCRATCH), m = AT(u64, cpu + SCRATCH + 8), r = 0; i32 n = 0;
      for (; m; m &= m - 1, n++) { u64 low = m & -m; if (op >> 16 == 2) { if (v & low) r |= 1ull << n; } else if (v >> n & 1) r |= low; }
      AT(u64, cpu + SCRATCH) = r; break;
    }
    case 0x298: {
      double x = AT(double, cpu + SCRATCH), y = AT(double, cpu + SCRATCH + 8), z = AT(double, cpu + SCRATCH + 16);
      i32 single = !(op >> 16 & 1); double r;
      if (x != x || y != y || z != z) { r = x != x ? x : y != y ? y : z; if (single) AT(float, cpu + SCRATCH) = (float)r; else AT(u64, cpu + SCRATCH) = as_bits(r) | 1ull << 51; break; }   // a NaN goes through as it is
      if (op >> 17 & 1) x = -x;
      if (op >> 18 & 1) z = -z;
      if (!single) AT(double, cpu + SCRATCH) = fused(x, y, z);
      else {   // the product of two floats is exact in double precision
        double p = x * y, d = p - p != 0 || z - z != 0 ? p + z : odd_sum(p, z); float f = (float)d; i32 mode = AT(i32, cpu + MXCSR) >> 13 & 3;
        if (mode && d - d == 0 && (double)f != d) {      // rounding down, up or towards zero: one step back when the nearest value lies on the other side
          i32 back = mode == 1 ? f > d : mode == 2 ? f < d : __builtin_fabs(f) > __builtin_fabs(d), n; __builtin_memcpy(&n, &f, 4);
          if (back) { if (f == 0) n = mode == 1 ? 1 << 31 | 1 : 1; else n += mode != 3 && (f < 0) == (mode == 1) ? 1 : -1; __builtin_memcpy(&f, &n, 4); }
        }
        if (mode == 1 && d == 0 && (as_bits(p) | as_bits(z)) >> 63) f = -0.0f;
        AT(float, cpu + SCRATCH) = f;
      }
      break;
    }
    case 0x27: case 0x2F: case 0x37: case 0x3F: case 0xD5: decimal(cpu, op & 255, op >> 16 & 255); break;
    case 0xD4: if (!(op >> 16 & 255)) return divide_error(cpu); decimal(cpu, 0xD4, op >> 16 & 255); break;
    default: AT(i32, cpu + STATUS) = UNKNOWN; return 1;
  }
  return 0;
}

// A locked instruction whose address is not a multiple of its size (WebAssembly's atomic instructions refuse that). Inside one aligned
// 8-byte word it is still one atomic step; across two of them it is atomic towards every other access that is split in this way, and each
// half is towards all.
EXPORT(h10) u64 split(u32 at, i32 how, u64 value, u64 expected) {
  u32 size = how >> 8, shift = (at & 7) * 8; u64 mask = size == 8 ? ~0ull : (1ull << size * 8) - 1, old, next;
  i32 two = (at & 7) + size > 8, *lock = &AT(i32, page_table() - 64); u64 *low = &AT(u64, at & ~7u);
  if (two) while (__sync_lock_test_and_set(lock, 1)) {}
  for (;;) {
    u64 a = __atomic_load_n(low, __ATOMIC_SEQ_CST), b = two ? __atomic_load_n(low + 1, __ATOMIC_SEQ_CST) : 0;
    old = (a >> shift | (two ? b << (64 - shift) : 0)) & mask;
    switch (how & 255) { case 0: next = old + value; break; case 1: next = old - value; break; case 2: next = old & value; break; case 3: next = old | value; break;
      case 4: next = old ^ value; break; case 5: next = value; break; default: next = old == (expected & mask) ? value : old; }
    next &= mask;
    if (!__sync_bool_compare_and_swap(low, a, (a & ~(mask << shift)) | next << shift)) continue;
    if (two) { u64 rest = mask >> (64 - shift); while (!__sync_bool_compare_and_swap(low + 1, b, (b & ~rest) | next >> (64 - shift))) b = __atomic_load_n(low + 1, __ATOMIC_SEQ_CST); }
    break;
  }
  if (two) __sync_lock_release(lock);
  return old;
}

#include "interpret.c"
