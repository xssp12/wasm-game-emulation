//! What each instruction does: integer instructions, control flow and the shared tools (operands, addresses, flags).
//! `sse.rs` and `fpu.rs` have the vector and x87 instructions.

use crate::decode::{Insn, Mem};
use crate::op::{cc, ctx, helper, status, Check, Op, Tmp, Ty, AF, ALL, CF, OF, PF, SF, ZF};

// WebAssembly opcodes. The i64 form of an i32 arithmetic instruction is WIDE further on, that of a comparison WIDE_CMP.
pub mod w {
    pub const DROP: u8 = 0x1A; pub const SELECT: u8 = 0x1B;
    pub const EQZ: u8 = 0x45; pub const EQ: u8 = 0x46; pub const NE: u8 = 0x47; pub const LT_S: u8 = 0x48; pub const LT_U: u8 = 0x49;
    pub const GT_U: u8 = 0x4B; pub const GT_S: u8 = 0x4A; pub const LE_S: u8 = 0x4C; pub const LE_U: u8 = 0x4D; pub const GE_S: u8 = 0x4E; pub const GE_U: u8 = 0x4F;
    pub const CLZ: u8 = 0x67; pub const CTZ: u8 = 0x68; pub const POPCNT: u8 = 0x69; pub const ADD: u8 = 0x6A; pub const SUB: u8 = 0x6B;
    pub const MUL: u8 = 0x6C; pub const DIV_S: u8 = 0x6D; pub const DIV_U: u8 = 0x6E; pub const REM_S: u8 = 0x6F; pub const REM_U: u8 = 0x70;
    pub const AND: u8 = 0x71; pub const OR: u8 = 0x72; pub const XOR: u8 = 0x73; pub const SHL: u8 = 0x74; pub const SHR_S: u8 = 0x75;
    pub const SHR_U: u8 = 0x76; pub const ROTL: u8 = 0x77; pub const ROTR: u8 = 0x78;
    pub const WIDE: u8 = 0x12; pub const WIDE_CMP: u8 = 0x0B;
    pub const WRAP: u8 = 0xA7; pub const EXT_S: u8 = 0xAC; pub const EXT_U: u8 = 0xAD;
    pub const EXT8: u8 = 0xC0; pub const EXT16: u8 = 0xC1; pub const EXT8_64: u8 = 0xC2; pub const EXT16_64: u8 = 0xC3; pub const EXT32_64: u8 = 0xC4;
    pub const LOAD: u8 = 0x28; pub const LOAD64: u8 = 0x29; pub const LOAD8U: u8 = 0x2D; pub const LOAD16U: u8 = 0x2F;
    pub const STORE: u8 = 0x36; pub const STORE64: u8 = 0x37; pub const STORE8: u8 = 0x3A; pub const STORE16: u8 = 0x3B;
}

/// A second operand: in a local, or known now.
#[derive(Clone, Copy, Debug)]
pub enum Val { T(Tmp), I(i64) }

/// An address that has been worked out: the local with its low 32 bits, a constant to add, and what the check needs to know.
#[derive(Clone, Copy, Debug)]
pub struct Ea { pub at: Option<Tmp>, pub off: u32, pub key: u32, pub eff: i64, pub base: Option<(Tmp, i64)> }

/// Where an instruction operand lives.
#[derive(Clone, Copy, Debug)]
pub enum Place { R(u8), M(Ea) }

/// What happens after the instruction.
#[derive(Clone, Copy, Debug)]
pub enum Flow {
    Next,
    Jump(u32),
    /// An i32 is on the stack: not zero = go to the address.
    Cond(u32),
    /// The return address is on the guest's stack already.
    Call(u32, Pushed),
    /// The target is in a local of the guest's word type.
    CallTo(Tmp, Pushed),
    JumpTo(Tmp),
    /// Where to, and how many bytes besides the return address the function takes off the stack.
    Return(Tmp, u32),
    /// The run stops here; the reason is in the status word.
    Stop,
}

/// A stretch of code with one set of value numbers: register r holds the value `base + r` at its beginning, and `end[r]` = (value number, offset) at its end.
#[derive(Clone, Copy, Debug)]
pub struct Part { pub base: u32, pub end: [(u32, i64); 16], pub after_call: bool }
/// A name for the value an address is relative to: value numbers of base and index (0: none), scale, segment.
pub type Sym = (u32, u32, u8, u8);

/// What a guest call needs: locals with the return address and with the stack pointer for the function that is called. This function's own
/// register keeps the value from before the call.
#[derive(Clone, Copy, Debug)]
pub struct Pushed { pub back: Tmp, pub sp: Tmp }

pub struct Low {
    pub m64: bool,
    /// One instruction alone (`region::Limits::single`).
    pub single: bool,
    /// The next instruction is done as a part of the one before.
    pub inside: bool,
    pub ops: Vec<Op>,
    used: [u16; 5],
    pub most: [u16; 5],
    /// Per general register: a number for its value, and an offset to it. Two registers with the same number differ by the offsets.
    sym: [(u32, i64); 16],
    next_sym: u32,
    keys: Vec<((u32, u32, u8, u8), u32)>,
    /// What is known of the registers' values, for `checks.rs`: a new part begins with every block and behind every guest call.
    pub parts: Vec<Part>,
    /// For 256-bit instructions: 0 or 16 (the lower or the upper half is worked on), and the bytes of a full memory operand.
    pub half: u8,
    pub whole: u32,
}

impl Low {
    pub fn new(m64: bool) -> Low {
        let mut l = Low { m64, single: false, inside: false, ops: Vec::new(), used: [0; 5], most: [0; 5], sym: [(0, 0); 16], next_sym: 1, keys: Vec::new(), parts: Vec::new(), half: 0, whole: 16 };
        l.start_block();
        l
    }
    pub fn start_block(&mut self) { self.parts.clear(); self.new_part(false) }
    fn new_part(&mut self, after_call: bool) {
        self.parts.push(Part { base: self.next_sym, end: [(0, 0); 16], after_call });
        for r in 0..16 { self.sym[r] = (self.next_sym, 0); self.next_sym += 1; }
        self.keys.clear();
    }
    /// Behind a guest call or a system call: every register may have changed.
    pub fn next_part(&mut self, after_call: bool) { self.end_part(); self.new_part(after_call) }
    pub fn end_part(&mut self) { let end = self.sym; if let Some(p) = self.parts.last_mut() { p.end = end } }
    // ---- small tools ----
    pub fn word(&self) -> Ty { if self.m64 { Ty::I64 } else { Ty::I32 } }
    pub fn wsize(&self) -> u8 { if self.m64 { 8 } else { 4 } }
    pub fn tmp(&mut self, ty: Ty) -> Tmp {
        let n = &mut self.used[ty as usize]; let t = Tmp(ty, *n); *n += 1;
        if *n > self.most[ty as usize] { self.most[ty as usize] = *n; }
        t
    }
    pub fn ty(size: u8) -> Ty { if size == 8 { Ty::I64 } else { Ty::I32 } }
    pub fn o(&mut self, op: Op) { self.ops.push(op) }
    pub fn b(&mut self, byte: u8) { self.ops.push(Op::B(byte)) }
    pub fn i32(&mut self, v: i32) { self.ops.push(Op::I32(v)) }
    pub fn i64(&mut self, v: i64) { self.ops.push(Op::I64(v)) }
    pub fn get(&mut self, t: Tmp) { self.ops.push(Op::Get(t)) }
    pub fn set(&mut self, t: Tmp) { self.ops.push(Op::Set(t)) }
    /// Takes the top of the stack into a new local.
    pub fn keep(&mut self, ty: Ty) -> Tmp { let t = self.tmp(ty); self.set(t); t }
    /// An arithmetic instruction in the width of `size`.
    pub fn a(&mut self, op: u8, size: u8) { self.b(if size == 8 { op + if op < w::CLZ { w::WIDE_CMP } else { w::WIDE } } else { op }) }
    /// A constant in the width of `size`.
    pub fn k(&mut self, v: i64, size: u8) { if size == 8 { self.i64(v) } else { self.i32(v as i32) } }
    pub fn push(&mut self, v: Val, size: u8) { match v { Val::T(t) => self.get(t), Val::I(v) => self.k(v, size) } }
    /// Clears the bits above an 8-bit or 16-bit value.
    pub fn zx(&mut self, size: u8) { if size < 4 { self.i32(if size == 1 { 255 } else { 65535 }); self.b(w::AND) } }
    pub fn sx(&mut self, size: u8) { if size == 1 { self.b(w::EXT8) } else if size == 2 { self.b(w::EXT16) } }
    /// Pushes a value with its upper bits cleared.
    pub fn push_zx(&mut self, v: Val, size: u8) {
        match v { Val::I(v) => { let m = match size { 1 => v & 255, 2 => v & 65535, _ => v }; self.k(m, size) } Val::T(t) => { self.get(t); self.zx(size) } }
    }
    pub fn to64(&mut self, size: u8) { if size != 8 { self.b(w::EXT_U) } }
    fn bits(size: u8) -> i64 { size as i64 * 8 }

    // ---- registers ----
    /// Pushes a register: i64 for size 8, else i32 (bits above the size are not defined for sizes 1 and 2).
    pub fn reg(&mut self, r: u8, size: u8) {
        self.o(Op::Rget(r));
        if self.m64 && size != 8 { self.b(w::WRAP) }
    }
    /// The 8-bit registers: without a REX prefix numbers 4 to 7 are AH, CH, DH and BH.
    fn reg8(&mut self, r: u8, rex: u8) { if rex == 0 && r & !3 == 4 { self.reg(r - 4, 4); self.i32(8); self.b(w::SHR_U) } else { self.reg(r, 4) } }
    pub fn read(&mut self, r: u8, size: u8, rex: u8) { if size == 1 { self.reg8(r, rex) } else { self.reg(r, size) } }
    fn new_sym(&mut self, r: u8) { self.sym[r as usize] = (self.next_sym, 0); self.next_sym += 1; }
    /// Pops a value into a register. 32-bit writes clear the upper half; smaller ones keep the other bits.
    pub fn write(&mut self, r: u8, size: u8, rex: u8) {
        let word = self.wsize();
        let mut r = r;
        match size {
            8 => {}
            4 => { if self.m64 { self.b(w::EXT_U) } }
            _ => {
                let high = size == 1 && rex == 0 && r & !3 == 4;
                if high { r -= 4; }
                let mask = if size == 2 { 65535i64 } else { 255 };
                self.i32(mask as i32); self.b(w::AND);
                if high { self.i32(8); self.b(w::SHL) }
                if self.m64 { self.b(w::EXT_U) }
                self.o(Op::Rget(r));
                self.k(!(if high { mask << 8 } else { mask }), word); self.a(w::AND, word);
                self.a(w::OR, word);
            }
        }
        self.o(Op::Rset(r));
        self.new_sym(r);
    }
    /// After a full-width change of `r` to (register `from` as it was before) + delta.
    fn follows(&mut self, r: u8, was: (u32, i64), delta: i64) { self.sym[r as usize] = (was.0, was.1.wrapping_add(delta)); }

    // ---- memory ----
    fn key(&mut self, k: (u32, u32, u8, u8)) -> u32 {
        if let Some(&(_, n)) = self.keys.iter().find(|e| e.0 == k) { return n; }
        let n = self.keys.len() as u32 + 1;
        self.keys.push((k, n));
        n
    }
    /// Pushes the address of a memory operand in the guest's word type, without the segment base.
    pub fn lea(&mut self, i: &Insn, m: &Mem) {
        let word = self.wsize();
        let mut any = false;
        if let Some(b) = m.base { self.o(Op::Rget(b)); any = true; }
        if let Some(x) = m.index {
            self.o(Op::Rget(x));
            if m.scale > 0 { self.k(m.scale as i64, word); self.a(w::SHL, word) }
            if any { self.a(w::ADD, word) }
            any = true;
        }
        let disp = if m.rip { m.disp as i64 + i.next() as i64 } else { m.disp as i64 };
        if !any { self.k(disp, word) } else if disp != 0 { self.k(disp, word); self.a(w::ADD, word) }
        if self.m64 && i.asize == 4 { self.i64(0xFFFF_FFFF); self.a(w::AND, 8) }
        if i.asize == 2 { self.i32(0xFFFF); self.b(w::AND) }
    }
    /// Works out the address of the instruction's memory operand.
    pub fn ea(&mut self, i: &Insn) -> Ea { let m = i.mem.unwrap(); self.ea_of(i, &m) }
    pub fn ea_of(&mut self, i: &Insn, m: &Mem) -> Ea {
        let word = self.wsize();
        if m.base.is_none() && m.index.is_none() && m.seg == 0 {
            let at = if m.rip { m.disp as i64 + i.next() as i64 } else { m.disp as i64 };
            let at = if self.m64 && i.asize == 8 { at } else { at & 0xFFFF_FFFF };
            if (0..1 << 32).contains(&at) { return Ea { at: None, off: at as u32, key: 0, eff: at, base: None }; }
        }
        let seg = m.seg;
        let (key, eff);
        if self.m64 && i.asize == 4 || i.asize == 2 {
            self.lea(i, m);
            key = (self.next_sym, 0, 0, seg); self.next_sym += 1; eff = 0;
            if seg != 0 { self.segment(seg) }
            let base = self.keep(self.word());
            self.get(base); if self.m64 { self.b(w::WRAP) }
            let at = self.keep(Ty::I32);
            return Ea { at: Some(at), off: 0, key: self.key(key), eff, base: Some((base, 0)) };
        }
        // The register part goes into a local; the displacement is added where that is cheapest.
        let mut any = false;
        let (mut syms, mut sum) = ((0, 0), 0i64);
        if let Some(b) = m.base { self.o(Op::Rget(b)); any = true; let s = self.sym[b as usize]; syms.0 = s.0; sum = s.1; }
        if let Some(x) = m.index {
            self.o(Op::Rget(x));
            if m.scale > 0 { self.k(m.scale as i64, word); self.a(w::SHL, word) }
            if any { self.a(w::ADD, word) }
            any = true;
            let s = self.sym[x as usize]; syms.1 = s.0; sum = sum.wrapping_add(s.1 << m.scale);
        }
        if !any { self.k(0, word) }
        if seg != 0 { self.segment(seg) }
        let base = self.keep(self.word());
        let disp = if m.rip { m.disp as i64 + i.next() as i64 } else { m.disp as i64 };
        eff = sum.wrapping_add(disp);
        key = (syms.0, syms.1, m.scale, seg);
        self.get(base);
        if self.m64 { self.b(w::WRAP) }
        let small = (0..4096).contains(&disp);
        if !small { self.i32(disp as i32); self.b(w::ADD) }
        let at = self.keep(Ty::I32);
        Ea { at: Some(at), off: if small { disp as u32 } else { 0 }, key: self.key(key), eff, base: Some((base, sum)) }
    }
    /// Adds the base of FS or GS to the address on the stack.
    fn segment(&mut self, seg: u8) {
        self.o(Op::Cpu);
        let at = if seg == 1 { ctx::FS_BASE } else { ctx::GS_BASE };
        self.o(if self.m64 { Op::M(w::LOAD64, 3, at) } else { Op::M(w::LOAD, 2, at) });
        self.a(w::ADD, self.wsize());
    }
    /// [register + disp], for the stack and the string instructions.
    pub fn ea_reg(&mut self, i: &Insn, r: u8, disp: i32) -> Ea { let j = Insn { asize: self.wsize(), ..*i }; self.ea_of(&j, &Mem { base: Some(r), disp, ..Default::default() }) }
    /// The access has to be allowed before anything of the instruction becomes visible.
    pub fn check(&mut self, e: Ea, size: u32, write: bool) { let sym = if e.key == 0 { (0, 0, 0, 0) } else { self.keys[e.key as usize - 1].0 }; self.o(Op::Check(Check { key: e.key, sym, part: self.parts.len() as u32 - 1, lo: e.eff, size, write, base: e.base })) }
    /// Pushes the i32 address (the constant part goes into the access itself).
    pub fn at(&mut self, e: Ea) { match e.at { Some(t) => self.get(t), None => self.i32(0) } }
    /// Pushes the whole i32 address.
    pub fn at_full(&mut self, e: Ea) { self.at(e); if e.off != 0 { self.i32(e.off as i32); self.b(w::ADD) } }
    pub fn load(&mut self, e: Ea, size: u8) {
        self.at(e);
        self.o(Op::M(match size { 1 => w::LOAD8U, 2 => w::LOAD16U, 4 => w::LOAD, _ => w::LOAD64 }, 0, e.off));
    }
    /// The address is on the stack below the value.
    pub fn store(&mut self, e: Ea, size: u8) { self.o(Op::M(match size { 1 => w::STORE8, 2 => w::STORE16, 4 => w::STORE, _ => w::STORE64 }, 0, e.off)) }
    pub fn cpu_load(&mut self, op: u8, at: u32) { self.o(Op::Cpu); self.o(Op::M(op, 0, at)) }

    // ---- operands of an instruction ----
    pub fn place(&mut self, i: &Insn, size: u8, write: bool) -> Place {
        if i.mem.is_some() { let e = self.ea(i); self.check(e, size as u32, write); Place::M(e) } else { Place::R(i.rm) }
    }
    pub fn read_place(&mut self, i: &Insn, p: Place, size: u8) { match p { Place::R(r) => self.read(r, size, i.rex), Place::M(e) => self.load(e, size) } }
    /// Writes a local to a place.
    pub fn write_place(&mut self, i: &Insn, p: Place, size: u8, v: Tmp) {
        match p { Place::R(r) => { self.get(v); self.write(r, size, i.rex) } Place::M(e) => { self.at(e); self.get(v); self.store(e, size) } }
    }
    pub fn rm_value(&mut self, i: &Insn, size: u8) -> Tmp { let p = self.place(i, size, false); self.read_place(i, p, size); self.keep(Self::ty(size)) }
    pub fn reg_value(&mut self, i: &Insn, r: u8, size: u8) -> Tmp { self.read(r, size, i.rex); self.keep(Self::ty(size)) }

    // ---- flags ----
    fn log(size: u8) -> u8 { size.trailing_zeros() as u8 }
    fn flags2(&mut self, op: u8, size: u8, a: Val, b: Val) {
        self.o(Op::FlagsBegin);
        self.push_zx(a, size); self.o(Op::Operand(size));
        self.push_zx(b, size); self.o(Op::Operand(size));
        self.o(Op::Flags(op | Self::log(size)));
        self.o(Op::FlagsEnd);
    }
    pub fn flags_logic(&mut self, size: u8, r: Tmp) { self.flags2(cc::LOGIC, size, Val::T(r), Val::I(0)) }
    /// ZF, SF and PF from the result, the bits on the stack (i32, CF, OF and AF in their places) for the rest.
    pub fn flags_shift(&mut self, size: u8, r: Tmp) {
        let bits = self.keep(Ty::I32);
        self.push_zx(Val::T(r), size); self.to64(size);
        self.get(bits); self.b(w::EXT_U);
        self.o(Op::Flags(cc::SHIFT | Self::log(size)));
    }
    /// Pushes the highest bit of the value on the stack as 0 or 1.
    fn top_bit(&mut self, size: u8) {
        self.k(Self::bits(size) - 1, size); self.a(w::SHR_U, size);
        if size == 8 { self.b(w::WRAP) }
        if size < 4 { self.i32(1); self.b(w::AND) }
    }
    /// Pushes ZF, SF and PF of a result as flag bits.
    fn zsp(&mut self, size: u8, r: Tmp) {
        self.push_zx(Val::T(r), size); let r = self.keep(Self::ty(size));
        self.get(r); self.a(w::EQZ, size); self.i32(6); self.b(w::SHL);
        self.get(r); self.top_bit(size); self.i32(7); self.b(w::SHL); self.b(w::OR);
        self.get(r); if size == 8 { self.b(w::WRAP) } self.i32(255); self.b(w::AND); self.b(w::POPCNT); self.i32(1); self.b(w::AND); self.i32(1); self.b(w::XOR); self.i32(2); self.b(w::SHL); self.b(w::OR);
    }
    /// Stops at the start of this instruction when the i32 on the stack is not zero.
    pub fn stop_if(&mut self, why: i32) {
        self.o(Op::If(None));
        if why != 0 { self.o(Op::Cpu); self.i32(why); self.o(Op::M(w::STORE, 2, ctx::STATUS)); }
        self.o(Op::Deny);
        self.o(Op::End);
    }

    // ---- the stack ----
    fn push_word(&mut self, i: &Insn, v: Val, size: u8) {
        let e = self.ea_reg(i, 4, -(size as i32));
        self.check(e, size as u32, true);
        self.at(e); self.push(v, size); self.store(e, size);
        self.move_sp(-(size as i64));
    }
    fn push_return(&mut self, i: &Insn) -> Pushed {
        let (ty, size) = (self.word(), self.wsize());
        if self.single { self.push_word(i, Val::I(i.next() as i64), i.size); let t = self.tmp(ty); return Pushed { back: t, sp: t } }
        let e = self.ea_reg(i, 4, -(size as i32)); self.check(e, size as u32, true);
        let back = self.tmp(ty); self.at(e); self.k(i.next() as i64, size); self.o(Op::Tee(back)); self.store(e, size);
        let sp = if self.m64 { self.o(Op::Rget(4)); self.i64(-8); self.a(w::ADD, 8); self.keep(ty) } else { e.at.unwrap() };
        Pushed { back, sp }
    }
    pub fn move_sp(&mut self, delta: i64) {
        let word = self.wsize(); let was = self.sym[4];
        self.o(Op::Rget(4)); self.k(delta, word); self.a(w::ADD, word); self.o(Op::Rset(4)); self.follows(4, was, delta);
    }
    fn pop_word(&mut self, i: &Insn, size: u8, more: i64) -> Tmp {
        let e = self.ea_reg(i, 4, 0);
        self.check(e, size as u32, false);
        self.load(e, size); let v = self.keep(Self::ty(size));
        self.move_sp(size as i64 + more);
        v
    }

    // ---- arithmetic ----
    /// ADD OR ADC SBB AND SUB XOR CMP, in the order of their opcodes.
    fn alu(&mut self, i: &Insn, kind: u8, size: u8, dst: Place, src: Val) {
        let ty = Self::ty(size);
        if kind == 6 { if let (Place::R(d), Val::T(_), None) = (dst, src, i.mem) { if i.op & 6 == 2 || i.op & 6 == 0 { if i.reg == i.rm && size >= 4 {   // XOR r, r: zero
            self.k(0, size); let z = self.keep(ty); self.get(z); self.write(d, size, i.rex); self.flags_logic(size, z); return;
        } } } }
        let atomic = i.lock && kind != 7 && matches!(dst, Place::M(_));
        let carry = if kind == 2 || kind == 3 { self.o(Op::Cond(2)); Some(self.keep(Ty::I32)) } else { None };
        // one atomic step has to take the operand and the carry together
        let amount = match carry { Some(c) if atomic => { self.push(src, size); self.get(c); if size == 8 { self.b(w::EXT_U) } self.a(w::ADD, size); Val::T(self.keep(ty)) } _ => src };
        let a = if atomic { let Place::M(e) = dst else { unreachable!() }; self.atomic(e, size, match kind { 0 | 2 => 0, 3 | 5 => 1, 4 => 2, 1 => 3, _ => 4 }, amount) }
            else { self.read_place(i, dst, size); self.keep(ty) };
        self.get(a); self.push(src, size);
        self.a(match kind { 0 | 2 => w::ADD, 1 => w::OR, 4 => w::AND, 6 => w::XOR, _ => w::SUB }, size);
        if let Some(c) = carry { self.get(c); if size == 8 { self.b(w::EXT_U) } self.a(if kind == 2 { w::ADD } else { w::SUB }, size); }
        let r = self.keep(ty);
        if kind != 7 && !atomic {
            let was = if let Place::R(d) = dst { self.sym[d as usize] } else { (0, 0) };
            self.write_place(i, dst, size, r);
            if let (Place::R(d), Val::I(v), 0 | 5) = (dst, src, kind) { if size == self.wsize() { self.follows(d, was, if kind == 0 { v } else { -v }) } }
        }
        match kind {
            0 => self.flags2(cc::ADD, size, Val::T(a), src),
            5 | 7 => self.flags2(cc::SUB, size, Val::T(a), src),
            2 | 3 => {
                self.o(Op::FlagsBegin);
                // carry out of each bit: for a + b = r it is (a & b) | ((a | b) & ~r); for a - b = r (~a & b) | ((~a | b) & r)
                let b = { self.push(src, size); self.keep(ty) };
                let x = { self.get(a); if kind == 3 { self.k(-1, size); self.a(w::XOR, size) } self.keep(ty) };
                self.get(x); self.get(b); self.a(w::AND, size);
                self.get(x); self.get(b); self.a(w::OR, size);
                self.get(r); if kind == 2 { self.k(-1, size); self.a(w::XOR, size) }
                self.a(w::AND, size); self.a(w::OR, size); self.top_bit(size);
                self.get(a); self.get(r); self.a(w::XOR, size);
                self.get(a); self.get(b); self.a(w::XOR, size); if kind == 2 { self.k(-1, size); self.a(w::XOR, size) }
                self.a(w::AND, size); self.top_bit(size); self.i32(11); self.b(w::SHL); self.b(w::OR);
                self.get(a); self.get(b); self.a(w::XOR, size); self.get(r); self.a(w::XOR, size); if size == 8 { self.b(w::WRAP) } self.i32(AF as i32); self.b(w::AND); self.b(w::OR);
                self.flags_shift(size, r);
                self.o(Op::FlagsEnd);
            }
            _ => self.flags_logic(size, r),
        }
    }
    /// An atomic read-modify-write; the old value comes back in a local. A misaligned address cannot be done by one WebAssembly atomic
    /// instruction; it is then done in plain steps.
    fn atomic(&mut self, e: Ea, size: u8, kind: u8, v: Val) -> Tmp {
        let ty = Self::ty(size); let old = self.tmp(ty);
        self.at_full(e); let at = self.keep(Ty::I32);
        if size > 1 { self.get(at); self.i32(size as i32 - 1); self.b(w::AND); self.o(Op::If(None));
            self.get(at); self.i32(kind as i32 | (size as i32) << 8); self.push(v, size); if size < 8 { self.b(w::EXT_U) } self.i64(0); self.o(Op::Call(helper::SPLIT)); if size < 8 { self.b(w::WRAP) } self.set(old);
            self.o(Op::Else);
        }
        self.get(at); self.push(v, size);
        self.o(Op::A(0x1E + kind * 7 + match size { 4 => 0, 8 => 1, 1 => 2, _ => 3 }, Self::log(size))); self.set(old);
        if size > 1 { self.o(Op::End) }
        old
    }
    fn inc_dec(&mut self, i: &Insn, dec: bool, size: u8, dst: Place) {
        let ty = Self::ty(size);
        if let (true, Place::M(e)) = (i.lock, dst) {
            let a = self.atomic(e, size, dec as u8, Val::I(1));
            self.get(a); self.k(1, size); self.a(if dec { w::SUB } else { w::ADD }, size);
        } else {
            self.read_place(i, dst, size); self.k(if dec { -1 } else { 1 }, size); self.a(w::ADD, size);
        }
        let r = self.keep(ty);
        if !(i.lock && matches!(dst, Place::M(_))) {
            let was = if let Place::R(d) = dst { self.sym[d as usize] } else { (0, 0) };
            self.write_place(i, dst, size, r);
            if let Place::R(d) = dst { if size == self.wsize() { self.follows(d, was, if dec { -1 } else { 1 }) } }
        }
        self.o(Op::FlagsBegin);
        self.push_zx(Val::T(r), size); self.o(Op::Operand(size));
        self.o(Op::FlagsKeepCarry(if dec { cc::DEC } else { cc::INC } | Self::log(size)));
        self.o(Op::FlagsEnd);
    }
    /// ROL ROR RCL RCR SHL SHR SAL SAR, in the order of their /digits. `count` None: CL.
    fn shift(&mut self, i: &Insn, kind: u8, size: u8, dst: Place, count: Option<u8>) {
        let ty = Self::ty(size); let bits = Self::bits(size);
        let mask = if size == 8 { 63 } else { 31 };
        let n = match count {
            Some(c) => Val::I((c & mask) as i64),
            None => { self.reg(1, 4); self.i32(mask as i32); self.b(w::AND); if size == 8 { self.b(w::EXT_U) } Val::T(self.keep(ty)) }
        };
        self.read_place(i, dst, size);
        if size < 4 { if kind == 7 { self.sx(size) } else { self.zx(size) } }
        let a = self.keep(ty);
        if let Val::I(0) = n { if size == 4 { self.write_place(i, dst, size, a) } return; }
        let once = matches!(n, Val::I(_));
        match kind {
            4 | 6 | 5 | 7 => {
                let left = kind == 4 || kind == 6;
                self.get(a); self.push(n, size); self.a(if left { w::SHL } else if kind == 5 { w::SHR_U } else { w::SHR_S }, size);
                let r = self.keep(ty);
                self.write_place(i, dst, size, r);
                self.o(Op::FlagsBegin);
                // CF: the last bit shifted out; OF: did the sign change (defined for a count of 1)
                self.get(a);
                if left {
                    if size == 8 { self.k(64, 8); self.push(n, 8); self.a(w::SUB, 8); self.a(w::SHR_U, 8); self.b(w::WRAP) }
                    else { self.b(w::EXT_U); self.push(n, size); self.b(w::EXT_U); self.a(w::SHL, 8); self.i64(bits); self.a(w::SHR_U, 8); self.b(w::WRAP) }
                } else {
                    self.push(n, size); self.k(1, size); self.a(w::SUB, size); self.a(if kind == 7 { w::SHR_S } else { w::SHR_U }, size); if size == 8 { self.b(w::WRAP) }
                }
                self.i32(1); self.b(w::AND); let c = self.keep(Ty::I32);
                self.get(c);
                match kind { 5 => { self.get(a); self.top_bit(size) } 7 => self.i32(0), _ => { self.get(r); self.top_bit(size); self.get(c); self.b(w::XOR) } }
                self.i32(11); self.b(w::SHL); self.b(w::OR);
                if once { self.flags_shift(size, r) }
                else { self.zsp(size, r); self.b(w::OR); self.push(n, size); self.a(w::EQZ, size); self.b(w::EQZ); self.o(Op::FlagsMerge { mask: ALL, cond: true }) }
                self.o(Op::FlagsEnd);
            }
            0 | 1 => {
                if size >= 4 { self.get(a); self.push(n, size); self.a(if kind == 0 { w::ROTL } else { w::ROTR }, size) }
                else {
                    // the value twice, side by side, shifted by the count modulo the size
                    self.get(a); self.get(a); self.i32(bits as i32); self.b(w::SHL); self.b(w::OR);
                    self.push(n, size); self.i32(bits as i32 - 1); self.b(w::AND);
                    if kind == 0 { let m = self.keep(Ty::I32); self.i32(bits as i32); self.get(m); self.b(w::SUB) }
                    self.b(w::SHR_U); self.zx(size);
                }
                let r = self.keep(ty);
                self.write_place(i, dst, size, r);
                self.o(Op::FlagsBegin);
                if kind == 0 {
                    self.get(r); if size == 8 { self.b(w::WRAP) } self.i32(1); self.b(w::AND); let c = self.keep(Ty::I32);
                    self.get(c); self.get(c); self.get(r); self.top_bit(size); self.b(w::XOR); self.i32(11); self.b(w::SHL); self.b(w::OR);
                } else {
                    self.get(r); self.top_bit(size); let c = self.keep(Ty::I32);
                    self.get(c); self.get(c); self.get(r); self.k(bits - 2, size); self.a(w::SHR_U, size); if size == 8 { self.b(w::WRAP) } self.i32(1); self.b(w::AND);
                    self.b(w::XOR); self.i32(11); self.b(w::SHL); self.b(w::OR);
                }
                if !once { self.push(n, size); self.a(w::EQZ, size); self.b(w::EQZ) }
                self.o(Op::FlagsMerge { mask: CF | OF, cond: !once });
                self.o(Op::FlagsEnd);
            }
            _ => self.rotate_carry(i, kind == 2, size, dst, a, n),
        }
    }
    /// RCL and RCR: a rotation of size + 1 bits, with the carry flag as the highest one.
    fn rotate_carry(&mut self, i: &Insn, left: bool, size: u8, dst: Place, a: Tmp, n: Val) {
        let bits = Self::bits(size);
        self.o(Op::Cond(2)); self.b(w::EXT_U); let c = self.keep(Ty::I64);
        self.get(a); self.to64(size); let x = self.keep(Ty::I64);
        self.push(n, size); self.to64(size);
        if size < 4 { self.i64(bits + 1); self.a(w::REM_U, 8) }
        // a rotation to the right by n is one to the left by size + 1 - n
        if !left { let m = self.keep(Ty::I64); self.i64(bits + 1); self.get(m); self.a(w::SUB, 8); self.i64(bits + 1); self.a(w::REM_U, 8) }
        let m = self.keep(Ty::I64);
        // r = x << m | c << (m - 1) | x >> (bits + 1 - m); shifts by 64 or more must give 0
        self.get(x); self.get(m); self.a(w::SHL, 8); self.i64(0); self.get(m); self.i64(63); self.a(w::LE_U, 8); self.b(w::SELECT);
        self.get(c); self.get(m); self.i64(1); self.a(w::SUB, 8); self.a(w::SHL, 8); self.a(w::OR, 8);
        self.get(x); self.i64(bits + 1); self.get(m); self.a(w::SUB, 8); self.a(w::SHR_U, 8); self.i64(0); self.get(m); self.i64(1); self.a(w::GT_S, 8); self.b(w::SELECT); self.a(w::OR, 8);
        self.get(x); self.get(m); self.a(w::EQZ, 8); self.b(w::EQZ); self.b(w::SELECT);
        let r = self.keep(Ty::I64);
        // the new carry: bit (bits - m) of x
        self.get(x); self.i64(bits); self.get(m); self.a(w::SUB, 8); self.a(w::SHR_U, 8); self.i64(1); self.a(w::AND, 8);
        self.get(c); self.get(m); self.a(w::EQZ, 8); self.b(w::EQZ); self.b(w::SELECT); self.b(w::WRAP); let nc = self.keep(Ty::I32);
        self.get(r); if size != 8 { self.b(w::WRAP) } let r = self.keep(Self::ty(size));
        self.write_place(i, dst, size, r);
        self.o(Op::FlagsBegin);
        self.get(nc);
        if left { self.get(nc) } else { self.get(r); self.k(bits - 2, size); self.a(w::SHR_U, size); if size == 8 { self.b(w::WRAP) } self.i32(1); self.b(w::AND) }
        self.get(r); self.top_bit(size); self.b(w::XOR); self.i32(11); self.b(w::SHL); self.b(w::OR);
        self.push(n, size); self.a(w::EQZ, size); self.b(w::EQZ);
        self.o(Op::FlagsMerge { mask: CF | OF, cond: true });
        self.o(Op::FlagsEnd);
    }
    /// SHLD and SHRD.
    fn double_shift(&mut self, i: &Insn, left: bool, size: u8, count: Option<u8>) {
        let ty = Self::ty(size); let bits = Self::bits(size); let mask = if size == 8 { 63 } else { 31 };
        let dst = self.place(i, size, true);
        let n = match count { Some(c) => Val::I((c & mask) as i64), None => { self.reg(1, 4); self.i32(mask as i32); self.b(w::AND); self.b(w::EXT_U); Val::T(self.keep(Ty::I64)) } };
        self.read_place(i, dst, size); self.zx(size); let a = self.keep(ty);
        if let Val::I(0) = n { if size == 4 { self.write_place(i, dst, size, a) } return; }
        self.read(i.reg, size, i.rex); self.zx(size); let b = self.keep(ty);
        if size == 8 {
            let (one, two) = if left { (w::SHL, w::SHR_U) } else { (w::SHR_U, w::SHL) };
            self.get(a); self.push(n, 8); self.a(one, 8);
            self.get(b); self.i64(1); self.a(two, 8); self.i64(63); self.push(n, 8); self.a(w::SUB, 8); self.a(two, 8); self.a(w::OR, 8);
        } else {
            // both halves in one i64
            let (hi, lo) = if left { (a, b) } else { (b, a) };
            self.get(hi); self.b(w::EXT_U); self.i64(bits); self.a(w::SHL, 8); self.get(lo); self.b(w::EXT_U); self.a(w::OR, 8);
            self.push(n, 8); self.a(if left { w::SHL } else { w::SHR_U }, 8);
            if left { self.i64(bits); self.a(w::SHR_U, 8) }
            self.b(w::WRAP);
        }
        let r = self.keep(ty);
        self.write_place(i, dst, size, r);
        self.o(Op::FlagsBegin);
        self.get(a); self.to64(size);
        if left { self.i64(bits); self.push(n, 8); self.a(w::SUB, 8) } else { self.push(n, 8); self.i64(1); self.a(w::SUB, 8) }
        self.a(w::SHR_U, 8); self.b(w::WRAP); self.i32(1); self.b(w::AND);
        self.get(a); self.get(r); self.a(w::XOR, size); self.top_bit(size); self.i32(11); self.b(w::SHL); self.b(w::OR);
        if count.is_some() { self.flags_shift(size, r) }
        else { self.zsp(size, r); self.b(w::OR); self.push(n, 8); self.a(w::EQZ, 8); self.b(w::EQZ); self.o(Op::FlagsMerge { mask: ALL, cond: true }) }
        self.o(Op::FlagsEnd);
    }
    /// MUL and IMUL with one operand: the double-width product goes to rDX:rAX.
    fn mul_wide(&mut self, i: &Insn, signed: bool, size: u8) {
        let b = self.rm_value(i, size); self.reg(0, size); let a = self.keep(Self::ty(size));
        let ext = |l: &mut Low, t: Tmp| { l.get(t); if signed { l.sx(size) } else { l.zx(size) } };
        match size {
            1 => { ext(self, a); ext(self, b); self.b(w::MUL); let r = self.keep(Ty::I32); self.get(r); self.write(0, 2, 0);
                self.o(Op::FlagsBegin); self.get(r); if signed { self.b(w::EXT8) } else { self.i32(255); self.b(w::AND) } self.get(r); self.b(w::NE); self.mul_flags(1, r); self.o(Op::FlagsEnd); }
            2 => { ext(self, a); ext(self, b); self.b(w::MUL); let r = self.keep(Ty::I32); self.get(r); self.write(0, 2, 0); self.get(r); self.i32(16); self.b(w::SHR_U); self.write(2, 2, 0);
                self.o(Op::FlagsBegin); self.get(r); if signed { self.b(w::EXT16) } else { self.i32(65535); self.b(w::AND) } self.get(r); self.b(w::NE); self.mul_flags(2, r); self.o(Op::FlagsEnd); }
            4 => {
                let e = if signed { w::EXT_S } else { w::EXT_U };
                self.get(a); self.b(e); self.get(b); self.b(e); self.a(w::MUL, 8); let p = self.keep(Ty::I64);
                self.get(p); self.b(w::WRAP); let r = self.keep(Ty::I32); self.get(r); self.write(0, 4, 0);
                self.get(p); self.i64(32); self.a(w::SHR_U, 8); self.b(w::WRAP); self.write(2, 4, 0);
                self.o(Op::FlagsBegin); self.get(r); self.b(e); self.get(p); self.a(w::NE, 8); self.mul_flags(4, r); self.o(Op::FlagsEnd);
            }
            _ => {
                self.get(a); self.get(b); self.a(w::MUL, 8); let lo = self.keep(Ty::I64);
                self.get(a); self.get(b); self.o(Op::Call(if signed { helper::MULHS } else { helper::MULHU })); let hi = self.keep(Ty::I64);
                self.get(lo); self.write(0, 8, 0); self.get(hi); self.write(2, 8, 0);
                self.o(Op::FlagsBegin); self.get(hi); if signed { self.get(lo); self.i64(63); self.a(w::SHR_S, 8); } else { self.i64(0) } self.a(w::NE, 8); self.mul_flags(8, lo); self.o(Op::FlagsEnd);
            }
        }
    }
    /// The overflow (0 or 1) is on the stack: it is CF and OF.
    fn mul_flags(&mut self, size: u8, r: Tmp) { self.i32((CF | OF) as i32); self.b(w::MUL); self.flags_shift(size, r) }
    fn imul(&mut self, i: &Insn, size: u8, a: Tmp, b: Val) {
        let ty = Self::ty(size);
        match size {
            8 => {
                self.get(a); self.push(b, 8); self.a(w::MUL, 8); let r = self.keep(ty); self.get(r); self.write(i.reg, 8, i.rex);
                self.o(Op::FlagsBegin); self.get(a); self.push(b, 8); self.o(Op::Call(helper::MULHS)); self.get(r); self.i64(63); self.a(w::SHR_S, 8); self.a(w::NE, 8); self.mul_flags(8, r); self.o(Op::FlagsEnd);
            }
            4 => {
                self.get(a); self.push(b, 4); self.b(w::MUL); let r = self.keep(ty); self.get(r); self.write(i.reg, 4, i.rex);
                self.o(Op::FlagsBegin); self.get(a); self.b(w::EXT_S); self.push(b, 4); self.b(w::EXT_S); self.a(w::MUL, 8); self.get(r); self.b(w::EXT_S); self.a(w::NE, 8); self.mul_flags(4, r); self.o(Op::FlagsEnd);
            }
            _ => {
                self.get(a); self.b(w::EXT16); self.push(b, 2); self.b(w::EXT16); self.b(w::MUL); let r = self.keep(ty); self.get(r); self.write(i.reg, 2, i.rex);
                self.o(Op::FlagsBegin); self.get(r); self.b(w::EXT16); self.get(r); self.b(w::NE); self.mul_flags(2, r); self.o(Op::FlagsEnd);
            }
        }
    }
    /// DIV and IDIV: rDX:rAX by the operand; the quotient goes to rAX and the remainder to rDX.
    fn div(&mut self, i: &Insn, signed: bool, size: u8) {
        let d = self.rm_value(i, size);
        self.get(d); if size < 4 { self.zx(size) } self.a(w::EQZ, size); self.stop_if(status::DIVIDE);
        if size == 8 {
            // the usual case has the upper half empty (or the sign of the lower one)
            self.o(Op::Rget(0)); let lo = self.keep(Ty::I64); self.o(Op::Rget(2)); let hi = self.keep(Ty::I64);
            let (q, r) = (self.tmp(Ty::I64), self.tmp(Ty::I64));
            self.get(hi);
            if signed { self.get(lo); self.i64(63); self.a(w::SHR_S, 8); self.a(w::EQ, 8); self.get(d); self.i64(-1); self.a(w::NE, 8); self.b(w::AND) } else { self.a(w::EQZ, 8) }
            self.o(Op::If(None));
            self.get(lo); self.get(d); self.a(if signed { w::DIV_S } else { w::DIV_U }, 8); self.o(Op::Tee(q)); self.get(d); self.a(w::MUL, 8); self.set(r); self.get(lo); self.get(r); self.a(w::SUB, 8); self.set(r);
            self.o(Op::Else);
            self.o(Op::Cpu); self.get(lo); self.o(Op::M(w::STORE64, 3, SCRATCH)); self.o(Op::Cpu); self.get(hi); self.o(Op::M(w::STORE64, 3, SCRATCH + 8));
            self.o(Op::Cpu); self.get(d); self.i32(8); self.o(Op::Call(if signed { helper::DIVS } else { helper::DIVU })); self.set_i32_then_stop();
            self.cpu_load(w::LOAD64, SCRATCH); self.set(q); self.cpu_load(w::LOAD64, SCRATCH + 8); self.set(r);
            self.o(Op::End);
            self.get(q); self.write(0, 8, 0); self.get(r); self.write(2, 8, 0);
            return;
        }
        // the dividend fits in an i64
        match size {
            4 => { self.reg(2, 4); self.b(w::EXT_U); self.i64(32); self.a(w::SHL, 8); self.reg(0, 4); self.b(w::EXT_U); self.a(w::OR, 8) }
            2 => { self.reg(2, 4); self.i32(16); self.b(w::SHL); self.reg(0, 4); self.zx(2); self.b(w::OR); self.b(if signed { w::EXT_S } else { w::EXT_U }) }
            _ => { self.reg(0, 4); if signed { self.b(w::EXT16); self.b(w::EXT_S) } else { self.zx(2); self.b(w::EXT_U) } }
        }
        let n = self.keep(Ty::I64);
        self.get(d); if signed { self.sx(size); self.b(w::EXT_S) } else { self.zx(size); self.b(w::EXT_U) } let d = self.keep(Ty::I64);
        if signed && size == 4 { self.get(n); self.i64(i64::MIN); self.a(w::EQ, 8); self.get(d); self.i64(-1); self.a(w::EQ, 8); self.b(w::AND); self.stop_if(status::DIVIDE); }
        self.get(n); self.get(d); self.a(if signed { w::DIV_S } else { w::DIV_U }, 8); let q = self.keep(Ty::I64);
        // a quotient that does not fit is an error too
        self.get(q); self.get(q);
        if signed { self.b(match size { 4 => w::EXT32_64, 2 => w::EXT16_64, _ => w::EXT8_64 }) } else { self.i64(match size { 4 => 0xFFFF_FFFF, 2 => 0xFFFF, _ => 0xFF }); self.a(w::AND, 8) }
        self.a(w::NE, 8); self.stop_if(status::DIVIDE);
        self.get(n); self.get(q); self.get(d); self.a(w::MUL, 8); self.a(w::SUB, 8); let r = self.keep(Ty::I64);
        if size == 1 { self.get(q); self.i64(255); self.a(w::AND, 8); self.get(r); self.i64(8); self.a(w::SHL, 8); self.a(w::OR, 8); self.b(w::WRAP); self.write(0, 2, 0) }
        else { self.get(q); self.b(w::WRAP); self.write(0, size, 0); self.get(r); self.b(w::WRAP); self.write(2, size, 0) }
    }
    fn set_i32_then_stop(&mut self) { let t = self.keep(Ty::I32); self.get(t); self.stop_if(0) }

    // ---- string instructions ----
    /// Pushes +size or -size by the direction flag.
    fn step(&mut self, size: u8) { self.i32(size as i32); self.cpu_load(w::LOAD, ctx::DF); self.i32(size as i32 * 2); self.b(w::MUL); self.b(w::SUB); if self.m64 { self.b(w::EXT_S) } }
    fn advance(&mut self, r: u8, size: u8) { let word = self.wsize(); self.o(Op::Rget(r)); self.step(size); self.a(w::ADD, word); self.o(Op::Rset(r)); self.new_sym(r) }
    fn string(&mut self, i: &Insn) {
        let op = i.op as u8; let size = if op & 1 == 0 { 1 } else { i.size };
        let seg = i.mem.map_or(0, |m| m.seg);
        if i.rep || i.repne {
            self.o(Op::Flush);
            self.o(Op::Cpu);
            self.i32(op as i32 | (size as i32) << 8 | (i.repne as i32) << 16 | (i.asize as i32) << 20 | (seg as i32) << 24);
            self.o(Op::Call(helper::STRING)); self.set_i32_then_stop(); self.o(Op::Reload);
            for r in [0, 1, 6, 7] { self.new_sym(r) }
            return;
        }
        let ty = Self::ty(size);
        let (si, di) = (matches!(op & 0xFE, 0xA4 | 0xA6 | 0xAC), !matches!(op & 0xFE, 0xAC));
        let s = if si { let e = self.ea_reg(i, 6, 0); self.check(e, size as u32, false); Some(e) } else { None };
        let d = if di { let e = self.ea_reg(i, 7, 0); self.check(e, size as u32, matches!(op & 0xFE, 0xA4 | 0xAA)); Some(e) } else { None };
        match op & 0xFE {
            0xA4 => { let (s, d) = (s.unwrap(), d.unwrap()); self.at(d); self.load(s, size); self.store(d, size) }
            0xAA => { let d = d.unwrap(); self.at(d); self.reg(0, size); self.store(d, size) }
            0xAC => { self.load(s.unwrap(), size); self.write(0, size, 1) }
            0xA6 => { self.load(s.unwrap(), size); let a = self.keep(ty); self.load(d.unwrap(), size); let b = self.keep(ty); self.flags2(cc::SUB, size, Val::T(a), Val::T(b)) }
            _ => { self.reg(0, size); let a = self.keep(ty); self.load(d.unwrap(), size); let b = self.keep(ty); self.flags2(cc::SUB, size, Val::T(a), Val::T(b)) }
        }
        if si { self.advance(6, size) }
        if di { self.advance(7, size) }
    }
    /// Work that a helper does on the CPU block itself.
    pub fn outside(&mut self, i: &Insn, which: u8, op: i32, mem: Option<(u32, bool)>) {
        let e = mem.map(|(size, write)| { let e = self.ea(i); self.check(e, size, write); e });
        self.o(Op::Flush);
        self.o(Op::Cpu); match e { Some(e) => self.at_full(e), None => self.i32(0) } self.i32(op);
        self.o(Op::Call(which)); self.set_i32_then_stop(); self.o(Op::Reload);
        for r in 0..16 { self.new_sym(r) }
    }

    fn trap(&mut self, why: i32) -> Flow { self.i32(1); self.stop_if(why); Flow::Stop }

    /// One instruction.
    pub fn insn(&mut self, i: &Insn) -> Flow {
        if !self.inside { self.used = [0; 5]; self.o(Op::At(i.at)) }
        if i.vex { return self.vex(i); }
        let size = i.size; let word = self.wsize(); let op = i.op;
        let byte = |i: &Insn| if i.op & 1 == 0 { 1 } else { i.size };
        match op {
            0x000..=0x03F if op & 7 < 6 => {
                let kind = (op >> 3) as u8; let s = byte(i);
                match op & 7 {
                    0 | 1 => { let d = self.place(i, s, kind != 7); let v = self.reg_value(i, i.reg, s); self.alu(i, kind, s, d, Val::T(v)) }
                    2 | 3 => { let v = self.rm_value(i, s); self.alu(i, kind, s, Place::R(i.reg), Val::T(v)) }
                    _ => self.alu(&Insn { mem: None, rex: 1, ..*i }, kind, s, Place::R(0), Val::I(i.imm)),
                }
            }
            0x040..=0x04F if !self.m64 => self.inc_dec(i, op & 8 != 0, size, Place::R(op as u8 & 7)),
            0x050..=0x057 => { let r = op as u8 & 7 | (i.rex & 1) << 3; self.reg(r, size); let v = self.keep(Self::ty(size)); self.push_word(i, Val::T(v), size) }
            0x058..=0x05F => { let r = op as u8 & 7 | (i.rex & 1) << 3; let v = self.pop_word(i, size, 0); self.get(v); self.write(r, size, 1) }
            0x060 if !self.m64 => {   // PUSHA
                let sp = self.reg_value(i, 4, size);
                let e = self.ea_reg(i, 4, -(size as i32) * 8); self.check(e, size as u32 * 8, true);
                for r in 0..8u8 { let e = self.ea_reg(i, 4, -(size as i32) * (r as i32 + 1)); self.at(e); if r == 4 { self.get(sp) } else { self.reg(r, size) } self.store(e, size) }
                self.move_sp(-(size as i64) * 8);
            }
            0x061 if !self.m64 => {   // POPA
                let e = self.ea_reg(i, 4, 0); self.check(e, size as u32 * 8, false);
                let v: Vec<Tmp> = (0..8).map(|n| { let e = self.ea_reg(i, 4, n * size as i32); self.load(e, size); self.keep(Ty::I32) }).collect();
                for r in 0..8u8 { if r != 4 { self.get(v[7 - r as usize]); self.write(r, size, 1) } }
                self.move_sp(size as i64 * 8);
            }
            0x063 if self.m64 => { let v = self.rm_value(i, 4); self.get(v); if size == 8 { self.b(w::EXT_S) } self.write(i.reg, size, i.rex) }
            0x068 | 0x06A => self.push_word(i, Val::I(i.imm), size),
            0x069 | 0x06B => { let a = self.rm_value(i, size); self.imul(i, size, a, Val::I(i.imm)) }
            0x070..=0x07F | 0x180..=0x18F => { self.o(Op::Cond(op as u8 & 15)); return Flow::Cond(i.target()) }
            0x080..=0x083 => { let s = byte(i); let kind = i.ext(); let d = self.place(i, s, kind != 7); self.alu(&Insn { op: 4, ..*i }, kind, s, d, Val::I(i.imm)) }
            0x084 | 0x085 => { let s = byte(i); let a = self.rm_value(i, s); if i.mem.is_none() && i.reg == i.rm { self.flags_logic(s, a) } else { self.read(i.reg, s, i.rex); self.get(a); self.a(w::AND, s); let r = self.keep(Self::ty(s)); self.flags_logic(s, r) } }
            0x086 | 0x087 => {   // XCHG; with memory it is always atomic
                let s = byte(i); let p = self.place(i, s, true); let v = self.reg_value(i, i.reg, s);
                match p {
                    Place::M(e) => { let old = self.atomic(e, s, 5, Val::T(v)); self.get(old); self.write(i.reg, s, i.rex) }
                    Place::R(_) => { self.read_place(i, p, s); let o = self.keep(Self::ty(s)); self.write_place(i, p, s, v); self.get(o); self.write(i.reg, s, i.rex) }
                }
            }
            0x088 | 0x089 => {
                let s = byte(i); let p = self.place(i, s, true);
                let was = self.sym[i.reg as usize];
                match p { Place::M(e) => { self.at(e); self.read(i.reg, s, i.rex); self.store(e, s) } Place::R(r) => { self.read(i.reg, s, i.rex); self.write(r, s, i.rex); if s == word { self.follows(r, was, 0) } } }
            }
            0x08A | 0x08B => {
                let s = byte(i); let p = self.place(i, s, false); let was = self.sym[i.rm as usize];
                self.read_place(i, p, s); self.write(i.reg, s, i.rex);
                if s == word && i.mem.is_none() { self.follows(i.reg, was, 0) }
            }
            0x08C if i.reg & 7 < 6 => { let s = if i.mem.is_some() { 2 } else { size }; let p = self.place(i, s, true); self.selector(i.reg & 7); if s == 8 { self.b(w::EXT_U) } let v = self.keep(Self::ty(s)); self.write_place(i, p, s, v) }
            0x08D => {
                let Some(m) = i.mem else { return self.trap(status::TRAP) };
                self.lea(i, &m); if self.m64 && size != 8 { self.b(w::WRAP) }
                let was = m.base.map(|b| self.sym[b as usize]);
                self.write(i.reg, size, i.rex);
                if let (Some(was), None, true, true) = (was, m.index, size == word, i.asize == word) { self.follows(i.reg, was, m.disp as i64) }
            }
            0x08F => {   // POP r/m: a memory address with rSP uses the value after the pop
                let v = self.pop_peek(i, size);
                if i.mem.is_some() {
                    let mut m = i.mem.unwrap(); if m.base == Some(4) { m.disp += size as i32; }
                    let e = self.ea_of(i, &m); self.check(e, size as u32, true); self.at(e); self.get(v); self.store(e, size); self.move_sp(size as i64);
                } else { self.move_sp(size as i64); self.get(v); self.write(i.rm, size, i.rex) }
            }
            0x090..=0x097 => {
                let r = op as u8 & 7 | (i.rex & 1) << 3;
                if r != 0 { let (a, b) = (self.reg_value(&Insn { rex: 1, ..*i }, 0, size), self.reg_value(&Insn { rex: 1, ..*i }, r, size)); self.get(b); self.write(0, size, 1); self.get(a); self.write(r, size, 1) }
            }
            0x098 => match size { 8 => { self.reg(0, 4); self.b(w::EXT_S); self.write(0, 8, 0) } 4 => { self.reg(0, 4); self.b(w::EXT16); self.write(0, 4, 0) } _ => { self.reg(0, 4); self.b(w::EXT8); self.write(0, 2, 0) } },
            0x099 => match size { 8 => { self.o(Op::Rget(0)); self.i64(63); self.a(w::SHR_S, 8); self.write(2, 8, 0) } 4 => { self.reg(0, 4); self.i32(31); self.b(w::SHR_S); self.write(2, 4, 0) } _ => { self.reg(0, 4); self.b(w::EXT16); self.i32(15); self.b(w::SHR_S); self.write(2, 2, 0) } },
            0x09B => {}
            0x09C => {   // PUSHF: IF and the reserved bit read as set
                self.o(Op::FlagBits(true)); self.cpu_load(w::LOAD, ctx::DF); self.i32(10); self.b(w::SHL); self.b(w::OR); self.cpu_load(w::LOAD, ctx::FLAGS_KEPT); self.b(w::OR); self.i32(0x202); self.b(w::OR); if size == 8 { self.b(w::EXT_U) }
                let v = self.keep(Self::ty(size)); self.push_word(i, Val::T(v), size);
            }
            0x09D => {
                let v = self.pop_word(i, size, 0);
                self.get(v); if size == 8 { self.b(w::WRAP) } let f = self.keep(Ty::I32);
                self.o(Op::Cpu); self.get(f); self.i32(10); self.b(w::SHR_U); self.i32(1); self.b(w::AND); self.o(Op::M(w::STORE, 2, ctx::DF));
                self.o(Op::Cpu); self.get(f); if size == 2 { self.i32(0x4000); self.b(w::AND); self.cpu_load(w::LOAD, ctx::FLAGS_KEPT); self.i32(0x240000); self.b(w::AND); self.b(w::OR) } else { self.i32(0x244000); self.b(w::AND) } self.o(Op::M(w::STORE, 2, ctx::FLAGS_KEPT));
                self.o(Op::FlagsBegin); self.get(f); self.i32(ALL as i32); self.b(w::AND); self.o(Op::FlagsMerge { mask: ALL, cond: false }); self.o(Op::FlagsEnd);
            }
            0x09E => { self.o(Op::FlagsBegin); self.reg(0, 4); self.i32(8); self.b(w::SHR_U); self.i32((SF | ZF | AF | PF | CF) as i32); self.b(w::AND); self.o(Op::FlagsMerge { mask: SF | ZF | AF | PF | CF, cond: false }); self.o(Op::FlagsEnd) }
            0x09F => { self.o(Op::FlagBits(false)); self.i32((SF | ZF | AF | PF | CF) as i32); self.b(w::AND); self.i32(2); self.b(w::OR); self.write(4, 1, 0) }
            0x0A0..=0x0A3 => {
                let s = byte(i);
                let e = if self.m64 { self.moffs(i) } else { self.ea_of(i, &Mem { disp: i.imm as i32, seg: i.imm2 as u8, ..Default::default() }) };
                self.check(e, s as u32, op & 2 != 0);
                if op & 2 != 0 { self.at(e); self.reg(0, s); self.store(e, s) } else { self.load(e, s); self.write(0, s, 1) }
            }
            0x0A4..=0x0A7 | 0x0AA..=0x0AF => self.string(i),
            0x0A8 | 0x0A9 => { let s = byte(i); self.reg(0, s); self.k(i.imm, s); self.a(w::AND, s); let r = self.keep(Self::ty(s)); self.flags_logic(s, r) }
            0x0B0..=0x0B7 => { self.i32(i.imm as i32); self.write(op as u8 & 7 | (i.rex & 1) << 3, 1, i.rex) }
            0x0B8..=0x0BF => { self.k(i.imm, size); self.write(op as u8 & 7 | (i.rex & 1) << 3, size, 1) }
            0x0C0 | 0x0C1 => { let s = byte(i); let d = self.place(i, s, true); self.shift(i, i.ext(), s, d, Some(i.imm as u8)) }
            0x0D0 | 0x0D1 => { let s = byte(i); let d = self.place(i, s, true); self.shift(i, i.ext(), s, d, Some(1)) }
            0x0D2 | 0x0D3 => { let s = byte(i); let d = self.place(i, s, true); self.shift(i, i.ext(), s, d, None) }
            0x0C2 | 0x0C3 => { let v = self.pop_word(i, size, if op == 0x0C2 { i.imm } else { 0 }); return Flow::Return(v, if op == 0x0C2 { i.imm as u32 } else { 0 }) }
            0x0C6 | 0x0C7 if i.ext() == 0 => { let s = byte(i); let p = self.place(i, s, true); match p { Place::M(e) => { self.at(e); self.k(i.imm, s); self.store(e, s) } Place::R(r) => { self.k(i.imm, s); self.write(r, s, i.rex) } } }
            0x0C8 if i.imm2 & 31 == 0 => { self.reg(5, size); let v = self.keep(Self::ty(size)); self.push_word(i, Val::T(v), size); let was = self.sym[4]; self.o(Op::Rget(4)); self.o(Op::Rset(5)); self.follows(5, was, 0); if i.imm != 0 { self.move_sp(-i.imm) } }
            0x0C9 => {   // LEAVE
                let e = self.ea_reg(i, 5, 0); self.check(e, size as u32, false); self.load(e, size); let v = self.keep(Self::ty(size));
                let was = self.sym[5]; self.o(Op::Rget(5)); self.k(size as i64, word); self.a(w::ADD, word); self.o(Op::Rset(4)); self.follows(4, was, size as i64);
                self.get(v); self.write(5, size, 1);
            }
            0x0CC | 0x0F1 | 0x0F4 | 0x10B | 0x1FF | 0x1B9 => return self.trap(status::TRAP),
            0x0CD if i.imm as u8 == 0x80 => self.system_call(i),
            0x0CD => return self.trap(status::TRAP),
            0x105 if self.m64 => self.system_call(i),
            0x0E0..=0x0E3 => {   // LOOPNE LOOPE LOOP JrCXZ
                let s = i.asize;
                if op != 0x0E3 { self.reg(1, s); self.k(-1, s); self.a(w::ADD, s); let c = self.keep(Self::ty(s)); self.get(c); self.write(1, s, 1); self.get(c); self.a(w::EQZ, s); self.b(w::EQZ) } else { self.reg(1, s); self.a(w::EQZ, s) }
                if op < 0x0E2 { self.o(Op::Cond(if op == 0x0E0 { 5 } else { 4 })); self.b(w::AND) }
                return Flow::Cond(i.target());
            }
            0x0E8 => { let p = self.push_return(i); return Flow::Call(i.target(), p) }
            0x0E9 | 0x0EB => return Flow::Jump(i.target()),
            0x0F5 => { self.o(Op::FlagsBegin); self.o(Op::Cond(3)); self.o(Op::FlagsMerge { mask: CF, cond: false }); self.o(Op::FlagsEnd) }
            0x0F8 | 0x0F9 => { self.o(Op::FlagsBegin); self.i32((op & 1) as i32); self.o(Op::FlagsMerge { mask: CF, cond: false }); self.o(Op::FlagsEnd) }
            0x0FC | 0x0FD => { self.o(Op::Cpu); self.i32((op & 1) as i32); self.o(Op::M(w::STORE, 2, ctx::DF)) }
            0x0F6 | 0x0F7 => {
                let s = byte(i);
                match i.ext() {
                    0 | 1 => { let a = self.rm_value(i, s); self.get(a); self.k(i.imm, s); self.a(w::AND, s); let r = self.keep(Self::ty(s)); self.flags_logic(s, r) }
                    2 => { let d = self.place(i, s, true); if let (true, Place::M(e)) = (i.lock, d) { self.atomic(e, s, 4, Val::I(-1)); } else { self.read_place(i, d, s); self.k(-1, s); self.a(w::XOR, s); let r = self.keep(Self::ty(s)); self.write_place(i, d, s, r) } }
                    3 => { let d = self.place(i, s, true); self.read_place(i, d, s); let a = self.keep(Self::ty(s)); self.k(0, s); self.get(a); self.a(w::SUB, s); let r = self.keep(Self::ty(s)); self.write_place(i, d, s, r); self.flags2(cc::SUB, s, Val::I(0), Val::T(a)) }
                    4 => self.mul_wide(i, false, s), 5 => self.mul_wide(i, true, s),
                    6 => self.div(i, false, s), _ => self.div(i, true, s),
                }
            }
            0x0FE | 0x0FF => {
                let s = byte(i);
                match i.ext() {
                    0 | 1 => { let d = self.place(i, s, true); self.inc_dec(i, i.ext() == 1, s, d) }
                    2 if op == 0x0FF => { let v = self.rm_value(i, size); let p = self.push_return(i); return Flow::CallTo(v, p) }
                    4 if op == 0x0FF => { let v = self.rm_value(i, size); return Flow::JumpTo(v) }
                    6 if op == 0x0FF => { let v = self.rm_value(i, size); self.push_word(i, Val::T(v), size) }
                    _ => return self.trap(status::TRAP),
                }
            }
            0x0D7 => { self.o(Op::Rget(3)); self.o(Op::Rget(0)); self.k(255, word); self.a(w::AND, word); self.a(w::ADD, word); let t = self.keep(self.word()); let e = self.ea_tmp(t); self.check(e, 1, false); self.load(e, 1); self.write(0, 1, 1) }
            0x027 | 0x02F | 0x037 | 0x03F | 0x0D4 | 0x0D5 if !self.m64 => self.outside(i, helper::MISC, op as i32 | (i.imm as u8 as i32) << 16, None),
            0x006 | 0x00E | 0x016 | 0x01E | 0x1A0 | 0x1A8 => { self.selector(match op { 0x1A0 => 4, 0x1A8 => 5, _ => (op >> 3) as u8 & 3 }); if size == 8 { self.b(w::EXT_U) } let v = self.keep(Self::ty(size)); self.push_word(i, Val::T(v), size) }

            // ---- two-byte opcodes ----
            0x10D | 0x118..=0x11F => {}   // prefetches and the long NOPs
            0x131 | 0x1A2 => self.outside(i, helper::MISC, op as i32, None),
            0x101 if i.modrm == 0xF9 => { self.outside(i, helper::MISC, 0x203, None); }   // RDTSCP
            0x101 if i.modrm == 0xD0 => self.outside(i, helper::MISC, 0x201, None),   // XGETBV
            0x140..=0x14F => { let v = self.rm_value(i, size); self.get(v); self.reg(i.reg, size); self.o(Op::Cond(op as u8 & 15)); self.b(w::SELECT); self.write(i.reg, size, i.rex) }
            0x190..=0x19F => { let p = self.place(i, 1, true); self.o(Op::Cond(op as u8 & 15)); let v = self.keep(Ty::I32); self.write_place(i, p, 1, v) }
            0x1A3 | 0x1AB | 0x1B3 | 0x1BB => self.bit_test(i, (op >> 3) as u8 & 3, None),
            0x1BA if i.ext() >= 4 => self.bit_test(i, i.ext() & 3, Some(i.imm as u8)),
            0x1A4 => self.double_shift(i, true, size, Some(i.imm as u8)), 0x1A5 => self.double_shift(i, true, size, None),
            0x1AC => self.double_shift(i, false, size, Some(i.imm as u8)), 0x1AD => self.double_shift(i, false, size, None),
            0x1AF => { let b = self.rm_value(i, size); let a = self.reg_value(i, i.reg, size); self.imul(i, size, a, Val::T(b)) }
            0x1B0 | 0x1B1 => self.compare_exchange(i, byte(i)),
            0x1B6 | 0x1B7 | 0x1BE | 0x1BF => {
                let from = if op & 1 == 0 { 1 } else { 2 }; let v = self.rm_value(i, from); self.get(v);
                if op & 8 == 0 { self.zx(from); if size == 8 { self.b(w::EXT_U) } } else { self.sx(from); if size == 8 { self.b(w::EXT_S) } }
                self.write(i.reg, size, i.rex);
            }
            0x1B8 if i.rep => { let v = self.rm_value(i, size); self.push_zx(Val::T(v), size); self.a(w::POPCNT, size); let r = self.keep(Self::ty(size)); self.get(r); self.write(i.reg, size, i.rex); self.flags_logic_zero_only(size, v) }
            0x1BC | 0x1BD if i.rep => {   // TZCNT LZCNT
                let v = self.rm_value(i, size); self.push_zx(Val::T(v), size); let v = self.keep(Self::ty(size));
                self.get(v);
                if op == 0x1BC { if size == 2 { self.i32(0x10000); self.b(w::OR) } self.a(w::CTZ, size) } else { self.a(w::CLZ, size); if size == 2 { self.i32(16); self.b(w::SUB) } }
                let r = self.keep(Self::ty(size)); self.get(r); self.write(i.reg, size, i.rex);
                self.o(Op::FlagsBegin); self.get(r); self.a(w::EQZ, size); self.i32(6); self.b(w::SHL); self.get(v); self.a(w::EQZ, size); self.b(w::OR); self.o(Op::FlagsMerge { mask: ALL, cond: false }); self.o(Op::FlagsEnd);
            }
            0x1BC | 0x1BD => {   // BSF BSR
                let v = self.rm_value(i, size); self.push_zx(Val::T(v), size); let v = self.keep(Self::ty(size));
                self.get(v); self.a(if op == 0x1BC { w::CTZ } else { w::CLZ }, size); if op == 0x1BD { self.k(if size == 8 { 63 } else { 31 }, size); self.a(w::XOR, size) }
                // a zero operand leaves the register as it was, with its upper half
                if size == 4 && self.m64 { self.b(w::EXT_U); self.o(Op::Rget(i.reg)); self.get(v); self.b(w::SELECT); self.write(i.reg, 8, i.rex) }
                else { self.reg(i.reg, size); self.get(v); self.a(w::EQZ, size); self.b(w::EQZ); self.b(w::SELECT); self.write(i.reg, size, i.rex) }
                self.o(Op::FlagsBegin); self.get(v); self.a(w::EQZ, size); self.i32(6); self.b(w::SHL); self.o(Op::FlagsMerge { mask: ALL, cond: false }); self.o(Op::FlagsEnd);
            }
            0x1C0 | 0x1C1 => {   // XADD
                let s = byte(i); let p = self.place(i, s, true); let b = self.reg_value(i, i.reg, s); let ty = Self::ty(s);
                let a = if let (true, Place::M(e)) = (i.lock, p) { self.atomic(e, s, 0, Val::T(b)) } else {
                    self.read_place(i, p, s); let a = self.keep(ty); self.get(a); self.get(b); self.a(w::ADD, s); let r = self.keep(ty);
                    if let Place::R(_) = p { self.get(a); self.write(i.reg, s, i.rex) }
                    self.write_place(i, p, s, r); a
                };
                if let Place::M(_) = p { self.get(a); self.write(i.reg, s, i.rex) }
                self.flags2(cc::ADD, s, Val::T(a), Val::T(b));
            }
            0x1C3 => { let p = self.place(i, size, true); let Place::M(e) = p else { return self.trap(status::TRAP) }; self.at(e); self.reg(i.reg, size); self.store(e, size) }   // MOVNTI
            0x1C7 if i.ext() == 4 && i.mem.is_some() => self.state_image(i, 12),   // XSAVEC
            0x1C7 if i.ext() == 1 && i.mem.is_some() => { let n = if i.rex & 8 != 0 { 16 } else { 8 }; self.outside(i, helper::MISC, 0x1C7 | (n as i32) << 16, Some((n, true))) }
            0x1C8..=0x1CF => {   // BSWAP
                let r = op as u8 & 7 | (i.rex & 1) << 3; self.reg(r, size); let v = self.keep(Self::ty(size));
                if size == 8 {
                    let (m1, m2) = (0x00FF00FF00FF00FFu64 as i64, 0x0000FFFF0000FFFFu64 as i64);
                    self.get(v); self.i64(8); self.a(w::SHR_U, 8); self.i64(m1); self.a(w::AND, 8); self.get(v); self.i64(m1); self.a(w::AND, 8); self.i64(8); self.a(w::SHL, 8); self.a(w::OR, 8); let x = self.keep(Ty::I64);
                    self.get(x); self.i64(16); self.a(w::SHR_U, 8); self.i64(m2); self.a(w::AND, 8); self.get(x); self.i64(m2); self.a(w::AND, 8); self.i64(16); self.a(w::SHL, 8); self.a(w::OR, 8); self.i64(32); self.a(w::ROTL, 8);
                } else { self.get(v); self.i32(8); self.b(w::ROTL); self.i32(0x00FF00FF); self.b(w::AND); self.get(v); self.i32(8); self.b(w::ROTR); self.i32(0xFF00FF00u32 as i32); self.b(w::AND); self.b(w::OR) }
                self.write(r, size, 1);
            }
            0x2F0 | 0x2F1 if i.repne => {   // CRC32
                let from = if op == 0x2F0 { 1 } else { i.size }; let v = self.rm_value(i, from);
                self.o(Op::Cpu); self.reg(i.reg, 4); self.o(Op::M(w::STORE, 2, SCRATCH));
                self.o(Op::Cpu); self.get(v); if from != 8 { self.zx(from.min(4)); self.b(w::EXT_U) } self.o(Op::M(w::STORE64, 3, SCRATCH + 8));
                self.o(Op::Cpu); self.i32(0); self.i32(0x2F0 | (from as i32) << 16); self.o(Op::Call(helper::MISC)); self.b(w::DROP);
                self.cpu_load(w::LOAD, SCRATCH); self.write(i.reg, 4, i.rex);
            }
            0x2F0 | 0x2F1 if !i.repne => {   // MOVBE
                let p = self.place(i, size, op == 0x2F1); let Place::M(e) = p else { return self.trap(status::TRAP) };
                if op == 0x2F0 { self.load(e, size) } else { self.reg(i.reg, size) }
                let v = self.keep(Self::ty(size)); self.swap_bytes(v, size); let r = self.keep(Self::ty(size));
                if op == 0x2F0 { self.get(r); self.write(i.reg, size, i.rex) } else { self.at(e); self.get(r); self.store(e, size) }
            }
            0x0D8..=0x0DF => return self.fpu(i),
            _ => return self.sse(i),
        }
        Flow::Next
    }
    fn swap_bytes(&mut self, v: Tmp, size: u8) {
        for n in 0..size as i64 { self.get(v); self.k(n * 8, size); self.a(w::SHR_U, size); self.k(255, size); self.a(w::AND, size); self.k((size as i64 - 1 - n) * 8, size); self.a(w::SHL, size); if n > 0 { self.a(w::OR, size) } }
    }
    fn flags_logic_zero_only(&mut self, size: u8, v: Tmp) { self.o(Op::FlagsBegin); self.push_zx(Val::T(v), size); self.a(w::EQZ, size); self.i32(6); self.b(w::SHL); self.o(Op::FlagsMerge { mask: ALL, cond: false }); self.o(Op::FlagsEnd) }
    /// Pushes a segment register's selector; the kernel keeps them in the CPU block (ES CS SS DS GS FS).
    fn selector(&mut self, n: u8) { self.cpu_load(w::LOAD16U, 960 + [0, 2, 4, 6, 10, 8, 0, 0][n as usize & 7]) }
    pub fn ea_tmp(&mut self, t: Tmp) -> Ea {
        self.get(t); if self.m64 { self.b(w::WRAP) } let at = self.keep(Ty::I32);
        let k = (self.next_sym, 0, 0, 0); self.next_sym += 1;
        Ea { at: Some(at), off: 0, key: self.key(k), eff: 0, base: Some((t, 0)) }
    }
    fn moffs(&mut self, i: &Insn) -> Ea { self.i64(i.imm); if i.imm2 != 0 { self.segment(i.imm2 as u8) } let t = self.keep(Ty::I64); self.ea_tmp(t) }
    fn pop_peek(&mut self, i: &Insn, size: u8) -> Tmp { let e = self.ea_reg(i, 4, 0); self.check(e, size as u32, false); self.load(e, size); self.keep(Self::ty(size)) }
    /// The kernel reads and writes the registers in the CPU block. Usually the next instruction follows; after a signal or an exec it does not.
    fn system_call(&mut self, i: &Insn) {
        self.o(Op::Flush);
        self.o(Op::Cpu); self.i64(i.at as i64); self.o(Op::M(w::STORE64, 3, ctx::RIP));
        self.o(Op::Cpu); self.o(Op::Call(helper::SYSCALL)); self.o(Op::If(None)); self.i64(crate::op::STOP); self.o(Op::Return); self.o(Op::End);
        self.o(Op::Cpu); self.o(Op::M(w::LOAD64, 3, ctx::RIP)); let at = self.keep(Ty::I64);
        self.get(at); self.i64(i.at.wrapping_add(i.len as u32) as i64); self.a(w::NE, 8); self.o(Op::If(None)); self.get(at); self.o(Op::Return); self.o(Op::End);
        self.o(Op::Reload);
        self.next_part(false);
    }
    /// BT BTS BTR BTC. With a register bit number a memory operand reaches beyond its size.
    fn bit_test(&mut self, i: &Insn, kind: u8, imm: Option<u8>) {
        let size = i.size; let ty = Self::ty(size); let mask = Self::bits(size) - 1;
        let bit = match imm { Some(n) => Val::I(n as i64 & mask), None => Val::T(self.reg_value(i, i.reg, size)) };
        let p = match (i.mem, bit) {
            (Some(m), Val::T(b)) => {
                let word = self.wsize();
                self.lea(i, &m); if m.seg != 0 { self.segment(m.seg) }
                self.get(b); if size == 2 { self.b(w::EXT16) } if size != 8 && self.m64 { self.b(w::EXT_S) }
                self.k(Self::log(size) as i64 + 3, word); self.a(w::SHR_S, word); self.k(Self::log(size) as i64, word); self.a(w::SHL, word); self.a(w::ADD, word);
                let t = self.keep(self.word()); let e = self.ea_tmp(t); self.check(e, size as u32, kind != 0); Place::M(e)
            }
            _ => self.place(i, size, kind != 0),
        };
        self.k(1, size); match bit { Val::I(n) => self.k(n, size), Val::T(b) => { self.get(b); if size == 2 { self.i32(15); self.b(w::AND) } } } self.a(w::SHL, size); let m = self.keep(ty);
        let a = if let (true, Place::M(e), 1..=3) = (i.lock, p, kind) {
            let v = if kind == 2 { self.get(m); self.k(-1, size); self.a(w::XOR, size); self.keep(ty) } else { m };
            self.atomic(e, size, [0, 3, 2, 4][kind as usize], Val::T(v))
        } else {
            self.read_place(i, p, size); let a = self.keep(ty);
            if kind != 0 {
                self.get(a); self.get(m);
                match kind { 1 => self.a(w::OR, size), 2 => { self.k(-1, size); self.a(w::XOR, size); self.a(w::AND, size) } _ => self.a(w::XOR, size) }
                let r = self.keep(ty); self.write_place(i, p, size, r);
            }
            a
        };
        self.o(Op::FlagsBegin);
        self.get(a); match bit { Val::I(n) => self.k(n, size), Val::T(b) => { self.get(b); if size == 2 { self.i32(15); self.b(w::AND) } } } self.a(w::SHR_U, size); if size == 8 { self.b(w::WRAP) } self.i32(1); self.b(w::AND);
        self.o(Op::FlagsMerge { mask: CF, cond: false });
        self.o(Op::FlagsEnd);
    }
    fn compare_exchange(&mut self, i: &Insn, size: u8) {
        let ty = Self::ty(size); let p = self.place(i, size, true);
        let new = self.reg_value(i, i.reg, size); self.reg(0, size); self.zx(size); let want = self.keep(ty);
        let old = self.tmp(ty);
        match p {
            Place::M(e) if i.lock => {
                self.at_full(e); let at = self.keep(Ty::I32);
                if size > 1 { self.get(at); self.i32(size as i32 - 1); self.b(w::AND); self.o(Op::If(None));
                    self.get(at); self.i32(6 | (size as i32) << 8); self.get(new); if size < 8 { self.b(w::EXT_U) } self.get(want); if size < 8 { self.b(w::EXT_U) } self.o(Op::Call(helper::SPLIT)); if size < 8 { self.b(w::WRAP) } self.set(old);
                    self.o(Op::Else); }
                self.get(at); self.get(want); self.get(new); self.zx(size); self.o(Op::A(0x48 + match size { 4 => 0, 8 => 1, 1 => 2, _ => 3 }, Self::log(size))); self.set(old);
                if size > 1 { self.o(Op::End) }
            }
            _ => {
                self.read_place(i, p, size); self.zx(size); self.set(old);
                if let (Place::R(r), 4, true) = (p, size, self.m64) {   // not equal: not even the upper half changes
                    self.get(new); self.b(w::EXT_U); self.o(Op::Rget(r)); self.get(old); self.get(want); self.b(w::EQ); self.b(w::SELECT); self.write(r, 8, 0);
                } else {
                self.get(new); self.get(old); self.get(old); self.get(want); self.a(w::EQ, size); self.b(w::SELECT); let v = self.keep(ty);
                self.write_place(i, p, size, v);
                }
            }
        }
        // rAX gets the old value; when it is equal nothing changes, not even the upper half of RAX
        if size == 4 && self.m64 { self.get(old); self.b(w::EXT_U); self.o(Op::Rget(0)); self.get(old); self.get(want); self.b(w::NE); self.b(w::SELECT); self.write(0, 8, 0) }
        else if let (Place::R(0), false) = (p, i.mem.is_some()) { self.get(new); self.get(old); self.get(old); self.get(want); self.a(w::EQ, size); self.b(w::SELECT); self.write(0, size, 1) }
        else { self.get(old); self.write(0, size, 1) }
        self.flags2(cc::SUB, size, Val::T(want), Val::T(old));
    }
}
/// Cells in the CPU block that a helper and its caller use for more than one value.
pub const SCRATCH: u32 = 3104;
