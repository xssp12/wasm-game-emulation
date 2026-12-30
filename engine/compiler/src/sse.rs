//! SSE, SSE2, SSE3, SSSE3, SSE4.1 and MMX. An XMM register is one v128 local.

use crate::decode::Insn;
use crate::lower::{w, Ea, Flow, Low, Place, Val, SCRATCH};
use crate::op::{cc, ctx, helper, status, Op, Tmp, Ty, ALL, CF, XMM, ZF};

/// SIMD opcode numbers used by name.
mod s {
    pub const LOAD: u16 = 0; pub const STORE: u16 = 11; pub const SWIZZLE: u16 = 14; pub const SPLAT8: u16 = 15; pub const SPLAT16: u16 = 16; pub const SPLAT32: u16 = 17; pub const SPLAT64: u16 = 18;
    pub const EX8U: u16 = 22; pub const RE8: u16 = 23; pub const EX16U: u16 = 25; pub const RE16: u16 = 26; pub const EX32: u16 = 27; pub const RE32: u16 = 28;
    pub const EX64: u16 = 29; pub const RE64: u16 = 30; pub const EXF32: u16 = 31; pub const REF32: u16 = 32; pub const EXF64: u16 = 33; pub const REF64: u16 = 34;
    pub const NOT: u16 = 77; pub const AND: u16 = 78; pub const ANDNOT: u16 = 79; pub const OR: u16 = 80; pub const XOR: u16 = 81; pub const BITSEL: u16 = 82; pub const ANY: u16 = 83;
    pub const ST16: u16 = 89; pub const ST32: u16 = 90; pub const ST64: u16 = 91; pub const LD32Z: u16 = 92; pub const LD64Z: u16 = 93;
    pub const DEMOTE: u16 = 94; pub const PROMOTE: u16 = 95;
}
const F32: usize = 0; const F64: usize = 1;

impl Low {
    pub fn s(&mut self, op: u16) { self.o(Op::S(op)) }
    pub fn sl(&mut self, op: u16, lane: u8) { self.o(Op::Sl(op, lane)) }
    pub fn x(&mut self, n: u8) { self.o(Op::Rget(XMM + self.half + n)) }
    pub fn setx(&mut self, n: u8) { self.o(Op::Rset(XMM + self.half + n)) }
    /// The first source: the destination itself, or the extra register of a VEX instruction. Stores and comparisons have none.
    fn x1(&mut self, i: &Insn) {
        let plain = !i.vex || matches!(i.op, 0x111 | 0x113 | 0x117 | 0x129 | 0x12B | 0x12E | 0x12F | 0x17F | 0x17E | 0x1D6 | 0x1E7 | 0x1F7 | 0x217 | 0x314..=0x317);
        self.x(if plain { i.reg } else { i.v })
    }
    pub fn vk(&mut self, v: [u8; 16]) { self.o(Op::V(v)) }
    pub fn vk32(&mut self, v: [u32; 4]) { let mut b = [0; 16]; for n in 0..4 { b[n * 4..n * 4 + 4].copy_from_slice(&v[n].to_le_bytes()) } self.vk(b) }
    pub fn vk64(&mut self, v: [u64; 2]) { let mut b = [0; 16]; for n in 0..2 { b[n * 8..n * 8 + 8].copy_from_slice(&v[n].to_le_bytes()) } self.vk(b) }
    /// Two inputs on the stack; the result takes 32-bit lanes 0 to 3 of the first and 4 to 7 of the second.
    pub fn lanes32(&mut self, l: [u8; 4]) { let mut b = [0; 16]; for n in 0..16 { b[n] = l[n / 4] * 4 + n as u8 % 4 } self.o(Op::Shuffle(b)) }
    pub fn lanes64(&mut self, l: [u8; 2]) { let mut b = [0; 16]; for n in 0..16 { b[n] = l[n / 8] * 8 + n as u8 % 8 } self.o(Op::Shuffle(b)) }
    pub fn lanes16(&mut self, l: [u8; 8]) { let mut b = [0; 16]; for n in 0..16 { b[n] = l[n / 2] * 2 + n as u8 % 2 } self.o(Op::Shuffle(b)) }
    pub fn v128(&mut self) -> Tmp { self.keep(Ty::V128) }
    pub fn vload(&mut self, e: Ea) { self.at(e); self.o(Op::Ms(s::LOAD, 0, e.off)) }
    pub fn vstore(&mut self, e: Ea) { self.o(Op::Ms(s::STORE, 0, e.off)) }
    fn mm_at(n: u8) -> u32 { ctx::FPU + 16 * (n & 7) as u32 }
    /// The second operand as a v128 (an MMX register or 64 bits of memory fill the lower half).
    fn vrm(&mut self, i: &Insn, mmx: bool) -> Tmp {
        match i.mem {
            Some(_) => { let e = self.ea(i); self.check(e, if mmx { 8 } else { self.whole }, false); if mmx { self.at(e); self.o(Op::Ms(s::LD64Z, 0, e.off)) } else { self.aligned(i, e); self.vload(e) } }
            None if mmx => { self.o(Op::Cpu); self.o(Op::Ms(s::LD64Z, 3, Self::mm_at(i.rm))) }
            None => self.x(i.rm),
        }
        self.v128()
    }
    /// A 16-byte operand of an SSE instruction has to be aligned (#GP); the MOVU group does not come here.
    fn aligned(&mut self, i: &Insn, e: Ea) { if i.vex && !matches!(i.op, 0x128 | 0x129 | 0x12B | 0x1E7 | 0x22A) && !(matches!(i.op, 0x16F | 0x17F) && i.osize16) { return } self.at_full(e); self.i32(self.whole as i32 - 1); self.b(w::AND); self.stop_if(status::TRAP) }
    fn vreg(&mut self, i: &Insn, mmx: bool) { if mmx { self.o(Op::Cpu); self.o(Op::Ms(s::LD64Z, 3, Self::mm_at(i.reg))) } else { self.x1(i) } }
    fn vset(&mut self, n: u8, mmx: bool) {
        if mmx { let v = self.v128(); self.o(Op::Cpu); self.get(v); self.o(Op::Msl(s::ST64, 3, Self::mm_at(n), 0)); self.mmx_state() } else { self.setx(n) }
    }
    /// An MMX instruction marks all x87 registers as in use and sets TOP to 0.
    fn mmx_state(&mut self) { self.o(Op::Cpu); self.i32(255); self.o(Op::M(w::STORE16, 1, ctx::FPU_TAGS)); self.o(Op::Cpu); self.i32(0); self.o(Op::M(w::STORE, 2, ctx::FPU_TOP)) }
    /// A scalar operand: f32 or f64 on the stack.
    fn scalar(&mut self, i: &Insn, f: usize) {
        match i.mem {
            Some(_) => { let e = self.ea(i); self.check(e, [4, 8][f], false); self.at(e); self.o(Op::M([0x2A, 0x2B][f], 0, e.off)) }
            None => { self.x(i.rm); self.sl([s::EXF32, s::EXF64][f], 0) }
        }
    }
    /// The scalar on the stack replaces the lowest lane of register `n`.
    fn set_scalar(&mut self, i: &Insn, f: usize) { let v = self.keep([Ty::F32, Ty::F64][f]); let n = i.reg; self.x1(i); self.get(v); self.sl([s::REF32, s::REF64][f], 0); self.setx(n) }
    /// The v128 on the stack gives the lowest lane of register `n`; the others stay.
    fn set_low(&mut self, i: &Insn, n: u8, f: usize) { self.x(if i.vex { i.v } else { n }); if f == F32 { self.lanes32([0, 5, 6, 7]) } else { self.lanes64([0, 3]) } self.setx(n) }
    fn signed_fits(&mut self, f: usize, wide: bool, v: Tmp) {
        // lower bound <= v < upper bound; not-a-number fails both
        let (lo, hi) = if wide { (-9223372036854775808.0f64, 9223372036854775808.0f64) } else { (-2147483648.0, 2147483648.0) };
        self.get(v); self.fk(if f == F64 && !wide { -2147483649.0 } else { lo }, f); self.b(if f == F64 && !wide { 0x64 } else { [0x60, 0x66][f] });
        self.get(v); self.fk(hi, f); self.b([0x5D, 0x63][f]); self.b(w::AND);
    }
    fn fk(&mut self, v: f64, f: usize) { if f == F64 { self.o(Op::F64(v.to_bits())) } else { self.i32((v as f32).to_bits() as i32); self.b(0xBE) } }
    /// Float to integer; what does not fit becomes the "indefinite" value (only the sign bit set).
    pub fn to_int(&mut self, f: usize, wide: bool) {
        let v = self.keep([Ty::F32, Ty::F64][f]);
        self.get(v); self.o(Op::C([[0, 2], [4, 6]][wide as usize][f]));
        if wide { self.i64(i64::MIN) } else { self.i32(i32::MIN) }
        self.signed_fits(f, wide, v); self.b(w::SELECT);
    }
    /// Rounds the float on the stack by a rounding mode (0 nearest, 1 down, 2 up, 3 towards zero) that is an i32 in a local.
    pub fn round_by(&mut self, f: usize, mode: Tmp) {
        let ty = [Ty::F32, Ty::F64][f]; let base = [0x8D, 0x9B][f]; let v = self.keep(ty);
        self.get(mode); self.b(w::EQZ); self.o(Op::If(Some(ty))); self.get(v); self.b(base + 3); self.o(Op::Else);
        self.get(v); self.b(base + 1); self.get(v); self.b(base); self.get(mode); self.i32(1); self.b(w::EQ); self.b(w::SELECT);
        self.get(v); self.b(base + 2); self.get(mode); self.i32(3); self.b(w::NE); self.b(w::SELECT); self.o(Op::End);
    }
    fn mxcsr_mode(&mut self) -> Tmp { self.cpu_load(w::LOAD, ctx::MXCSR); self.i32(13); self.b(w::SHR_U); self.i32(3); self.b(w::AND); self.keep(Ty::I32) }
    /// f32x4 or f64x2 to four or two i32, the rest zero; `nearest`: rounded first.
    pub fn packed_to_int(&mut self, f: usize, v: Tmp, round: bool) {
        self.get(v);
        if round { let m = self.mxcsr_mode(); self.get(v); self.vround(f, 0); self.get(v); self.vround(f, 1); self.get(v); self.vround(f, 2); self.get(v); self.vround(f, 3);
            let (t, u, d, n) = (self.v128(), self.v128(), self.v128(), self.v128()); self.b(w::DROP);
            self.get(m); self.b(w::EQZ); self.o(Op::If(Some(Ty::V128))); self.get(n); self.o(Op::Else);
            self.get(d); self.get(u); self.get(m); self.i32(1); self.b(w::EQ); self.b(w::SELECT); self.get(t); self.get(m); self.i32(3); self.b(w::NE); self.b(w::SELECT); self.o(Op::End); }
        let x = self.v128();
        self.get(x);
        if f == F32 { self.s(248); self.vk32([1 << 31; 4]); self.get(x); self.vk32([0x4F000000; 4]); self.s(67); self.s(s::BITSEL) }
        else { self.s(252); self.vk32([1 << 31, 1 << 31, 0, 0]); self.get(x); self.vk64([0x41E0000000000000; 2]); self.s(73); self.vk32([0; 4]); self.lanes32([0, 2, 4, 5]); self.s(s::BITSEL) }
    }
    fn vround(&mut self, f: usize, mode: u8) { self.s([[106, 104, 103, 105], [148, 117, 116, 122]][f][mode as usize & 3]) }
    /// CMPPS and friends: a, b in locals, predicate 0..8.
    pub fn vcompare(&mut self, f: usize, a: Tmp, b: Tmp, p: u8) {
        let base = [65, 71][f];
        if p & 8 != 0 {   // the predicates only AVX has: the other answer for NaN, greater, false, true
            match p & 3 {
                0 => { self.vcompare(f, a, b, 0); self.vcompare(f, a, b, 3); self.s(s::OR) }
                1 => { self.get(b); self.get(a); self.s(base + 4); self.s(s::NOT) }
                2 => { self.get(b); self.get(a); self.s(base + 2); self.s(s::NOT) }
                _ => self.vk([0; 16]),
            }
            if p & 4 != 0 { self.s(s::NOT) }
            return;
        }
        match p & 3 {
            0 => { self.get(a); self.get(b); self.s(base) }
            1 => { self.get(a); self.get(b); self.s(base + 2) }
            2 => { self.get(a); self.get(b); self.s(base + 4) }
            _ => { self.get(a); self.get(a); self.s(base + 1); self.get(b); self.get(b); self.s(base + 1); self.s(s::OR) }
        }
        if p & 4 != 0 { self.s(s::NOT) }
    }
    /// A packed shift by an amount that may be as large as the lane or larger. kind: 2 right, 4 right with sign, 6 left.
    fn vshift(&mut self, v: Tmp, lane: u8, kind: u8, count: Val) {
        let op = match lane { 16 => 139, 32 => 171, _ => 203 } + match kind { 6 => 0, 4 => 1, _ => 2 };
        match count {
            Val::I(n) => {
                let n = n as u8;
                if n >= lane && kind != 4 { self.vk([0; 16]) } else { self.get(v); self.i32(n.min(lane - 1) as i32); self.s(op) }
            }
            Val::T(c) => {   // the count is a whole i64
                if kind == 4 { self.get(v); self.get(c); self.i64(lane as i64 - 1); self.get(c); self.i64(lane as i64); self.a(w::LT_U, 8); self.b(w::SELECT); self.b(w::WRAP); self.s(op) }
                else { self.get(v); self.get(c); self.b(w::WRAP); self.s(op); self.vk([0; 16]); self.get(c); self.i64(lane as i64); self.a(w::LT_U, 8); self.b(w::SELECT) }
            }
        }
    }
    /// The high halves of 16-bit products.
    fn mul_high(&mut self, a: Tmp, b: Tmp, signed: bool) {
        let op = if signed { 188 } else { 190 };
        self.get(a); self.get(b); self.s(op); self.get(a); self.get(b); self.s(op + 1); self.lanes16([1, 3, 5, 7, 9, 11, 13, 15]);
    }
    /// The simple two-operand integer instructions of the 0F map: the SIMD instruction for `first op second`.
    fn simple(op: u8) -> Option<u16> {
        Some(match op {
            0x64 => 39, 0x65 => 49, 0x66 => 59, 0x74 => 35, 0x75 => 45, 0x76 => 55, 0xD4 => 206, 0xD5 => 149, 0xD8 => 115, 0xD9 => 147, 0xDA => 119, 0xDB => s::AND, 0xDC => 112, 0xDD => 144,
            0xDE => 121, 0xE0 => 123, 0xE3 => 155, 0xE8 => 114, 0xE9 => 146, 0xEA => 150, 0xEB => s::OR, 0xEC => 111, 0xED => 143, 0xEE => 152, 0xEF => s::XOR, 0xF5 => 186, 0xF8 => 113, 0xF9 => 145,
            0xFA => 177, 0xFB => 209, 0xFC => 110, 0xFD => 142, 0xFE => 174, _ => return None,
        })
    }
    pub fn unknown(&mut self) -> Flow { self.i32(1); self.stop_if(status::UNKNOWN); Flow::Stop }

    pub fn sse(&mut self, i: &Insn) -> Flow {
        let p = if i.rep { 2 } else if i.repne { 3 } else if i.osize16 { 1 } else { 0 };   // none, 66, F3, F2
        let op = i.op as u8;
        match i.op >> 8 { 1 => self.sse1(i, op, p), 2 => self.sse38(i, op, p), 3 => self.sse3a(i, op, p), _ => self.unknown() }
    }

    fn sse1(&mut self, i: &Insn, op: u8, p: u8) -> Flow {
        let packed = if p == 1 { F64 } else { F32 };       // for the forms without F2 or F3
        let scalar = if p == 3 { F64 } else { F32 };
        let mmx = p == 0;
        match op {
            // ---- moves ----
            0x10 | 0x11 if p >= 2 => {
                if op == 0x10 {
                    match i.mem { Some(_) => { let e = self.ea(i); self.check(e, [4, 8][scalar], false); self.at(e); self.o(Op::Ms([s::LD32Z, s::LD64Z][scalar], 0, e.off)); self.setx(i.reg) } None => { self.x(i.rm); self.set_low(i, i.reg, scalar) } }
                } else {
                    match i.mem { Some(_) => { let e = self.ea(i); self.check(e, [4, 8][scalar], true); self.at(e); self.x1(i); self.o(Op::Msl([s::ST32, s::ST64][scalar], 0, e.off, 0)) } None => { self.x1(i); self.set_low(i, i.rm, scalar) } }
                }
            }
            0x10 | 0x28 | 0x6F | 0xF0 if !(op == 0x6F && (p == 0 || p == 3)) && !(op == 0x28 && p >= 2) && (op != 0xF0 || p == 3) => {
                match i.mem { Some(_) => { let e = self.ea(i); self.check(e, self.whole, false); if op == 0x28 || op == 0x6F && p == 1 { self.aligned(i, e) } self.vload(e) } None => self.x(i.rm) }
                self.setx(i.reg);
            }
            0x11 | 0x29 | 0x7F | 0x2B | 0xE7 if !(matches!(op, 0x7F | 0xE7) && p == 0) => {
                match i.mem { Some(_) => { let e = self.ea(i); self.check(e, self.whole, true); if op != 0x11 && !(op == 0x7F && p == 2) { self.aligned(i, e) } self.at(e); self.x1(i); self.vstore(e) } None => { self.x1(i); self.setx(i.rm) } }
            }
            0x6F => { let v = self.vrm(i, true); self.get(v); self.vset(i.reg, true) }
            0x7F | 0xE7 => match i.mem { Some(_) => { let e = self.ea(i); self.check(e, 8, true); self.at(e); self.vreg(i, true); self.o(Op::Msl(s::ST64, 0, e.off, 0)) } None => { self.vreg(i, true); self.vset(i.rm, true) } },
            0x12 | 0x16 if p < 2 => {
                let high = op == 0x16;
                match i.mem {
                    Some(_) => { let e = self.ea(i); self.check(e, 8, false); self.at(e); self.x1(i); self.o(Op::Msl(87, 0, e.off, high as u8)); self.setx(i.reg) }
                    None => { self.x1(i); self.x(i.rm); self.lanes64(if high { [0, 2] } else { [3, 1] }); self.setx(i.reg) }   // MOVLHPS, MOVHLPS
                }
            }
            0x13 | 0x17 if i.mem.is_some() => { let e = self.ea(i); self.check(e, 8, true); self.at(e); self.x1(i); self.o(Op::Msl(s::ST64, 0, e.off, (op == 0x17) as u8)) }
            0x12 if p == 3 => { match i.mem { Some(_) => { let e = self.ea(i); self.check(e, 8, false); self.at(e); self.o(Op::Ms(10, 0, e.off)) } None => { self.x(i.rm); self.x(i.rm); self.lanes64([0, 0]) } } self.setx(i.reg) }   // MOVDDUP
            0x12 | 0x16 if p == 2 => { let v = self.vrm(i, false); self.get(v); self.get(v); self.lanes32(if op == 0x12 { [0, 0, 2, 2] } else { [1, 1, 3, 3] }); self.setx(i.reg) }
            0x6E => { let n = if i.rex & 8 != 0 { 8 } else { 4 }; let v = self.rm_value(i, n); self.vk([0; 16]); self.get(v); self.sl(if n == 8 { s::RE64 } else { s::RE32 }, 0); self.vset(i.reg, mmx) }
            0x7E if p == 2 => { match i.mem { Some(_) => { let e = self.ea(i); self.check(e, 8, false); self.at(e); self.o(Op::Ms(s::LD64Z, 0, e.off)) } None => { self.x(i.rm); self.vk([0; 16]); self.lanes64([0, 2]) } } self.setx(i.reg) }
            0x7E => { let n = if i.rex & 8 != 0 { 8 } else { 4 }; let d = self.place(i, n, true); self.vreg(i, mmx); self.sl(if n == 8 { s::EX64 } else { s::EX32 }, 0); let v = self.keep(Self::ty(n)); self.write_place(i, d, n, v) }
            0xD6 if p == 1 => match i.mem { Some(_) => { let e = self.ea(i); self.check(e, 8, true); self.at(e); self.x1(i); self.o(Op::Msl(s::ST64, 0, e.off, 0)) } None => { self.x1(i); self.vk([0; 16]); self.lanes64([0, 2]); self.setx(i.rm) } },
            0xD6 if p == 2 => { self.o(Op::Cpu); self.o(Op::Ms(s::LD64Z, 3, Self::mm_at(i.rm))); self.setx(i.reg); self.mmx_state() }
            0xD6 => { self.x(i.rm); self.vset(i.reg, true) }
            0x50 => { self.x(i.rm); self.s([164, 196][packed]); self.write(i.reg, 4, i.rex) }
            0xD7 => { self.o(if mmx { Op::Cpu } else { Op::Rget(XMM + i.rm) }); if mmx { self.o(Op::Ms(s::LD64Z, 3, Self::mm_at(i.rm))) } self.s(100); self.write(i.reg, 4, i.rex) }
            0xF7 => {   // MASKMOV: the bytes whose mask has its top bit, to [rDI]
                let e = self.ea_reg(i, 7, 0); let n = if mmx { 8 } else { 16 }; self.check(e, n, true);
                self.at(e); self.vreg(i, mmx); if mmx { self.at(e); self.o(Op::Ms(s::LD64Z, 0, e.off)) } else { self.vload(e) }
                if mmx { self.o(Op::Cpu); self.o(Op::Ms(s::LD64Z, 3, Self::mm_at(i.rm))) } else { self.x(i.rm) } self.i32(7); self.s(108); self.s(s::BITSEL);
                self.o(if mmx { Op::Msl(s::ST64, 0, e.off, 0) } else { Op::Ms(s::STORE, 0, e.off) });
            }

            // ---- float arithmetic ----
            0x51 | 0x58 | 0x59 | 0x5C | 0x5E => {
                if p >= 2 {
                    let f = scalar;
                    self.scalar(i, f); let b = self.keep([Ty::F32, Ty::F64][f]);
                    if op != 0x51 { self.x1(i); self.sl([s::EXF32, s::EXF64][f], 0) }
                    self.get(b); self.b([0, 0x0E][f] + match op { 0x51 => 0x91, 0x58 => 0x92, 0x5C => 0x93, 0x59 => 0x94, _ => 0x95 });
                    self.set_scalar(i, f);
                } else {
                    let b = self.vrm(i, false);
                    if op != 0x51 { self.x1(i) }
                    self.get(b); self.s([0, 12][packed] + match op { 0x51 => 227, 0x58 => 228, 0x5C => 229, 0x59 => 230, _ => 231 }); self.setx(i.reg);
                }
            }
            0x5D | 0x5F => {   // the second operand wins when one is not a number or both are zero: that is pmin/pmax with the operands swapped
                let f = if p >= 2 { scalar } else { packed };
                let b = if p >= 2 { self.scalar(i, f); self.s([19, 20][f]); self.v128() } else { self.vrm(i, false) };
                self.get(b); self.x1(i); self.s([234, 246][f] + (op == 0x5F) as u16);
                if p >= 2 { self.set_low(i, i.reg, f) } else { self.setx(i.reg) }
            }
            0x52 | 0x53 if p != 1 && p != 3 => {   // the approximations, done exactly
                let b = if p == 2 { self.scalar(i, F32); self.s(19); self.v128() } else { self.vrm(i, false) };
                // like the processor's tables: a subnormal operand counts as zero, a result at the lower end of the range becomes zero
                let tiny = |c: &mut Self, v: Tmp| { c.get(v); c.vk32([i32::MIN as u32; 4]); c.s(s::AND); c.get(v); c.get(v); c.s(224); c.vk32([if op == 0x53 { 0x00800000 } else { 0x007FFFFF }; 4]); c.s(69); c.s(82); };
                self.get(b); self.vk32([i32::MIN as u32; 4]); self.s(s::AND); self.get(b); self.get(b); self.s(224); self.vk32([0x007FFFFF; 4]); self.s(69); self.s(82); let b = self.v128();
                self.vk32([0x3F800000; 4]); self.get(b); if op == 0x52 { self.s(227) } self.s(231); let r = self.v128(); tiny(self, r);
                if p == 2 { self.set_low(i, i.reg, F32) } else { self.setx(i.reg) }
            }
            0x54..=0x57 if p < 2 => { let b = self.vrm(i, false); if op == 0x55 { self.get(b); self.x1(i); self.s(s::ANDNOT) } else { self.x1(i); self.get(b); self.s([s::AND, 0, s::OR, s::XOR][op as usize - 0x54]) } self.setx(i.reg) }
            0x2E | 0x2F if p < 2 => {
                self.scalar(i, packed); if packed == F32 { self.b(0xBB) } let b = self.keep(Ty::F64);
                self.o(Op::FlagsBegin);
                self.x1(i); self.sl([s::EXF32, s::EXF64][packed], 0); if packed == F32 { self.b(0xBB) } self.b(0xBD); self.get(b); self.b(0xBD); self.o(Op::Flags(cc::FCMP | 3)); self.o(Op::FlagsEnd);
            }
            0xC2 => {
                let f = if p >= 2 { scalar } else { packed };
                let b = if p >= 2 { self.scalar(i, f); self.s([19, 20][f]); self.v128() } else { self.vrm(i, false) };
                self.x1(i); let a = self.v128(); self.vcompare(f, a, b, i.imm as u8);
                if p >= 2 { self.set_low(i, i.reg, f) } else { self.setx(i.reg) }
            }
            0xC6 if p < 2 => { let b = self.vrm(i, false); let n = i.imm as u8; self.x1(i); self.get(b); if packed == F32 { self.lanes32([n & 3, n >> 2 & 3, 4 + (n >> 4 & 3), 4 + (n >> 6)]) } else { self.lanes64([n & 1, 2 + (n >> 1 & 1)]) } self.setx(i.reg) }
            0x14 | 0x15 if p < 2 => { let b = self.vrm(i, false); let h = (op & 1) * 2; self.x1(i); self.get(b); if packed == F32 { self.lanes32([h, 4 + h, 1 + h, 5 + h]) } else { self.lanes64([op & 1, 2 + (op & 1)]) } self.setx(i.reg) }
            0x7C | 0x7D | 0xD0 if p == 1 || p == 3 => {   // HADD HSUB ADDSUB
                let f = if p == 1 { F64 } else { F32 };
                let b = self.vrm(i, false); self.x1(i); let a = self.v128();
                if op == 0xD0 {
self.get(a); self.get(b); self.s([229, 241][f]); self.get(a); self.get(b); self.s([228, 240][f]); if f == F32 { self.lanes32([0, 5, 2, 7]) } else { self.lanes64([0, 3]) }
                } else {
                    if f == F32 { self.get(a); self.get(b); self.lanes32([0, 2, 4, 6]); self.get(a); self.get(b); self.lanes32([1, 3, 5, 7]) } else { self.get(a); self.get(b); self.lanes64([0, 2]); self.get(a); self.get(b); self.lanes64([1, 3]) }
                    self.s([228, 240][f] + (op == 0x7D) as u16);
                }
                self.setx(i.reg);
            }

            // ---- conversions ----
            0x2A if p >= 2 => { let n = if i.rex & 8 != 0 { 8 } else { 4 }; let v = self.rm_value(i, n); self.get(v); self.b([[0xB2, 0xB4], [0xB7, 0xB9]][scalar][(n == 8) as usize]); self.set_scalar(i, scalar) }
            0x2C | 0x2D if p >= 2 => {
                let wide = i.rex & 8 != 0;
                self.scalar(i, scalar);
                if op == 0x2D { let v = self.keep([Ty::F32, Ty::F64][scalar]); let m = self.mxcsr_mode(); self.get(v); self.round_by(scalar, m) }
                self.to_int(scalar, wide); self.write(i.reg, if wide { 8 } else { 4 }, i.rex);
            }
            0x2A => { let v = self.vrm(i, true); self.get(v); if p == 1 { self.s(254); self.setx(i.reg) } else { self.s(250); self.x1(i); self.lanes64([0, 3]); self.setx(i.reg) } self.mmx_state() }
            0x2C | 0x2D => { let v = if p == 1 || i.mem.is_none() { self.vrm(i, false) } else { self.vrm(i, true) }; self.packed_to_int(packed, v, op == 0x2D); self.vset(i.reg, true) }
            0x5A => match p {
                0 => { match i.mem { Some(_) => { let e = self.ea(i); self.check(e, 8, false); self.at(e); self.o(Op::Ms(s::LD64Z, 0, e.off)) } None => self.x(i.rm) } self.s(s::PROMOTE); self.setx(i.reg) }
                1 => { let v = self.vrm(i, false); self.get(v); self.s(s::DEMOTE); self.setx(i.reg) }
                2 => { self.scalar(i, F32); self.b(0xBB); self.set_scalar(i, F64) }
                _ => { self.scalar(i, F64); self.b(0xB6); self.set_scalar(i, F32) }
            },
            0x5B if p != 3 => { let v = self.vrm(i, false); if p == 0 { self.get(v); self.s(250) } else { self.packed_to_int(F32, v, p == 1) } self.setx(i.reg) }
            0xE6 if p != 0 => {
                if p == 2 { match i.mem { Some(_) => { let e = self.ea(i); self.check(e, 8, false); self.at(e); self.o(Op::Ms(s::LD64Z, 0, e.off)) } None => self.x(i.rm) } self.s(254) }
                else { let v = self.vrm(i, false); self.packed_to_int(F64, v, p == 3) }
                self.setx(i.reg);
            }

            // ---- integer ----
            _ if p < 2 && Self::simple(op).is_some() => { let b = self.vrm(i, mmx); self.vreg(i, mmx); self.get(b); self.s(Self::simple(op).unwrap()); self.vset(i.reg, mmx) }
            0xDF if p < 2 => { let b = self.vrm(i, mmx); self.get(b); self.vreg(i, mmx); self.s(s::ANDNOT); self.vset(i.reg, mmx) }
            0x60..=0x63 | 0x67..=0x6D if p < 2 && !(mmx && op >= 0x6C) => {
                let b = if mmx && op < 0x63 && i.mem.is_some() { let e = self.ea(i); self.check(e, 4, false); self.at(e); self.o(Op::Ms(s::LD32Z, 0, e.off)); self.v128() } else { self.vrm(i, mmx) };
                self.vreg(i, mmx);
                match op {
                    0x63 | 0x67 | 0x6B => {
                        if mmx { self.get(b); self.lanes64([0, 2]); let v = self.v128(); self.get(v); self.get(v) } else { self.get(b) }
                        self.s(match op { 0x63 => 101, 0x67 => 102, _ => 133 });
                    }
                    0x6C | 0x6D => { self.get(b); self.lanes64(if op == 0x6C { [0, 2] } else { [1, 3] }) }
                    _ => {
                        self.get(b);
                        let high = op >= 0x68; let lane = 1u8 << ((op - if high { 0x68 } else { 0x60 }) & 3); let from = if !high { 0 } else if mmx { 4 } else { 8 };
                        let mut l = [0u8; 16];
                        for n in 0..16u8 { let k = n / lane; l[n as usize] = ((from + k / 2 * lane + n % lane) & 15) + (k & 1) * 16 }
                        self.o(Op::Shuffle(l));
                    }
                }
                self.vset(i.reg, mmx);
            }
            0x70 => {
                let n = i.imm as u8; let l = [n & 3, n >> 2 & 3, n >> 4 & 3, n >> 6];
                let v = if mmx { self.vrm(i, true) } else { self.vrm(i, false) };
                self.get(v); self.get(v);
                match p { 1 => self.lanes32(l), 2 => self.lanes16([0, 1, 2, 3, 4 + l[0], 4 + l[1], 4 + l[2], 4 + l[3]]), _ => self.lanes16([l[0], l[1], l[2], l[3], 4, 5, 6, 7]) }
                self.vset(i.reg, mmx);
            }
            0x71..=0x73 if p < 2 && i.mem.is_none() => {
                let j = Insn { reg: i.rm, vex: false, ..*i };
                self.vreg(&j, mmx); let v = self.v128(); let n = i.imm as u8; let lane = [16, 32, 64][op as usize - 0x71];
                match i.ext() {
                    k @ (2 | 4 | 6) if !(k == 4 && lane == 64) => self.vshift(v, lane, k, Val::I(n as i64)),
                    k @ (3 | 7) if lane == 64 && !mmx => { let n = n.min(16); let mut l = [0; 16]; for q in 0..16u8 { l[q as usize] = if k == 3 { (q + n).min(16) } else if q >= n { q - n } else { 16 } } self.get(v); self.vk([0; 16]); self.o(Op::Shuffle(l)) }
                    _ => return self.unknown(),
                }
                self.vset(if i.vex { i.v } else { i.rm }, mmx);
            }
            0xD1..=0xD3 | 0xE1 | 0xE2 | 0xF1..=0xF3 if p < 2 => {
                let (half, whole) = (self.half, self.whole); self.half = 0; self.whole = 16;   // the count is always in the lowest 64 bits
                let c = self.vrm(i, mmx); self.half = half; self.whole = whole; self.get(c); self.sl(s::EX64, 0); let c = self.keep(Ty::I64); self.vreg(i, mmx); let v = self.v128();
                self.vshift(v, [0, 16, 32, 64][op as usize & 3], match op >> 4 { 0xD => 2, 0xE => 4, _ => 6 }, Val::T(c)); self.vset(i.reg, mmx);
            }
            0xE4 | 0xE5 if p < 2 => { let b = self.vrm(i, mmx); self.vreg(i, mmx); let a = self.v128(); self.mul_high(a, b, op == 0xE5); self.vset(i.reg, mmx) }
            0xF4 if p < 2 => { let b = self.vrm(i, mmx); self.vreg(i, mmx); let a = self.v128(); self.get(a); self.get(a); self.lanes32([0, 2, 0, 2]); self.get(b); self.get(b); self.lanes32([0, 2, 0, 2]); self.s(222); self.vset(i.reg, mmx) }
            0xF6 if p < 2 => {   // PSADBW: sums of absolute differences, per 8 bytes
                let b = self.vrm(i, mmx); self.vreg(i, mmx); let a = self.v128();
                self.get(a); self.get(b); self.s(121); self.get(a); self.get(b); self.s(119); self.s(113); self.s(125); self.s(127); let v = self.v128();
                self.get(v); self.get(v); self.i32(32); self.s(205); self.s(206); self.vk32([0xFFFF, 0, 0xFFFF, 0]); self.s(s::AND); self.vset(i.reg, mmx);
            }
            0xC4 if p < 2 => { let v = if i.mem.is_some() { self.rm_value(i, 2) } else { self.reg_value(i, i.rm, 4) }; self.vreg(i, mmx); self.get(v); self.sl(s::RE16, i.imm as u8 & if mmx { 3 } else { 7 }); self.vset(i.reg, mmx) }
            0xC5 if p < 2 => { let j = Insn { reg: i.rm, vex: false, ..*i }; self.vreg(&j, mmx); self.sl(s::EX16U, i.imm as u8 & if mmx { 3 } else { 7 }); self.write(i.reg, 4, i.rex) }

            0x77 if p == 0 => { self.o(Op::Cpu); self.i32(0); self.o(Op::M(w::STORE16, 1, ctx::FPU_TAGS)) }   // EMMS
            0xAE => return self.group15(i, p),
            _ => return self.unknown(),
        }
        Flow::Next
    }

    /// XSAVE and its relatives. The header is checked here (it is always touched), the parts in front and behind by the helper.
    pub fn state_image(&mut self, i: &Insn, kind: i32) {
        let mut j = *i; if let Some(m) = &mut j.mem { m.disp = m.disp.wrapping_add(512) }
        self.outside(&j, helper::MISC, 0x202 | kind << 16, Some((64, kind != 5)));
    }
    fn group15(&mut self, i: &Insn, p: u8) -> Flow {
        match (i.ext(), i.mem.is_some()) {
            (0 | 1, true) => self.outside(i, helper::MISC, 0x1AE | (i.ext() as i32) << 16 | ((i.rex & 8) as i32) << 20, Some((512, i.ext() == 0))),
            (4..=6, true) if p == 0 => self.state_image(i, i.ext() as i32),   // XSAVE XRSTOR XSAVEOPT
            (6, true) => {}   // CLWB
            (2, true) => { let v = self.rm_value(i, 4); self.o(Op::Cpu); self.get(v); self.i32(0xFFFF); self.b(w::AND); self.o(Op::M(w::STORE, 2, ctx::MXCSR)) }
            (3, true) => { let e = self.ea(i); self.check(e, 4, true); self.at(e); self.cpu_load(w::LOAD, ctx::MXCSR); self.store(e, 4) }
            (5..=7, false) | (7, true) => { self.o(Op::Fence) }
            (0..=3, false) if p == 2 && self.m64 => {   // RDFSBASE RDGSBASE WRFSBASE WRGSBASE
                let at = if i.ext() & 1 == 0 { ctx::FS_BASE } else { ctx::GS_BASE };
                if i.ext() < 2 { self.cpu_load(w::LOAD64, at); if i.size != 8 { self.b(w::WRAP) } self.write(i.rm, i.size, i.rex) }
                else { self.o(Op::Cpu); self.reg(i.rm, i.size); self.to64(i.size); self.o(Op::M(w::STORE64, 3, at)); self.next_part(false) }
            }
            _ => return self.unknown(),
        }
        Flow::Next
    }

    fn sse38(&mut self, i: &Insn, op: u8, p: u8) -> Flow {
        let mmx = p == 0;
        if p > 1 || mmx && op > 0x1E { return self.unknown(); }
        match op {
            0x20..=0x25 | 0x30..=0x35 => {   // PMOVSX PMOVZX
                let bytes = [8, 4, 2, 8, 4, 8][op as usize & 15];
                match i.mem {
                    Some(_) => { let e = self.ea(i); self.check(e, bytes, false); if bytes == 2 { self.vk([0; 16]); self.load(e, 2); self.sl(s::RE16, 0) } else { self.at(e); self.o(Op::Ms(if bytes == 8 { s::LD64Z } else { s::LD32Z }, 0, e.off)) } }
                    None => self.x(i.rm),
                }
                let u = if op >= 0x30 { 2 } else { 0 };
                for step in match op & 15 { 0 => &[135u16][..], 1 => &[135, 167], 2 => &[135, 167, 199], 3 => &[167], 4 => &[167, 199], _ => &[199] } { self.s(step + u) }
                self.setx(i.reg);
                return Flow::Next;
            }
            0x17 => {   // PTEST
                let b = self.vrm(i, false); self.o(Op::FlagsBegin);
                self.get(b); self.x1(i); self.s(s::AND); self.s(s::ANY); self.b(w::EQZ); self.i32(ZF.trailing_zeros() as i32); self.b(w::SHL);
                self.get(b); self.x1(i); self.s(s::ANDNOT); self.s(s::ANY); self.b(w::EQZ); self.b(w::OR);
                self.o(Op::FlagsMerge { mask: ALL, cond: false }); self.o(Op::FlagsEnd); let _ = CF;
                return Flow::Next;
            }
            0x2A if i.mem.is_some() => { let v = self.vrm(i, false); self.get(v); self.setx(i.reg); return Flow::Next }
            _ => {}
        }
        let b = self.vrm(i, mmx); self.vreg(i, mmx); let a = self.v128();
        let (ga, gb) = (Op::Get(a), Op::Get(b));
        macro_rules! two { ($n:expr) => {{ self.o(ga); self.o(gb); self.s($n) }} }
        match op {
            0x00 => { self.o(ga); self.o(gb); self.vk([if mmx { 0x87 } else { 0x8F }; 16]); self.s(s::AND); self.s(s::SWIZZLE) }
            0x01..=0x03 | 0x05..=0x07 => {   // horizontal add and subtract
                let (a, b) = if mmx { self.get(a); self.get(b); self.lanes64([0, 2]); let v = self.v128(); (v, v) } else { (a, b) };
                self.get(a); self.get(b); if op & 3 == 2 { self.lanes32([0, 2, 4, 6]) } else { self.lanes16([0, 2, 4, 6, 8, 10, 12, 14]) }
                self.get(a); self.get(b); if op & 3 == 2 { self.lanes32([1, 3, 5, 7]) } else { self.lanes16([1, 3, 5, 7, 9, 11, 13, 15]) }
                self.s([[0, 142, 174, 143], [0, 145, 177, 146]][(op >> 2) as usize][op as usize & 3]);
            }
            0x04 => {   // PMADDUBSW: unsigned bytes of the first by signed bytes of the second, neighbours added with saturation
                self.get(a); self.vk([0xFF, 0, 0xFF, 0, 0xFF, 0, 0xFF, 0, 0xFF, 0, 0xFF, 0, 0xFF, 0, 0xFF, 0]); self.s(s::AND); self.get(b); self.i32(8); self.s(139); self.i32(8); self.s(140); self.s(149);
                self.get(a); self.i32(8); self.s(141); self.get(b); self.i32(8); self.s(140); self.s(149); self.s(143);
            }
            0x08..=0x0A => {   // PSIGN
                let l = op as usize & 3; let (neg, gt, lt) = ([97, 129, 161][l], [39, 49, 59][l], [37, 47, 57][l]);
                self.get(a); self.s(neg); self.get(a); self.get(b); self.vk([0; 16]); self.s(gt); self.s(s::AND); let pos = self.v128(); let n = self.v128();
                self.get(n); self.get(b); self.vk([0; 16]); self.s(lt); self.s(s::AND); self.get(pos); self.s(s::OR);
            }
            0x0B => { two!(130); self.get(a); self.get(b); self.s(s::AND); self.vk([0, 0x80, 0, 0x80, 0, 0x80, 0, 0x80, 0, 0x80, 0, 0x80, 0, 0x80, 0, 0x80]); self.s(45); let m = self.v128(); let r = self.v128();
                // the wasm instruction saturates -1 * -1; PMULHRSW gives 0x8000 there
                self.get(a); self.get(b); self.s(45); self.get(m); self.s(s::AND); self.get(r); self.s(s::XOR) }
            0x10 | 0x14 | 0x15 if !mmx && !i.vex => { self.o(gb); self.o(ga); self.x(0); self.i32([7, 31, 63][[0, 0, 0, 0, 1, 2][op as usize & 7]]); self.s([108, 172, 204][[0, 0, 0, 0, 1, 2][op as usize & 7]]); self.s(s::BITSEL) }
            0x1C => { self.o(gb); self.s(96) } 0x1D => { self.o(gb); self.s(128) } 0x1E => { self.o(gb); self.s(160) }
            0x28 => { self.o(ga.clone()); self.o(ga); self.lanes32([0, 2, 0, 2]); self.o(gb.clone()); self.o(gb); self.lanes32([0, 2, 0, 2]); self.s(220) }
            0x29 => two!(214), 0x2B => two!(134), 0x37 => two!(217), 0x38 => two!(118), 0x39 => two!(182), 0x3A => two!(151), 0x3B => two!(183),
            0x3C => two!(120), 0x3D => two!(184), 0x3E => two!(153), 0x3F => two!(185), 0x40 => two!(181),
            0x41 => {   // PHMINPOSUW, lane by lane
                self.i32(0xFFFF); let m = self.keep(Ty::I32); self.i32(0); let at = self.keep(Ty::I32);
                for n in 0..8 { self.get(b); self.sl(s::EX16U, n); let v = self.keep(Ty::I32); self.i32(n as i32); self.get(at); self.get(v); self.get(m); self.b(w::LT_U); self.b(w::SELECT); self.set(at); self.get(v); self.get(m); self.get(v); self.get(m); self.b(w::LT_U); self.b(w::SELECT); self.set(m) }
                self.vk([0; 16]); self.get(m); self.get(at); self.i32(16); self.b(w::SHL); self.b(w::OR); self.sl(s::RE32, 0);
            }
            _ => return self.unknown(),
        }
        self.vset(i.reg, mmx);
        Flow::Next
    }

    fn sse3a(&mut self, i: &Insn, op: u8, p: u8) -> Flow {
        let n = i.imm as u8;
        if let (0x60..=0x63, 1) = (op, p) {   // PCMPESTRM PCMPESTRI PCMPISTRM PCMPISTRI
            let b = self.vrm(i, false); let at = crate::lower::SCRATCH;
            self.o(Op::Cpu); self.x(i.reg); self.o(Op::Ms(11, 0, at)); self.o(Op::Cpu); self.get(b); self.o(Op::Ms(11, 0, at + 16));
            let j = Insn { mem: None, ..*i }; self.outside(&j, helper::MISC, 0x300 | op as i32 | (n as i32) << 16 | ((i.rex >> 3 & 1) as i32) << 24, None);
            return Flow::Next;
        }
        if op == 0x0F && p < 2 {   // PALIGNR
            let mmx = p == 0; let b = self.vrm(i, mmx); self.vreg(i, mmx); let a = self.v128();
            if mmx {
                self.get(b); self.get(a); self.lanes64([0, 2]); self.vk([0; 16]); let mut l = [0; 16]; for q in 0..16u8 { l[q as usize] = (q as u16 + n as u16).min(16) as u8 } self.o(Op::Shuffle(l));
            } else if n < 16 { self.get(b); self.get(a); let mut l = [0; 16]; for q in 0..16u8 { l[q as usize] = q + n } self.o(Op::Shuffle(l)) }
            else { self.get(a); self.vk([0; 16]); let mut l = [0; 16]; for q in 0..16u8 { l[q as usize] = (q as u16 + n as u16 - 16).min(16) as u8 } self.o(Op::Shuffle(l)) }
            self.vset(i.reg, mmx);
            return Flow::Next;
        }
        if p != 1 { return self.unknown(); }
        match op {
            0x08 | 0x09 => { let f = op as usize & 1; let v = self.vrm(i, false); if n & 4 != 0 { let j = self.mxcsr_mode(); self.vround_mode(f, v, j) } else { self.get(v); self.vround(f, n) } self.setx(i.reg) }
            0x0A | 0x0B => { let f = op as usize & 1; self.scalar(i, f); if n & 4 != 0 { let v = self.keep([Ty::F32, Ty::F64][f]); let j = self.mxcsr_mode(); self.get(v); self.round_by(f, j) } else { self.b([0x8D, 0x9B][f] + [3, 1, 0, 2][n as usize & 3]) } self.set_scalar(i, f) }
            0x0C..=0x0E => {
                let b = self.vrm(i, false); self.x1(i); self.get(b);
                let lanes = [4, 2, 8][op as usize - 0x0C]; let width = 16 / lanes; let mut l = [0; 16];
                for q in 0..16u8 { l[q as usize] = q + if n >> (q / width) & 1 != 0 { 16 } else { 0 } }
                self.o(Op::Shuffle(l)); self.setx(i.reg);
            }
            0x14..=0x17 => {
                let (size, ex, lane) = match op { 0x14 => (1, s::EX8U, n & 15), 0x15 => (2, s::EX16U, n & 7), 0x16 if i.rex & 8 != 0 => (8, s::EX64, n & 1), _ => (4, s::EX32, n & 3) };
                match i.mem { Some(_) => { let e = self.ea(i); self.check(e, size as u32, true); self.at(e); self.x1(i); self.sl(ex, lane); self.store(e, size) } None => { self.x1(i); self.sl(ex, lane); self.write(i.rm, size.max(4), i.rex) } }
            }
            0x20 | 0x22 => {
                let (size, re, lane) = match op { 0x20 => (1, s::RE8, n & 15), _ if i.rex & 8 != 0 => (8, s::RE64, n & 1), _ => (4, s::RE32, n & 3) };
                let v = if i.mem.is_some() { self.rm_value(i, size) } else { self.reg_value(i, i.rm, size.max(4)) };
                self.x1(i); self.get(v); self.sl(re, lane); self.setx(i.reg);
            }
            0x21 => {   // INSERTPS
                match i.mem { Some(_) => { self.scalar(i, F32) } None => { self.x(i.rm); self.sl(s::EXF32, n >> 6) } } let v = self.keep(Ty::F32);
                self.x1(i); self.get(v); self.sl(s::REF32, n >> 4 & 3); let mut m = [u32::MAX; 4]; for q in 0..4 { if n >> q & 1 != 0 { m[q] = 0 } } self.vk32(m); self.s(s::AND); self.setx(i.reg);
            }
            0x40 | 0x41 => {   // DPPS DPPD
                let f = op as usize & 1; let b = self.vrm(i, false); self.x1(i); self.get(b); self.s([230, 242][f]);
                if f == F32 { self.vk32([0, 1, 2, 3].map(|q| if n >> (4 + q) & 1 != 0 { u32::MAX } else { 0 })) } else { self.vk64([0, 1].map(|q| if n >> (4 + q) & 1 != 0 { u64::MAX } else { 0 })) } self.s(s::AND);
                let v = self.v128();
                // the sum is made in every lane, each with its own order of the operands, as the processor does (it shows with NaNs)
                if f == F32 { self.get(v); self.get(v); self.lanes32([1, 0, 3, 2]); self.get(v); self.s(228) } else { self.get(v); self.get(v); self.get(v); self.lanes64([1, 0]); self.s(240) }
                if f == F32 { let v = self.v128(); self.get(v); self.get(v); self.get(v); self.lanes32([2, 3, 0, 1]); self.s(228); self.vk32([0, 1, 2, 3].map(|q| if n >> q & 1 != 0 { u32::MAX } else { 0 })) }
                else { self.vk64([0, 1].map(|q| if n >> q & 1 != 0 { u64::MAX } else { 0 })) }
                self.s(s::AND); self.setx(i.reg);
            }
            0x42 => {   // MPSADBW: eight sums of four absolute differences
                let b = self.vrm(i, false); self.x1(i); let a = self.v128(); let from = (n >> 2 & 1) * 4; let k = (n & 3) * 4;
                self.vk([0; 16]);
                for q in 0..4u8 {
                    let mut l = [0; 16]; for z in 0..8 { l[z * 2] = from + z as u8 + q; l[z * 2 + 1] = 16 }
                    self.get(a); self.vk([0; 16]); self.o(Op::Shuffle(l)); let x = self.v128(); self.get(b); self.sl(s::EX8U, k + q); self.s(s::SPLAT16); let y = self.v128();
                    self.get(x); self.get(y); self.s(152); self.get(x); self.get(y); self.s(150); self.s(145); self.s(142);
                }
                self.setx(i.reg);
            }
            _ => return self.unknown(),
        }
        Flow::Next
    }
    fn vround_mode(&mut self, f: usize, v: Tmp, m: Tmp) {
        self.get(m); self.b(w::EQZ); self.o(Op::If(Some(Ty::V128))); self.get(v); self.vround(f, 0); self.o(Op::Else);
        self.get(v); self.vround(f, 1); self.get(v); self.vround(f, 2); self.get(m); self.i32(1); self.b(w::EQ); self.b(w::SELECT); self.get(v); self.vround(f, 3); self.get(m); self.i32(3); self.b(w::NE); self.b(w::SELECT); self.o(Op::End);
    }
    pub fn _names() -> [u16; 6] { let _ = (SCRATCH, Place::R(0)); [s::SPLAT8, s::SPLAT32, s::SPLAT64, s::EX8U, s::ST16, s::RE8] }
}
