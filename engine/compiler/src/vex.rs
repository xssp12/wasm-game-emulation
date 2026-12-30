//! VEX-encoded instructions: AVX, AVX2, BMI and FMA. A 256-bit register is two v128 locals. Almost every AVX instruction does the same as
//! its SSE form in each 128-bit half, so those are simply lowered twice; what crosses the halves is written out here.

use crate::decode::Insn;
use crate::lower::{w, Ea, Flow, Low, Val};
use crate::op::{cc, helper, Op, Tmp, Ty, ALL, CF, OF, SF, XMM, ZF};

impl Low {
    fn low_half(&mut self, n: u8) { self.o(Op::Rget(XMM + n)) }
    fn high_half(&mut self, n: u8) { self.o(Op::Rget(XMM + 16 + n)) }
    fn clear_high(&mut self, n: u8) { self.vk([0; 16]); self.o(Op::Rset(XMM + 16 + n)) }
    /// The 256-bit operand as two locals.
    fn both(&mut self, i: &Insn) -> (Tmp, Tmp) {
        match i.mem {
            Some(_) => { let e = self.ea(i); self.check(e, 32, false); self.vload(e); let a = self.v128(); self.vload(Self::on(e, 16)); (a, self.v128()) }
            None => { self.low_half(i.rm); let a = self.v128(); self.high_half(i.rm); (a, self.v128()) }
        }
    }
    fn on(e: Ea, by: u32) -> Ea { Ea { off: e.off + by, ..e } }
    /// `bytes` of memory (zero-extended) or the lower half of a register.
    fn part(&mut self, i: &Insn, bytes: u32) -> Tmp {
        match i.mem {
            Some(_) => { let e = self.ea(i); self.check(e, bytes, false); self.at(e); self.o(Op::Ms(match bytes { 16 => 0, 8 => 93, 4 => 92, 2 => 8, _ => 7 }, 0, e.off)) }
            None => self.low_half(i.rm),
        }
        self.v128()
    }
    fn gpr_flags(&mut self, size: u8, r: Tmp, carry: impl FnOnce(&mut Low)) { self.o(Op::FlagsBegin); carry(self); self.flags_shift(size, r); self.o(Op::FlagsEnd) }

    pub fn vex(&mut self, i: &Insn) -> Flow {
        let p = if i.rep { 2 } else if i.repne { 3 } else if i.osize16 { 1 } else { 0 };
        let size = i.size; let ty = Self::ty(size); let imm = i.imm as u8;
        match (i.op, p) {
            // ---- general registers: BMI1 and BMI2 ----
            (0x2F2, 0) => { let b = self.rm_value(i, size); self.reg(i.v, size); self.k(-1, size); self.a(w::XOR, size); self.get(b); self.a(w::AND, size); let r = self.keep(ty); self.get(r); self.write(i.reg, size, 1); self.flags_logic(size, r) }
            (0x2F3, 0) => {   // BLSR BLSMSK BLSI
                let a = self.rm_value(i, size);
                match i.ext() { 1 => { self.get(a); self.k(1, size); self.a(w::SUB, size); self.get(a); self.a(w::AND, size) } 2 => { self.get(a); self.k(1, size); self.a(w::SUB, size); self.get(a); self.a(w::XOR, size) } 3 => { self.k(0, size); self.get(a); self.a(w::SUB, size); self.get(a); self.a(w::AND, size) } _ => return self.unknown() }
                let r = self.keep(ty); self.get(r); self.write(i.v, size, 1);
                let not = i.ext() == 3;
                self.gpr_flags(size, r, |l| { l.get(a); l.a(w::EQZ, size); if not { l.b(w::EQZ) } });
            }
            (0x2F5, 0) => {   // BZHI
                let a = self.rm_value(i, size); self.reg(i.v, 4); self.i32(255); self.b(w::AND); let n = self.keep(Ty::I32); let bits = size as i32 * 8;
                self.k(1, size); self.get(n); if size == 8 { self.b(w::EXT_U) } self.a(w::SHL, size); self.k(1, size); self.a(w::SUB, size); self.get(a); self.a(w::AND, size); let cut = self.keep(ty);
                self.get(cut); self.get(a); self.get(n); self.i32(bits); self.b(w::LT_U); self.b(w::SELECT); let r = self.keep(ty); self.get(r); self.write(i.reg, size, 1);
                self.gpr_flags(size, r, |l| { l.get(n); l.i32(bits); l.b(w::GE_U) });
            }
            (0x2F5, 2 | 3) => {   // PEXT PDEP, bit by bit in the mask
                let m = self.rm_value(i, size); self.reg(i.v, size); self.to64(size); let v = self.keep(Ty::I64); self.get(m); self.to64(size); let m = self.keep(Ty::I64);
                self.o(Op::Cpu); self.get(v); self.o(Op::M(w::STORE64, 3, crate::lower::SCRATCH)); self.o(Op::Cpu); self.get(m); self.o(Op::M(w::STORE64, 3, crate::lower::SCRATCH + 8));
                self.o(Op::Cpu); self.i32(0); self.i32(0x2F5 | (p as i32) << 16); self.o(Op::Call(helper::MISC)); self.b(w::DROP);
                self.cpu_load(w::LOAD64, crate::lower::SCRATCH); if size != 8 { self.b(w::WRAP) } self.write(i.reg, size, 1);
            }
            (0x2F6, 3) => {   // MULX
                let b = self.rm_value(i, size); self.reg(2, size); let a = self.keep(ty);
                if size == 8 { self.get(a); self.get(b); self.a(w::MUL, 8); let lo = self.keep(ty); self.get(a); self.get(b); self.o(Op::Call(helper::MULHU)); let hi = self.keep(ty); self.get(lo); self.write(i.v, 8, 1); self.get(hi); self.write(i.reg, 8, 1) }
                else { self.get(a); self.b(w::EXT_U); self.get(b); self.b(w::EXT_U); self.a(w::MUL, 8); let r = self.keep(Ty::I64); self.get(r); self.b(w::WRAP); self.write(i.v, 4, 1); self.get(r); self.i64(32); self.a(w::SHR_U, 8); self.b(w::WRAP); self.write(i.reg, 4, 1) }
            }
            (0x2F7, 0) => {   // BEXTR
                let a = self.rm_value(i, size); self.reg(i.v, 4); let c = self.keep(Ty::I32);
                self.get(a); self.to64(size); self.get(c); self.i32(255); self.b(w::AND); let from = self.keep(Ty::I32); let a64 = self.keep(Ty::I64);
                self.get(a64); self.get(from); self.b(w::EXT_U); self.a(w::SHR_U, 8); self.i64(0); self.get(from); self.i32(64); self.b(w::LT_U); self.b(w::SELECT); let v = self.keep(Ty::I64);
                self.get(c); self.i32(8); self.b(w::SHR_U); self.i32(255); self.b(w::AND); let len = self.keep(Ty::I32);
                self.get(v); self.i64(1); self.get(len); self.b(w::EXT_U); self.a(w::SHL, 8); self.i64(1); self.a(w::SUB, 8); self.a(w::AND, 8); self.get(v); self.get(len); self.i32(64); self.b(w::LT_U); self.b(w::SELECT);
                if size != 8 { self.b(w::WRAP) } let r = self.keep(ty); self.get(r); self.write(i.reg, size, 1);
                self.flags_logic(size, r);
            }
            (0x2F7, _) => { let a = self.rm_value(i, size); self.get(a); self.reg(i.v, size); self.a(match p { 1 => w::SHL, 2 => w::SHR_S, _ => w::SHR_U }, size); self.write(i.reg, size, 1) }
            (0x3F0, 3) => { let a = self.rm_value(i, size); self.get(a); self.k(imm as i64, size); self.a(w::ROTR, size); self.write(i.reg, size, 1) }

            // ---- between the halves ----
            (0x177, 0) => for n in 0..if self.m64 { 16 } else { 8 } { if i.wide { self.vk([0; 16]); self.o(Op::Rset(XMM + n)) } self.clear_high(n) },
            (0x218 | 0x219 | 0x21A | 0x258 | 0x259 | 0x25A | 0x278 | 0x279, 1) => {   // broadcasts
                let bytes = match i.op { 0x218 | 0x258 => 4, 0x219 | 0x259 => 8, 0x278 => 1, 0x279 => 2, _ => 16 };
                let v = self.part(i, bytes); self.get(v);
                match bytes { 4 => { self.get(v); self.lanes32([0; 4]) } 8 => { self.get(v); self.lanes64([0; 2]) } 2 => { self.get(v); self.lanes16([0; 8]) } 1 => { self.get(v); self.o(Op::Shuffle([0; 16])) } _ => {} }
                let v = self.v128(); self.get(v); self.setx(i.reg); if i.wide { self.get(v); self.o(Op::Rset(XMM + 16 + i.reg)) } else { self.clear_high(i.reg) }
            }
            (0x306 | 0x346, 1) => {   // VPERM2F128 VPERM2I128
                let (c, d) = self.both(i); self.low_half(i.v); let a = self.v128(); self.high_half(i.v); let b = self.v128(); let from = [a, b, c, d];
                for (n, reg) in [(imm, XMM + i.reg), (imm >> 4, XMM + 16 + i.reg)] { if n & 8 != 0 { self.vk([0; 16]) } else { self.get(from[n as usize & 3]) } self.o(Op::Rset(reg)) }
            }
            (0x318 | 0x338, 1) => { let v = self.part(i, 16); self.low_half(i.v); let a = self.v128(); self.high_half(i.v); let b = self.v128(); self.get(if imm & 1 == 0 { v } else { a }); self.o(Op::Rset(XMM + i.reg)); self.get(if imm & 1 == 0 { b } else { v }); self.o(Op::Rset(XMM + 16 + i.reg)) }
            (0x319 | 0x339, 1) => {
                let half = (imm & 1) * 16;
                match i.mem { Some(_) => { let e = self.ea(i); self.check(e, 16, true); self.at(e); self.o(Op::Rget(XMM + half + i.reg)); self.vstore(e) } None => { self.o(Op::Rget(XMM + half + i.reg)); self.o(Op::Rset(XMM + i.rm)); self.clear_high(i.rm) } }
            }
            (0x300 | 0x301, 1) => {   // VPERMQ VPERMPD
                let (a, b) = self.both(i);
                for half in 0..2u8 { let (x, y) = (imm >> (4 * half) & 3, imm >> (4 * half + 2) & 3); self.get(a); self.get(b); self.lanes64([x, y]); }
                self.o(Op::Rset(XMM + 16 + i.reg)); self.o(Op::Rset(XMM + i.reg));
            }
            (0x236 | 0x216, 1) => {   // VPERMD VPERMPS: every lane from anywhere, through scratch memory
                let (a, b) = self.both(i); self.low_half(i.v); let x = self.v128(); self.high_half(i.v); let y = self.v128();
                let at = crate::lower::SCRATCH;
                for (n, v) in [a, b].iter().enumerate() { self.o(Op::Cpu); self.get(*v); self.o(Op::Ms(11, 4, at + 16 * n as u32)); }
                for (sel, half) in [(x, 0u8), (y, 16)] {
                    self.vk([0; 16]);
                    for lane in 0..4 { self.o(Op::Cpu); self.get(sel); self.sl(27, lane); self.i32(7); self.b(w::AND); self.i32(2); self.b(w::SHL); self.b(w::ADD); self.o(Op::M(w::LOAD, 2, at)); self.sl(28, lane); }
                    self.o(Op::Rset(XMM + half + i.reg));
                }
            }
            (0x220..=0x225 | 0x230..=0x235, 1) if i.wide => {   // VPMOVSX VPMOVZX to 256 bits
                let bytes = [16, 8, 4, 16, 8, 16][i.op as usize & 15]; let v = self.part(i, bytes); let u = if i.op >= 0x230 { 2 } else { 0 };
                let steps: &[u16] = match i.op & 15 { 0 => &[135], 1 => &[135, 167], 2 => &[135, 167, 199], 3 => &[167], 4 => &[167, 199], _ => &[199] };
                for half in 0..2u8 {
                    self.get(v); let last = steps.len() - 1;
                    for (n, st) in steps.iter().enumerate() { self.s(st + u + (n == last && half == 1) as u16) }
                    self.o(Op::Rset(XMM + 16 * half + i.reg));
                }
            }
            (0x15A, 0) | (0x1E6, 2) if i.wide => {   // four floats or integers to four doubles
                let v = self.part(i, 16); let conv = if i.op == 0x15A { 95 } else { 254 };
                self.get(v); self.get(v); self.lanes64([1, 1]); self.s(conv); self.get(v); self.s(conv); self.setx(i.reg); self.o(Op::Rset(XMM + 16 + i.reg));
            }
            (0x31D, 1) => {   // VCVTPS2PH
                let at = crate::lower::SCRATCH; let mut r = [self.tmp(Ty::I64); 2];
                for half in 0..=i.wide as u8 {
                    self.o(Op::Cpu); self.o(Op::Rget(XMM + 16 * half + i.reg)); self.o(Op::Ms(11, 0, at));
                    self.o(Op::Cpu); self.i32(0); self.i32(0x31D | (i.imm as u8 as i32) << 16); self.o(Op::Call(helper::MISC)); self.b(w::DROP);
                    self.cpu_load(w::LOAD64, at); r[half as usize] = self.keep(Ty::I64);
                }
                if i.mem.is_some() {
                    let e = self.ea(i); self.check(e, 8 << i.wide as u32, true); self.at(e); self.get(r[0]); self.store(e, 8);
                    if i.wide { let mut j = *i; if let Some(m) = &mut j.mem { m.disp += 8 } let e = self.ea(&j); self.at(e); self.get(r[1]); self.store(e, 8); }
                } else {
                    self.get(r[0]); self.s(18); if i.wide { self.get(r[1]) } else { self.i64(0) } self.sl(30, 1); self.o(Op::Rset(XMM + i.rm)); self.clear_high(i.rm);
                }
            }
            (0x15A, 1) | (0x1E6, 1 | 3) if i.wide => {
                let (a, b) = self.both(i);
                for v in [a, b] { if i.op == 0x15A { self.get(v); self.s(94) } else { self.packed_to_int(1, v, p == 3) } }
                self.lanes64([0, 2]); self.setx(i.reg); self.clear_high(i.reg);
            }
            (0x150, 0 | 1) | (0x1D7, 1) if i.wide => {   // the sign bits of both halves
                let (op, bits) = match (i.op, p) { (0x1D7, _) => (100, 16), (_, 0) => (164, 4), _ => (196, 2) };
                self.low_half(i.rm); self.s(op); self.high_half(i.rm); self.s(op); self.i32(bits); self.b(w::SHL); self.b(w::OR); self.write(i.reg, 4, 1);
            }
            (0x217 | 0x20E | 0x20F, 1) => {   // VPTEST VTESTPS VTESTPD
                let (a, b) = if i.wide { self.both(i) } else { let a = self.part(i, 16); self.vk([0; 16]); (a, self.v128()) };
                self.o(Op::FlagsBegin);
                for (andnot, shift) in [(false, ZF.trailing_zeros()), (true, 0)] {
                    for (v, half) in [(a, 0u8), (b, 16)] {
                        self.get(v); self.o(Op::Rget(XMM + half + i.reg)); self.s(if andnot { 79 } else { 78 });
                        match i.op { 0x20E => { self.vk32([1 << 31; 4]); self.s(78) } 0x20F => { self.vk64([1 << 63; 2]); self.s(78) } _ => {} }
                    }
                    self.s(80); self.s(83); self.b(w::EQZ); self.i32(shift as i32); self.b(w::SHL);
                }
                self.b(w::OR); self.o(Op::FlagsMerge { mask: ALL, cond: false }); self.o(Op::FlagsEnd);
            }
            (0x290..=0x293, 1) => self.gather(i),
            _ => return self.vex_halves(i, p),
        }
        let _ = (CF, OF, SF, cc::BITS, Val::I(0));
        Flow::Next
    }

    /// The instructions that treat each 128-bit half alone.
    fn vex_halves(&mut self, i: &Insn, p: u8) -> Flow {
        // a scalar instruction works on the lowest lane, whatever the length bit says
        let scalar = p >= 2 && matches!(i.op, 0x110 | 0x111 | 0x12A | 0x12C | 0x12D | 0x151..=0x153 | 0x158..=0x15A | 0x15C..=0x15F | 0x1C2) || matches!(i.op, 0x290..=0x2BF) && i.op & 15 >= 9 && i.op & 1 == 1 || matches!(i.op, 0x30A | 0x30B | 0x12E | 0x12F);
        let i = &Insn { wide: i.wide && !scalar, ..*i };
        self.whole = if i.wide { 32 } else { 16 };
        let mut flow = Flow::Next;
        // Registers: the upper half first, because a source that belongs to both halves may also be the destination.
        let both: &[u8] = if !i.wide { &[0] } else if i.mem.is_none() { &[1, 0] } else { &[0, 1] };
        for &half in both {
            self.half = half * 16;
            let mut j = *i;
            if half == 1 {
                if let Some(m) = &mut j.mem { m.disp = m.disp.wrapping_add(16) }
                self.whole = 16;
                // the immediates that have separate bits for the upper half
                match (i.op, p) { (0x30C, _) => j.imm >>= 4, (0x30D, _) | (0x1C6, 1) | (0x305, _) => j.imm = (i.imm as u8 >> 2) as i64, (0x302, _) => j.imm = (i.imm as u8 >> 4) as i64, (0x342, _) => j.imm = (i.imm as u8 >> 3) as i64, _ => {} }
            }
            flow = match self.vex_only(&j, p) { Some(f) => f, None => self.sse(&j) };
            if matches!(flow, Flow::Stop) { break; }
        }
        self.half = 0; self.whole = 16;
        // a 128-bit result clears the upper half
        let writes = !matches!(i.op, 0x111 | 0x113 | 0x117 | 0x129 | 0x12B | 0x12E | 0x12F | 0x17F | 0x1D6 | 0x1E7 | 0x1F7 | 0x150 | 0x1D7 | 0x1C5 | 0x12C | 0x12D | 0x314..=0x317 | 0x1AE | 0x31D | 0x22E | 0x22F | 0x28E) && !(i.op == 0x17E && p != 2);
        if !i.wide && !matches!(flow, Flow::Stop) {
            if writes { let n = if matches!(i.op, 0x171..=0x173) { i.v } else { i.reg }; self.clear_high(n) }
            else if matches!(i.op, 0x111 | 0x129 | 0x17F | 0x1D6) && i.mem.is_none() { self.clear_high(i.rm) }
        }
        flow
    }

    /// Per half: what SSE does not have.
    fn vex_only(&mut self, i: &Insn, p: u8) -> Option<Flow> {
        let imm = i.imm as u8;
        if p != 1 { return None; }
        match i.op {
            0x20C | 0x20D | 0x304 | 0x305 => {   // VPERMILPS VPERMILPD
                let wide = i.op & 1 == 1;
                if i.op >= 0x304 { let v = self.operand(i); self.get(v); self.get(v); if wide { self.lanes64([imm & 1, 2 + (imm >> 1 & 1)]) } else { self.lanes32([imm & 3, imm >> 2 & 3, imm >> 4 & 3, imm >> 6]) } }
                else {   // a byte shuffle made from the selector lanes
                    let c = self.operand(i); self.x(i.v);
                    self.get(c); if wide { self.i32(1); self.s(205); self.vk64([1; 2]) } else { self.vk32([3; 4]) } self.s(78); let q = self.v128();
                    if wide { self.get(q); self.get(q); self.lanes32([0, 0, 2, 2]); self.i32(3); self.s(171); self.vk64([0x0706050403020100; 2]) } else { self.get(q); self.i32(2); self.s(171); self.vk32([0x03020100; 4]) }
                    let base = self.v128(); let q = self.v128();
                    self.get(q); self.get(q); self.o(Op::Shuffle([0, 0, 0, 0, 4, 4, 4, 4, 8, 8, 8, 8, 12, 12, 12, 12])); self.get(base); self.s(110); self.s(14);
                }
                self.setx(i.reg);
            }
            0x302 => { let b = self.operand(i); self.x(i.v); self.get(b); self.lanes32([0, 1, 2, 3].map(|n| n + if imm >> n & 1 != 0 { 4 } else { 0 })); self.setx(i.reg) }
            0x34A..=0x34C => { let b = self.operand(i); let (shift, op) = [(31, 172), (63, 204), (7, 108)][i.op as usize - 0x34A]; self.get(b); self.x(i.v); self.x(imm >> 4); self.i32(shift); self.s(op); self.s(82); self.setx(i.reg) }
            0x245..=0x247 => {   // shifts with a count per lane
                let c = self.operand(i); self.x(i.v); let v = self.v128(); let wide = i.rex & 8 != 0;
                self.vk([0; 16]);
                for n in 0..if wide { 2 } else { 4 } {
                    let bits = if wide { 64 } else { 32 }; let size = if wide { 8 } else { 4 }; let ex = if wide { 29 } else { 27 };
                    self.get(c); self.sl(ex, n); let k = self.keep(Self::ty(size)); self.get(v); self.sl(ex, n);
                    if i.op == 0x246 { self.get(k); self.k(bits - 1, size); self.get(k); self.k(bits, size); self.a(w::LT_U, size); self.b(w::SELECT); self.a(w::SHR_S, size) }
                    else { self.get(k); self.a(if i.op == 0x245 { w::SHR_U } else { w::SHL }, size); self.k(0, size); self.get(k); self.k(bits, size); self.a(w::LT_U, size); self.b(w::SELECT) }
                    self.sl(ex + 1, n);
                }
                self.setx(i.reg);
            }
            0x22C | 0x22D | 0x22E | 0x22F | 0x28C | 0x28E => {   // masked loads and stores, lane by lane
                let store = matches!(i.op, 0x22E | 0x22F | 0x28E); let wide = i.op & 1 == 1 && i.op < 0x280 || i.op >= 0x280 && i.rex & 8 != 0;
                let e = self.ea(i); let (n, bytes) = if wide { (2, 8u32) } else { (4, 4) };
                self.x(i.v); let mask = self.v128(); if store { self.x(i.reg) } else { self.vk([0; 16]) } let v = self.v128();
                for lane in 0..n {
                    self.get(mask); self.sl(if wide { 29 } else { 27 }, lane); if wide { self.i64(63); self.a(w::SHR_U, 8); self.b(w::WRAP) } else { self.i32(31); self.b(w::SHR_U) }
                    self.o(Op::If(None));
                    let at = Self::on(e, bytes * lane as u32);
                    self.at_full(at); self.b(w::EXT_U); self.i32(2 * bytes as i32 + store as i32); self.o(Op::Call(helper::CHECK)); self.b(w::EQZ); self.stop_if(0);
                    self.at(at); self.get(v);
                    if store { self.o(Op::Msl(if wide { 91 } else { 90 }, 0, at.off, lane)) } else { self.o(Op::Msl(if wide { 87 } else { 86 }, 0, at.off, lane)); self.set(v) }
                    self.o(Op::End);
                }
                if !store { self.get(v); self.setx(i.reg) }
            }
            0x213 => {   // VCVTPH2PS: the source is half as wide
                let mut j = *i; if self.half != 0 { if let Some(m) = &mut j.mem { m.disp -= 8 } }
                match j.mem { Some(_) => { let e = self.ea(&j); self.check(e, 8, false); self.at(e); self.o(Op::Ms(93, 0, e.off)) } None => { self.low_half(i.rm); if self.half != 0 { self.low_half(i.rm); self.lanes64([1, 1]) } } }
                self.s(169); let h = self.v128();
                // exponent and mantissa move up; a multiplication by 2^112 corrects the exponent and makes subnormal values right
                self.get(h); self.vk32([0x7FFF; 4]); self.s(78); self.i32(13); self.s(171); let m = self.v128();
                self.get(m); self.vk32([0x77800000; 4]); self.s(230); let v = self.v128();
                self.get(m); self.vk32([0x7F800000; 4]); self.s(80); self.get(m); self.vk32([0x0F800000; 4]); self.s(59); self.vk32([0x00400000; 4]); self.s(78); self.s(80); self.get(v); self.get(m); self.vk32([0x0F7FFFFF; 4]); self.s(59); self.s(82);
                self.get(h); self.vk32([0x8000; 4]); self.s(78); self.i32(16); self.s(171); self.s(80); self.setx(i.reg);
            }
            0x296..=0x2BF if i.op & 15 >= 6 => return self.fused(i),
            _ => return None,
        }
        Some(Flow::Next)
    }
    /// The last operand, for this half.
    fn operand(&mut self, i: &Insn) -> Tmp { match i.mem { Some(_) => { let e = self.ea(i); self.check(e, self.whole, false); self.vload(e) } None => self.x(i.rm) } self.v128() }

    /// Fused multiply-add. WebAssembly has no such instruction; a helper does each lane exactly.
    fn fused(&mut self, i: &Insn) -> Option<Flow> {
        let wide = i.rex & 8 != 0; let kind = i.op & 15; let scalar = kind >= 9 && kind & 1 == 1; let order = i.op >> 4 & 3;   // 9x: 132, Ax: 213, Bx: 231
        let n = if scalar { 1 } else if wide { 2 } else { 4 };
        let c = if scalar && i.mem.is_some() { let e = self.ea(i); self.check(e, if wide { 8 } else { 4 }, false); self.at(e); self.o(Op::Ms(if wide { 93 } else { 92 }, 0, e.off)); self.v128() } else { self.operand(i) };
        self.x(i.reg); let a = self.v128(); self.x(i.v); let b = self.v128();
        let (x, y, z) = match order { 1 => (a, c, b), 2 => (b, a, c), _ => (b, c, a) };
        self.get(a);
        for lane in 0..n as u8 {
            // +: x * y + z; the variants change signs
            let (neg_mul, neg_add) = match kind { 6 => (false, lane & 1 == 0), 7 => (false, lane & 1 == 1), 8 | 9 => (false, false), 0xA | 0xB => (false, true), 0xC | 0xD => (true, false), _ => (true, true) };
            let at = crate::lower::SCRATCH;
            for (k, v) in [x, y, z].iter().enumerate() {
                self.o(Op::Cpu); self.get(*v); if wide { self.sl(33, lane) } else { self.sl(31, lane); self.b(0xBB) }
                self.o(Op::M(0x39, 3, at + 8 * k as u32));
            }
            self.o(Op::Cpu); self.i32(0); self.i32(0x298 | (wide as i32) << 16 | (neg_mul as i32) << 17 | (neg_add as i32) << 18); self.o(Op::Call(helper::MISC)); self.b(w::DROP);
            if wide { self.cpu_load(0x2B, at); self.sl(34, lane) } else { self.cpu_load(0x2A, at); self.sl(32, lane) }
        }
        self.setx(i.reg);
        Some(Flow::Next)
    }

    fn gather(&mut self, i: &Insn) {
        // the index register needs its SIB byte even without a base; lanes are loaded in order and each clears its part of the mask
        let m = i.mem.unwrap(); let index = m.index.unwrap_or(4); let wide_index = i.op & 1 == 1; let wide = i.rex & 8 != 0;
        let base = Insn { mem: Some(crate::decode::Mem { index: None, ..m }), ..*i }; let e = self.ea(&base); self.at_full(e); let at = self.keep(Ty::I32);
        let (size, lanes) = if wide { (8u8, 2u8) } else { (4, 4) }; let halves = 1 + i.wide as u8;
        let count = if wide || wide_index { 2 * halves } else { 4 * halves };
        for n in 0..count {
            let (vh, vl) = (n / lanes, n % lanes); let per = if wide_index { 2 } else { 4 }; let (ih, il) = (n / per, n % per);
            self.o(Op::Rget(XMM + 16 * vh + i.v)); self.sl(if wide { 29 } else { 27 }, vl); self.k(size as i64 * 8 - 1, size); self.a(w::SHR_U, size); if wide { self.b(w::WRAP) } let on = self.keep(Ty::I32);
            self.o(Op::Rget(XMM + 16 * ih + index)); self.sl(if wide_index { 29 } else { 27 }, il); if wide_index { self.b(w::WRAP) } self.i32(m.scale as i32); self.b(w::SHL); self.get(at); self.b(w::ADD); let a = self.keep(Ty::I32);
            self.get(on); self.o(Op::If(None)); self.get(a); self.b(w::EXT_U); self.i32(2 * size as i32); self.o(Op::Call(helper::CHECK)); self.b(w::EQZ); self.stop_if(0); self.o(Op::End);
            self.o(Op::Rget(XMM + 16 * vh + i.reg)); let old = self.v128(); let r = self.tmp(Ty::V128);
            self.get(on); self.o(Op::If(None)); self.get(a); self.get(old); self.o(Op::Msl(if wide { 87 } else { 86 }, 0, 0, vl)); self.set(r); self.o(Op::Else); self.get(old); self.set(r); self.o(Op::End);
            self.get(r); self.o(Op::Rset(XMM + 16 * vh + i.reg));
            self.o(Op::Rget(XMM + 16 * vh + i.v)); self.k(0, size); self.sl(if wide { 30 } else { 28 }, vl); self.o(Op::Rset(XMM + 16 * vh + i.v));
        }
        for half in 0..2 { self.vk([0; 16]); self.o(Op::Rset(XMM + 16 * half + i.v)); }
        if count * size < 16 { self.vk([0; 16]); self.low_half(i.reg); self.lanes64([2, 0]); self.setx(i.reg) }
        if count as u32 * size as u32 <= 16 { self.clear_high(i.reg) }
    }
}
