//! x87. The eight registers live in the CPU block as doubles, addressed relative to TOP. Results are rounded to double precision, not to
//! the 64-bit mantissa of the real unit; 80-bit loads and stores convert.

use crate::decode::Insn;
use crate::lower::{w, Flow, Low, Val};
use crate::op::{cc, ctx, helper, status, Op, Tmp, Ty};

const F64: Ty = Ty::F64;

impl Low {
    fn top(&mut self) -> Tmp { self.cpu_load(w::LOAD, ctx::FPU_TOP); self.keep(Ty::I32) }
    /// Pushes the address of ST(n) (without the constant part ctx::FPU).
    fn st_at(&mut self, top: Tmp, n: i32) { self.o(Op::Cpu); self.get(top); if n != 0 { self.i32(n); self.b(w::ADD) } self.i32(7); self.b(w::AND); self.i32(4); self.b(w::SHL); self.b(w::ADD) }
    fn st(&mut self, top: Tmp, n: i32) { self.st_at(top, n); self.o(Op::M(0x2B, 3, ctx::FPU)) }
    fn set_st(&mut self, top: Tmp, n: i32, v: Tmp) { self.st_at(top, n); self.get(v); self.o(Op::M(0x39, 3, ctx::FPU)) }
    /// Moves TOP; `used` says whether the register that comes or goes is in use afterwards.
    fn move_top(&mut self, top: Tmp, delta: i32) -> Tmp {
        self.get(top); self.i32(delta); self.b(w::ADD); self.i32(7); self.b(w::AND); let new = self.keep(Ty::I32);
        self.o(Op::Cpu); self.get(new); self.o(Op::M(w::STORE, 2, ctx::FPU_TOP));
        new
    }
    fn tag(&mut self, at: Tmp, used: bool) {
        self.o(Op::Cpu); self.cpu_load(w::LOAD16U, ctx::FPU_TAGS); self.i32(1); self.get(at); self.b(w::SHL);
        if used { self.b(w::OR) } else { self.i32(-1); self.b(w::XOR); self.b(w::AND) }
        self.o(Op::M(w::STORE16, 1, ctx::FPU_TAGS));
    }
    fn fpush(&mut self, v: Tmp) { let t = self.top(); let n = self.move_top(t, -1); self.tag(n, true); self.set_st(n, 0, v) }
    fn fpop(&mut self) { let t = self.top(); self.tag(t, false); self.move_top(t, 1); }
    fn fmode(&mut self) -> Tmp { self.cpu_load(w::LOAD16U, ctx::FPU_CW); self.i32(10); self.b(w::SHR_U); self.i32(3); self.b(w::AND); self.keep(Ty::I32) }
    /// FADD FMUL FCOM FCOMP FSUB FSUBR FDIV FDIVR: a op b, the result in a local.
    fn farith(&mut self, kind: u8, a: Tmp, b: Tmp) -> Tmp {
        let (x, y) = if matches!(kind, 5 | 7) { (b, a) } else { (a, b) };
        self.get(x); self.get(y); self.b(match kind { 0 => 0xA0, 1 => 0xA2, 4 | 5 => 0xA1, _ => 0xA3 }); self.keep(F64)
    }
    /// C3, C2 and C0 in the status word from a comparison.
    fn fcompare(&mut self, a: Tmp, b: Tmp) {
        self.o(Op::Cpu); self.cpu_load(w::LOAD, ctx::FPU_SW); self.i32(!0x4700); self.b(w::AND);
        // greater: nothing; less: C0; equal: C3; unordered: all three
        self.get(a); self.get(b); self.b(0x66); self.b(w::EQZ); self.i32(8); self.b(w::SHL); self.b(w::OR);                 // !(a >= b)
        self.get(a); self.get(b); self.b(0x63); self.get(a); self.get(b); self.b(0x64); self.b(w::OR); self.b(w::EQZ); self.i32(14); self.b(w::SHL); self.b(w::OR);   // !(a < b or a > b)
        self.get(a); self.get(a); self.b(0x62); self.get(b); self.get(b); self.b(0x62); self.b(w::OR); self.i32(10); self.b(w::SHL); self.b(w::OR);
        self.o(Op::M(w::STORE, 2, ctx::FPU_SW));
    }
    fn fcompare_flags(&mut self, a: Tmp, b: Tmp) { self.o(Op::FlagsBegin); self.get(a); self.b(0xBD); self.get(b); self.b(0xBD); self.o(Op::Flags(cc::FCMP | 3)); self.o(Op::FlagsEnd) }
    fn fhelper(&mut self, op: i32, mem: Option<(u32, bool)>, i: &Insn) {
        let e = mem.map(|(size, write)| { let e = self.ea(i); self.check(e, size, write); e });
        self.o(Op::Cpu); match e { Some(e) => self.at_full(e), None => self.i32(0) } self.i32(op); self.o(Op::Call(helper::FPU)); self.b(w::DROP);
    }

    pub fn fpu(&mut self, i: &Insn) -> Flow {
        let esc = i.op as u8 & 7; let ext = i.ext(); let n = (i.modrm & 7) as i32;
        if i.mem.is_some() {
            match (esc, ext) {
                (0 | 2 | 4 | 6, _) => {   // arithmetic with a float (D8), an i32 (DA), a double (DC) or an i16 (DE) in memory
                    let size = [4, 4, 8, 2][esc as usize / 2]; let e = self.ea(i); self.check(e, size, false);
                    match esc { 0 => { self.at(e); self.o(Op::M(0x2A, 0, e.off)); self.b(0xBB) } 2 => { self.load(e, 4); self.b(0xB7) } 4 => { self.at(e); self.o(Op::M(0x2B, 0, e.off)) } _ => { self.load(e, 2); self.b(w::EXT16); self.b(0xB7) } }
                    let b = self.keep(F64); let t = self.top(); self.st(t, 0); let a = self.keep(F64);
                    if ext & 6 == 2 { self.fcompare(a, b); if ext == 3 { self.fpop() } } else { let r = self.farith(ext, a, b); self.set_st(t, 0, r) }
                }
                (1, 0) | (5, 0) => { let wide = esc == 5; let e = self.ea(i); self.check(e, if wide { 8 } else { 4 }, false); self.at(e); if wide { self.o(Op::M(0x2B, 0, e.off)) } else { self.o(Op::M(0x2A, 0, e.off)); self.b(0xBB) } let v = self.keep(F64); self.fpush(v) }
                (1, 2 | 3) | (5, 2 | 3) => {
                    let wide = esc == 5; let e = self.ea(i); self.check(e, if wide { 8 } else { 4 }, true); let t = self.top();
                    self.at(e); self.st(t, 0); if wide { self.o(Op::M(0x39, 0, e.off)) } else { self.b(0xB6); self.o(Op::M(0x38, 0, e.off)) }
                    if ext == 3 { self.fpop() }
                }
                (3, 0) | (7, 0) | (7, 5) => {   // FILD
                    let size = match (esc, ext) { (3, _) => 4u8, (7, 0) => 2, _ => 8 }; let e = self.ea(i); self.check(e, size as u32, false); self.load(e, size); self.sx(size);
                    self.b(if size == 8 { 0xB9 } else { 0xB7 }); let v = self.keep(F64); self.fpush(v);
                }
                (3, 1..=3) | (7, 1..=3) | (7, 7) | (5, 1) => {   // FIST FISTP FISTTP
                    let size = match (esc, ext) { (3, _) => 4u8, (7, 7) | (5, 1) => 8, _ => 2 }; let e = self.ea(i); self.check(e, size as u32, true);
                    let t = self.top(); self.st(t, 0);
                    if ext == 1 { self.b(0x9D) } else { let v = self.keep(F64); let m = self.fmode(); self.get(v); self.round_by(1, m) }
                    self.to_int(1, size == 8); let v = self.keep(Self::ty(size));
                    self.at(e); self.get(v);
                    if size == 2 { self.i32(-32768); self.get(v); self.get(v); self.b(w::EXT16); self.b(w::EQ); self.b(w::SELECT) }
                    self.store(e, size);
                    if ext != 2 { self.fpop() }
                }
                (3, 5) => self.fhelper(0x35, Some((10, false)), i),   // FLD m80
                (3, 7) => self.fhelper(0x37, Some((10, true)), i),    // FSTP m80
                (7, 4) => self.fhelper(0x74, Some((10, false)), i), (7, 6) => self.fhelper(0x76, Some((10, true)), i),   // FBLD FBSTP
                (1, 5) => { let v = self.rm_value(i, 2); self.o(Op::Cpu); self.get(v); self.o(Op::M(w::STORE16, 1, ctx::FPU_CW)) }
                (1, 7) => { let e = self.ea(i); self.check(e, 2, true); self.at(e); self.cpu_load(w::LOAD16U, ctx::FPU_CW); self.store(e, 2) }
                (5, 7) => { let e = self.ea(i); self.check(e, 2, true); self.at(e); self.status_word(); self.store(e, 2) }
                (1, 4 | 6) => self.fhelper(0x10 | ext as i32 | (i.size as i32) << 8, Some((if i.size == 2 { 14 } else { 28 }, ext == 6)), i),
                (5, 4 | 6) => self.fhelper(0x50 | ext as i32 | (i.size as i32) << 8, Some((if i.size == 2 { 94 } else { 108 }, ext == 6)), i),
                _ => { self.i32(1); self.stop_if(status::UNKNOWN); return Flow::Stop }
            }
            return Flow::Next;
        }
        match (esc, ext) {
            (0, _) | (4, 0 | 1 | 4..=7) | (6, 0 | 1 | 4..=7) => {
                let t = self.top(); self.st(t, 0); let a = self.keep(F64); self.st(t, n); let b = self.keep(F64);
                if esc == 0 { if ext & 6 == 2 { self.fcompare(a, b); if ext == 3 { self.fpop() } } else { let r = self.farith(ext, a, b); self.set_st(t, 0, r) } }
                else { let r = self.farith(ext, a, b); self.set_st(t, n, r); if esc == 6 { self.fpop() } }   // DC and DE: ST(n) = ST(0) op ST(n) with the R forms swapped, which is this order
            }
            (1, 0) => { let t = self.top(); self.st(t, n); let v = self.keep(F64); self.fpush(v) }
            (1, 1) => { let t = self.top(); self.st(t, 0); let a = self.keep(F64); self.st(t, n); let b = self.keep(F64); self.set_st(t, 0, b); self.set_st(t, n, a) }
            (1, 2) if n == 0 => {}
            (1, 4) if n < 2 => { let t = self.top(); self.st(t, 0); self.b(if n == 0 { 0x9A } else { 0x99 }); let v = self.keep(F64); self.set_st(t, 0, v) }
            (1, 4) if n == 4 => { let t = self.top(); self.st(t, 0); let a = self.keep(F64); self.o(Op::F64(0)); let b = self.keep(F64); self.fcompare(a, b) }
            (1, 5) if n < 7 => { let c = [1.0, std::f64::consts::LOG2_10, std::f64::consts::LOG2_E, std::f64::consts::PI, std::f64::consts::LOG10_2, std::f64::consts::LN_2, 0.0][n as usize]; self.o(Op::F64(c.to_bits())); let v = self.keep(F64); self.fpush(v) }
            (1, 7) if n == 2 || n == 4 => { let t = self.top(); self.st(t, 0); if n == 2 { self.b(0x9F) } else { let v = self.keep(F64); let m = self.fmode(); self.get(v); self.round_by(1, m) } let v = self.keep(F64); self.set_st(t, 0, v) }
            (1, 6) if n == 6 || n == 7 => { let t = self.top(); self.move_top(t, if n == 6 { -1 } else { 1 }); }
            (1, 4 | 6 | 7) => self.fhelper(0x100 | i.modrm as i32, None, i),   // FXAM and the functions
            (2 | 3, 0..=3) => {   // FCMOV
                let c = [2, 4, 6, 10][ext as usize] + (esc & 1); let t = self.top(); self.st(t, n); self.st(t, 0); self.o(Op::Cond(c)); self.b(w::SELECT); let v = self.keep(F64); self.set_st(t, 0, v);
            }
            (2, 5) if n == 1 => { let t = self.top(); self.st(t, 0); let a = self.keep(F64); self.st(t, 1); let b = self.keep(F64); self.fcompare(a, b); self.fpop(); self.fpop() }
            (3, 4) if n == 2 => { self.o(Op::Cpu); self.cpu_load(w::LOAD, ctx::FPU_SW); self.i32(0x7F00); self.b(w::AND); self.o(Op::M(w::STORE, 2, ctx::FPU_SW)) }
            (3, 4) if n == 3 => { for (op, at, v) in [(w::STORE16, ctx::FPU_CW, 0x37F), (w::STORE16, ctx::FPU_TAGS, 0), (w::STORE, ctx::FPU_SW, 0), (w::STORE, ctx::FPU_TOP, 0)] { self.o(Op::Cpu); self.i32(v); self.o(Op::M(op, 1, at)) } }
            (3, 5 | 6) | (7, 5 | 6) => { let t = self.top(); self.st(t, 0); let a = self.keep(F64); self.st(t, n); let b = self.keep(F64); self.fcompare_flags(a, b); if esc == 7 { self.fpop() } }
            (5, 0) => { let t = self.top(); self.get(t); self.i32(n); self.b(w::ADD); self.i32(7); self.b(w::AND); let t = self.keep(Ty::I32); self.tag(t, false) }
            (5, 2 | 3) => { let t = self.top(); self.st(t, 0); let v = self.keep(F64); self.set_st(t, n, v); self.get(t); self.i32(n); self.b(w::ADD); self.i32(7); self.b(w::AND); let s = self.keep(Ty::I32); self.tag(s, true); if ext == 3 { self.fpop() } }
            (5, 4 | 5) => { let t = self.top(); self.st(t, 0); let a = self.keep(F64); self.st(t, n); let b = self.keep(F64); self.fcompare(a, b); if ext == 5 { self.fpop() } }
            (6, 3) if n == 1 => { let t = self.top(); self.st(t, 0); let a = self.keep(F64); self.st(t, 1); let b = self.keep(F64); self.fcompare(a, b); self.fpop(); self.fpop() }
            (7, 4) if n == 0 => { self.status_word(); self.write(0, 2, 1) }
            _ => { self.i32(1); self.stop_if(status::UNKNOWN); return Flow::Stop }
        }
        let _ = Val::I(0);
        Flow::Next
    }
    fn status_word(&mut self) { self.cpu_load(w::LOAD, ctx::FPU_SW); self.cpu_load(w::LOAD, ctx::FPU_TOP); self.i32(11); self.b(w::SHL); self.b(w::OR) }
}
