//! With the whole region in view: which registers have to be loaded and stored where, which flags anybody reads, which checks can be
//! joined; then the control flow as nested WebAssembly blocks and loops, and the finished module.

use crate::op::{cc, ctx, helper, kept, more_at, status, Back, Check, Op, Reg, Tmp, Ty, AF, ALL, CF, OF, PF, JUMP, RETRY, OF_REGISTER, REGS, SF, STOP, UNUSUAL, ZF};
use crate::region::{Edge, Region, Term, MAX_DEPTH};
use crate::lower::w;
use std::collections::HashMap;

pub struct Config {
    pub m64: bool,
    /// Address of the page table: one byte per 4 KiB page. Bits: 0 readable, 1 writable, 4 and 5 the same for this page and the next one.
    pub pages: u32,
    /// One instruction with exact checks (after a refusal that may have been too strict).
    pub careful: bool,
}
pub const READ_TWO: i32 = 16;
pub const WRITE_TWO: i32 = 32;
/// How many times loops of one region may go round before it enters itself anew, so that the browser can switch to its optimised code and
/// the kernel gets its turn.
const LOOP_BUDGET: i32 = 60_000;

// ---- fewer copies ----
/// The lowering puts every value into a local of its own. Where that is only a copy of a register or of another local, or the value is used
/// once and at once, the local goes away. Scratch locals live inside one guest instruction.
fn tidy(ops: &mut [Op]) {
    let mut from = 0;
    while from < ops.len() {
        let mut to = from + 1; while to < ops.len() && !matches!(ops[to], Op::At(_)) { to += 1 }
        for _ in 0..2 { tidy_one(&mut ops[from..to]) }
        from = to;
    }
}
fn shorten(ops: &mut Vec<Op>, m64: bool) {
    use crate::shorter::*;
    tidy(ops); idle(ops); unused(ops); let mut new = stack_pointer(std::mem::take(ops), m64); tidy(&mut new); in_order(&mut new); tidy(&mut new); idle(&mut new); unused(&mut new); *ops = new;
}
fn tidy_one(ops: &mut [Op]) {
    fn next(ops: &[Op], mut n: usize) -> Option<usize> { loop { n += 1; match ops.get(n)? { Op::Nop => {} _ => return Some(n) } } }
    for p in 0..ops.len() {
        let Op::Set(t) = ops[p] else { continue };
        let (mut last, mut count, mut once, mut fixed) = (p, 0, true, false);
        for (n, op) in ops.iter().enumerate() {
            match op {
                Op::Set(x) | Op::Tee(x) if *x == t => if n != p { once = false },
                Op::Get(x) if *x == t => { count += 1; last = n.max(last); once &= n > p }
                Op::Check(Check { base: Some((x, _)), .. }) if *x == t => { count += 1; last = n.max(last); once &= n > p }
                Op::CallGuest(_, x) if x.local == t => fixed = true,
                Op::CallAny(x, y, _) if *x == t || y.local == t => fixed = true,
                Op::GuestReturn { to, .. } if *to == t => fixed = true,
                _ => {}
            }
        }
        if !once || fixed { continue }
        let mut before = p; while before > 0 { before -= 1; if !matches!(ops[before], Op::Nop) { break } }
        let source = if before == p { None } else { match ops[before] { Op::Rget(r) if r < 16 => Some(Tmp(t.0, OF_REGISTER + r as u16)), Op::Get(x) => Some(x), _ => None } };
        if let Some(x) = source {
            let changed = |op: &Op| match op { Op::Reload | Op::ReloadCall => x.1 >= OF_REGISTER, Op::Rset(r) => x.1 == OF_REGISTER + *r as u16, Op::Set(y) | Op::Tee(y) => *y == x, _ => false };
            if !ops[p + 1..=last].iter().any(changed) {
                for op in &mut ops[p + 1..=last] { match op {
                    Op::Get(y) if *y == t => *op = if x.1 >= OF_REGISTER { Op::Rget((x.1 - OF_REGISTER) as Reg) } else { Op::Get(x) },
                    Op::Check(c) => if let Some((y, _)) = &mut c.base { if *y == t { *y = x } },
                    _ => {}
                } }
                ops[before] = Op::Nop; ops[p] = Op::Nop; continue;
            }
        }
        if count == 0 { ops[p] = Op::B(w::DROP); continue }
        if let Some(n) = next(ops, p) { if matches!(ops[n], Op::Get(y) if y == t) { if count == 1 { ops[p] = Op::Nop } else { ops[p] = Op::Tee(t) } ops[n] = Op::Nop } }
    }
}

// ---- data flow ----
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind { Known(u8), Varies }
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct State { dirty: u64, flags_dirty: bool, kind: Kind }
/// What is read later: registers, and flags by their RFLAGS bits.
#[derive(Clone, Copy, PartialEq, Default, Debug)]
pub struct Live { pub regs: u64, pub flags: u32 }
/// In `Live::flags`: only wanted because the region is left here, not by an instruction that reads them.
pub const SOFT: u32 = 16;
impl Live { /// The flags that are wanted for whatever reason.
    pub fn any(self) -> u32 { (self.flags | self.flags >> SOFT) & ALL } }

/// Flags each condition pair reads: O B Z BE S P L LE.
const READS: [u32; 8] = [OF, CF, ZF, CF | ZF, SF, PF, SF | OF, ZF | SF | OF];

/// The matching FlagsBegin of every FlagsEnd, as positions.
fn begins(ops: &[Op]) -> Vec<(usize, usize)> {
    let mut open = 0; let mut out = Vec::new();
    for (n, op) in ops.iter().enumerate() { match op { Op::FlagsBegin => open = n, Op::FlagsEnd => out.push((open, n)), _ => {} } }
    out
}

pub struct Flow { pub rpo: Vec<usize>, pos: Vec<usize>, idom: Vec<usize>, pub preds: Vec<Vec<usize>>, merge: Vec<bool>, header: Vec<bool>, at_start: Vec<State>, live_in: Vec<Live>, live_out: Vec<Live>, pub kids: Vec<Vec<usize>>,
    /// By head of a loop with calls in it: registers that nothing in the loop writes. They go to the CPU block once, on the way into the loop, not at every call.
    before: Vec<u64> }

impl Flow {
    /// What the edge from `b` to `t` stores: it leads into a loop from outside.
    fn stored(&self, b: usize, t: usize) -> u64 { if self.pos[t] > self.pos[b] { self.before[t] } else { 0 } }
    fn loops(&mut self, r: &Region) {
        for h in 0..r.blocks.len() {
            if self.pos[h] == usize::MAX || !self.header[h] { continue }
            let mut body = vec![false; r.blocks.len()]; body[h] = true; let mut work: Vec<usize> = self.preds[h].iter().copied().filter(|&p| self.pos[p] >= self.pos[h]).collect();
            while let Some(b) = work.pop() { if !body[b] { body[b] = true; work.extend(&self.preds[b]) } }
            let (mut calls, mut set) = (false, 0u64);
            for b in 0..body.len() { if body[b] { for op in &r.blocks[b].ops { match op { Op::ReloadCall | Op::Reload => calls = true, Op::Rset(q) => set |= 1 << q, _ => {} } } } }
            if calls { self.before[h] = !set }
        }
    }
}
fn edges(t: &Term) -> Vec<Edge> { match t { Term::Jump(e) => vec![*e], Term::Cond(a, b) => vec![*a, *b], Term::Gone => vec![] } }

fn shape(r: &mut Region) -> Flow {
    let n = r.blocks.len();
    // reverse postorder
    let mut seen = vec![false; n]; let mut post = Vec::with_capacity(n); let mut stack = vec![(0usize, 0usize)]; seen[0] = true;
    while let Some(top) = stack.last_mut() {
        let (b, k) = *top; top.1 += 1;
        let es = edges(&r.blocks[b].term);
        // visit the fall-through side first, so that it ends up behind the taken side in the order
        if k < es.len() { if let Edge::To(t) = es[k] { if !seen[t] { seen[t] = true; stack.push((t, 0)) } } } else { post.push(b); stack.pop(); }
    }
    let rpo: Vec<usize> = post.into_iter().rev().collect();
    let mut pos = vec![usize::MAX; n]; for (k, &b) in rpo.iter().enumerate() { pos[b] = k }
    let mut preds = vec![Vec::new(); n];
    for &b in &rpo { for e in edges(&r.blocks[b].term) { if let Edge::To(t) = e { preds[t].push(b) } } }
    // dominators (Cooper, Harvey, Kennedy)
    let mut idom = vec![usize::MAX; n]; idom[0] = 0;
    let mut again = true;
    while again {
        again = false;
        for &b in &rpo[1..] {
            let mut d = usize::MAX;
            for &p in &preds[b] { if idom[p] != usize::MAX { d = if d == usize::MAX { p } else { let (mut x, mut y) = (p, d); while x != y { while pos[x] > pos[y] { x = idom[x] } while pos[y] > pos[x] { y = idom[y] } } x } } }
            if idom[b] != d { idom[b] = d; again = true }
        }
    }
    let dominates = |a: usize, mut b: usize| loop { if a == b { return true } if b == 0 { return false } b = idom[b] };
    // A jump back into the middle of a loop cannot be written with nested blocks: it leaves the region and enters the other one.
    let mut cut = Vec::new();
    for &b in &rpo { for (k, e) in edges(&r.blocks[b].term).iter().enumerate() { if let Edge::To(t) = *e { if pos[t] <= pos[b] && !dominates(t, b) { cut.push((b, k, t)) } } } }
    if !cut.is_empty() {
        for (b, k, t) in cut { let to = Edge::Exit(r.blocks[t].at); match &mut r.blocks[b].term { Term::Jump(e) => *e = to, Term::Cond(x, y) => *(if k == 0 { x } else { y }) = to, _ => {} } }
        return shape(r);
    }
    let mut merge = vec![false; n]; let mut header = vec![false; n]; let mut kids = vec![Vec::new(); n];
    for &b in &rpo {
        let mut forward = 0;
        for &p in &preds[b] { if pos[p] >= pos[b] { header[b] = true } else { forward += 1 } }
        merge[b] = forward > 1;
        if b != 0 { kids[idom[b]].push(b) }
    }
    Flow { rpo, pos, idom, preds, merge, header, at_start: vec![State { dirty: 0, flags_dirty: false, kind: Kind::Varies }; n], live_in: vec![Live::default(); n], live_out: vec![Live::default(); n], kids, before: vec![0; n] }
}

fn forward(ops: &[Op], mut s: State, skip: Option<&[bool]>) -> State {
    for (n, op) in ops.iter().enumerate() {
        if let Some(d) = skip { if d[n] { continue } }
        step(op, &mut s);
    }
    s
}
fn step(op: &Op, s: &mut State) {
    match op {
        Op::Rset(r) => s.dirty |= 1u64 << r,
        Op::Flags(k) | Op::FlagsKeepCarry(k) => { s.kind = Kind::Known(*k); s.flags_dirty = true }
        Op::FlagsMerge { .. } => { s.kind = Kind::Known(cc::BITS); s.flags_dirty = true }
        Op::Reload | Op::ReloadCall => { s.dirty = 0; s.flags_dirty = false; s.kind = Kind::Varies }
        Op::Flush => {}
        _ => {}
    }
}
/// Walks a block backwards. `before[n]` is the state in front of op n. Marks flag work nobody needs in `dead`.
/// What a block's analysis has to know of the region: registers that calls preserve, which of them this block's return has to compare.
#[derive(Clone, Copy)]
pub struct Rules { keep: u32, changed: u32 }
fn backward(ops: &[Op], rules: Rules, states: &[State], mut l: Live, mut note: impl FnMut(usize, Live), dead: &mut [bool]) -> Live {
    let Rules { keep, changed } = rules; let pairs = begins(ops); let mut p = pairs.len();
    let mut n = ops.len();
    while n > 0 {
        n -= 1;
        note(n, l);
        let all = |s: &State| Live { regs: s.dirty, flags: if s.flags_dirty { ALL << SOFT } else { 0 } };
        match &ops[n] {
            Op::FlagsEnd => {
                p -= 1; let (from, _) = pairs[p];
                // The flags this part sets: if none is read later, the whole part goes.
                let kills = ops[from..n].iter().map(|o| match o { Op::Flags(_) => ALL, Op::FlagsKeepCarry(_) => ALL & !CF, Op::FlagsMerge { mask, .. } => *mask, _ => 0 }).fold(0, |a, b| a | b);
                if l.any() & kills == 0 { for d in &mut dead[from..=n] { *d = true } n = from; }
            }
            Op::Rget(r) | Op::Below(r) => l.regs |= 1u64 << r,
            Op::Rset(r) => l.regs &= !(1u64 << r),
            Op::Flags(_) => l.flags = 0,
            Op::FlagsKeepCarry(_) => l.flags &= CF | CF << SOFT,
            Op::FlagsMerge { mask, cond } => if !cond { l.flags &= !(mask | mask << SOFT) },
            Op::Cond(c) => l.flags |= READS[(c >> 1) as usize],
            Op::FlagBits(_) => l.flags |= ALL,
            Op::Reload => l = Live::default(),
            Op::ReloadCall => l = Live { regs: l.regs & keep as u64, flags: 0 },
            // who wants the flags of a function gets the ones that its last call gave back, too
            Op::GuestReturn { flags, .. } => { l.regs |= states[n].dirty | changed as u64; l.flags |= *flags }
            // Deny: the instruction may be carried out by somebody else (a far jump, for example), then its flags are read later
            Op::Flush | Op::Deny => { let u = all(&states[n]); l.regs |= u.regs; l.flags |= u.flags }
            // A refused access writes back what is newer. The flags only when somebody still reads them: the instruction is tried again, and
            // whoever overwrites them without a look cannot tell.
            Op::Check(c) => { l.regs |= states[n].dirty; if let Some((Tmp(_, t), _)) = c.base { if t >= OF_REGISTER { l.regs |= 1 << (t - OF_REGISTER) } } }
            Op::FlushCall { flags } => { let u = all(&states[n]); l.regs |= u.regs & !(1 << 4); if *flags { l.flags |= u.flags } }
            Op::Holds { .. } | Op::Compare { .. } | Op::Operand(_) => {}
            _ => {}
        }
    }
    l
}

#[cfg(not(target_arch = "wasm32"))]
pub static CHECKS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// Bytes written so far by kind, for `examples/count.rs`.
pub const KINDS: [&str; 24] = ["checks, the short way", "checks, the helper's way", "guest calls: the call and what follows it", "registers stored before calls", "registers loaded after calls", "flags stored", "registers stored before returns and jumps", "exits to other regions", "refused accesses", "entry: stop and depth", "entry: registers loaded",
    "flags: operands kept", "flags: conditions", "guest registers read", "guest registers written", "scratch locals", "constants", "memory accesses", "calculations", "vectors", "helper calls", "blocks and branches", "loops: budget and jump back", "lookup of targets"];
#[cfg(not(target_arch = "wasm32"))]
pub static BYTES: [std::sync::atomic::AtomicU64; 24] = [const { std::sync::atomic::AtomicU64::new(0) }; 24];
#[cfg(not(target_arch = "wasm32"))]
fn count(kind: usize, n: usize) { BYTES[kind].fetch_add(n as u64, std::sync::atomic::Ordering::Relaxed); }
#[cfg(target_arch = "wasm32")]
fn count(_: usize, _: usize) {}

// ---- the module writer ----
struct Out { b: Vec<u8> }
impl Out {
    fn u(&mut self, mut v: u64) { loop { let x = (v & 127) as u8; v >>= 7; if v == 0 { self.b.push(x); return } self.b.push(x | 128) } }
    fn i(&mut self, mut v: i64) { loop { let x = (v & 127) as u8; v >>= 7; if v == 0 && x & 64 == 0 || v == -1 && x & 64 != 0 { self.b.push(x); return } self.b.push(x | 128) } }
    fn byte(&mut self, x: u8) { self.b.push(x) }
    /// A number of up to 20 bits and a sign, always in three bytes, so that another one can take its place.
    fn fixed(&mut self, v: i32) { self.b.extend([v as u8 & 127 | 128, (v >> 7) as u8 & 127 | 128, (v >> 14) as u8 & 127]) }
}

#[derive(Clone, Copy, PartialEq)]
enum Label { Behind(usize), Loop(usize), Plain }

/// Where a vector register's half lives in the CPU block.
fn xmm_at(r: usize) -> u32 { if r < 32 { ctx::XMM + 16 * (r as u32 - 16) } else { ctx::YMM_HIGH + 16 * (r as u32 - 32) } }

struct Emit<'a> {
    r: &'a Region, f: &'a Flow, c: &'a Config, rules: &'a [Rules], notes: &'a [(Vec<State>, Vec<bool>, Vec<Live>)],
    o: Out,
    labels: Vec<Label>,
    /// Blocks and ifs opened inside the current guest block.
    nest: u32,
    /// Branches that nearly always go one way: (position, taken).
    hints: Vec<(usize, bool)>,
    /// Where numbers of table slots stand: (position, guest address, 1: as a jump, 0: as a call).
    slots: Vec<(usize, u32, u32)>,
    slot: &'a mut dyn FnMut(u32) -> u32,
    /// The number of a guest function in the module being made, if it is there or can get there. Which ones are called here.
    member: &'a mut dyn FnMut(u32) -> Option<u32>, calls: Vec<u32>, any: bool, aside: u32,
    /// Two ways out of the function around everything else, when it needs them (`leaves`): 0: to another region, with its address on the stack; 1: with
    /// everything already done but the preserved registers. What to return is in the local `out`.
    out: u32,
    /// How many blocks are around the body inside these two: the exits for refused accesses.
    inner: u32, exact: &'a crate::region::Exact,
    /// Where the guest function begins.
    start: u32,
    /// Locals with the preserved registers as they were at the beginning.
    saved: [u32; 16], keep: u32,
    /// Second locals of registers with many accesses below their address (`shorter::below`): the distances, the locals, and by block which are used from its beginning on.
    below: [i32; 16], low: [u32; 16], wanted: &'a [u16],
    /// The end of the last `local.set` and its local, and where it began.
    just_set: (usize, u32), just_set_at: usize,
    /// The operands of the comparison are in locals of their own (`Op::Compare`), in their own width.
    narrow: bool, side: [u32; 4],
    /// Flags are only passed on here: it does not matter when nobody handed them over.
    quiet: bool,
    /// Which exit for refused accesses each check takes, by block and operation.
    exits: &'a HashMap<(usize, usize), usize>, here: (usize, usize),
    /// Bytes of the helper's way in the check just written (for counting).
    slow: usize,
    // local numbers
    reg: [u32; REGS], tmp: [u32; 5], cc_op: u32, cc_a: u32, cc_b: u32, budget: u32, x32: u32, y32: u32, x64: u32,
}

impl Emit<'_> {
    fn local(&self, t: Tmp) -> u32 { if t.1 >= OF_REGISTER { self.reg[(t.1 - OF_REGISTER) as usize] } else { self.tmp[t.0 as usize] + t.1 as u32 } }
    fn hint(&mut self, taken: bool) { self.hints.push((self.o.b.len(), taken)) }
    fn get(&mut self, l: u32) {
        if self.just_set == (self.o.b.len(), l) { let at = self.just_set_at; self.o.b[at] = 0x22; self.just_set.0 = usize::MAX; return }      // set and get: tee
        self.o.byte(0x20); self.o.u(l as u64)
    }
    fn set(&mut self, l: u32) { self.just_set_at = self.o.b.len(); self.o.byte(0x21); self.o.u(l as u64); self.just_set = (self.o.b.len(), l) }
    fn tee(&mut self, l: u32) { self.o.byte(0x22); self.o.u(l as u64) }
    fn i32(&mut self, v: i32) { self.o.byte(0x41); self.o.i(v as i64) }
    fn i64(&mut self, v: i64) { self.o.byte(0x42); self.o.i(v) }
    fn b(&mut self, x: u8) { self.o.byte(x) }
    fn mem(&mut self, op: u8, align: u8, at: u32) { self.o.byte(op); self.o.u(align as u64); self.o.u(at as u64) }
    fn call(&mut self, h: u8) { self.o.byte(0x10); self.o.u(h as u64) }

    fn store_regs(&mut self, dirty: u64) {
        for r in 0..REGS { if dirty >> r & 1 != 0 {
            self.get(0); self.get(self.reg[r]);
            if r >= 16 { self.o.byte(0xFD); self.o.u(11); self.o.u(4); self.o.u(xmm_at(r) as u64) }
            else if self.c.m64 { self.mem(w::STORE64, 3, ctx::GPR + 8 * r as u32) } else { self.mem(w::STORE, 2, ctx::GPR + 8 * r as u32) }
        } }
    }
    fn store_flags(&mut self) {
        self.get(0); self.get(self.cc_op); self.mem(w::STORE, 2, ctx::CC_OP);
        self.get(0); self.get(self.cc_a); self.mem(w::STORE64, 3, ctx::CC_A);
        self.get(0); self.get(self.cc_b); self.mem(w::STORE64, 3, ctx::CC_B);
    }
    /// The value on the stack is register `r`'s new one: its local for accesses below it.
    fn lower(&mut self, r: usize) { if self.c.m64 { self.b(w::WRAP) } self.i32(-self.below[r]); self.b(w::ADD); self.set(self.low[r]) }
    /// Is register `r`'s second local used before it is made anew?
    fn wanted_behind(&self, b: usize, from: usize, r: usize) -> bool {
        for op in &self.r.blocks[b].ops[from..] { match op { Op::Below(q) if *q as usize == r => return true, Op::Rset(q) if *q as usize == r => return false, _ => {} } }
        edges(&self.r.blocks[b].term).iter().any(|e| matches!(e, Edge::To(t) if self.wanted[*t] >> r & 1 != 0))
    }
    fn load_state(&mut self, l: Live, at_entry: bool) {
        for r in 0..REGS { if l.regs >> r & 1 != 0 {
            self.get(0);
            if r >= 16 { self.o.byte(0xFD); self.o.u(0); self.o.u(4); self.o.u(xmm_at(r) as u64) }
            else if self.c.m64 { self.mem(w::LOAD64, 3, ctx::GPR + 8 * r as u32) } else { self.mem(w::LOAD, 2, ctx::GPR + 8 * r as u32) }
            if at_entry && r < 16 && self.keep >> r & 1 != 0 { self.tee(self.saved[r]) }
            if r < 16 && self.below[r] != 0 { self.tee(self.reg[r]); self.lower(r) } else { self.set(self.reg[r]) }
        } }
        if l.flags != 0 {
            self.get(0); self.mem(w::LOAD, 2, ctx::CC_OP); self.set(self.cc_op);
            self.get(0); self.mem(w::LOAD64, 3, ctx::CC_A); self.set(self.cc_a);
            self.get(0); self.mem(w::LOAD64, 3, ctx::CC_B); self.set(self.cc_b);
        }
    }

    // ---- flags ----
    fn operand(&mut self, b: bool, size: u8) {
        if self.narrow { return self.get(self.side[if size == 8 { 2 } else { 0 } + b as usize]) }
        self.get(if b { self.cc_b } else { self.cc_a }); if size != 8 { self.b(w::WRAP) } }
    fn arith(&mut self, op: u8, size: u8) { self.b(if size == 8 { op + if op < w::CLZ { w::WIDE_CMP } else { w::WIDE } } else { op }) }
    fn konst(&mut self, v: i64, size: u8) { if size == 8 { self.i64(v) } else { self.i32(v as i32) } }
    fn mask(&mut self, size: u8) { if size < 4 { self.i32(if size == 1 { 255 } else { 65535 }); self.b(w::AND) } }
    fn sign_extend(&mut self, size: u8) { if size == 1 { self.b(w::EXT8) } else if size == 2 { self.b(w::EXT16) } }
    fn top_bit(&mut self, size: u8) { self.konst(size as i64 * 8 - 1, size); self.arith(w::SHR_U, size); if size == 8 { self.b(w::WRAP) } if size < 4 { self.i32(1); self.b(w::AND) } }
    /// Pushes the result the flags are about.
    fn result(&mut self, kind: u8, size: u8) {
        self.operand(false, size);
        if kind == cc::ADD || kind == cc::SUB { self.operand(true, size); self.arith(if kind == cc::ADD { w::ADD } else { w::SUB }, size); self.mask(size) }
    }
    fn doubles(&mut self, op: u8) { self.get(self.cc_a); self.b(0xBF); self.get(self.cc_b); self.b(0xBF); self.b(op) }
    /// Pushes one flag as 0 or 1.
    fn flag(&mut self, k: Kind, f: u32) {
        let Kind::Known(op) = k else { self.bits(k); self.i32(f.trailing_zeros() as i32); self.b(w::SHR_U); self.i32(1); self.b(w::AND); return };
        let (kind, size) = (op & !3, 1u8 << (op & 3));
        if kind == cc::BITS { self.operand(false, 4); self.i32(f.trailing_zeros() as i32); self.b(w::SHR_U); self.i32(1); self.b(w::AND); return }
        if kind == cc::FCMP {
            match f {
                CF => { self.doubles(0x66); self.b(w::EQZ) }
                ZF => { self.doubles(0x63); self.doubles(0x64); self.b(w::OR); self.b(w::EQZ) }
                PF => { self.get(self.cc_a); self.b(0xBF); self.get(self.cc_a); self.b(0xBF); self.b(0x62); self.get(self.cc_b); self.b(0xBF); self.get(self.cc_b); self.b(0xBF); self.b(0x62); self.b(w::OR) }
                _ => self.i32(0),
            }
            return;
        }
        match f {
            ZF => { self.result(kind, size); self.arith(w::EQZ, size) }
            SF => { self.result(kind, size); self.top_bit(size) }
            PF => { self.result(kind, size); if size == 8 { self.b(w::WRAP) } self.i32(255); self.b(w::AND); self.b(w::POPCNT); self.i32(1); self.b(w::AND); self.b(w::EQZ) }
            CF => match kind {
                cc::ADD => { self.result(kind, size); self.operand(false, size); self.arith(w::LT_U, size) }
                cc::SUB => { self.operand(false, size); self.operand(true, size); self.arith(w::LT_U, size) }
                cc::LOGIC => self.i32(0),
                _ => { self.operand(true, 4); self.i32(1); self.b(w::AND) }
            },
            OF => match kind {
                cc::ADD | cc::SUB => {
                    self.operand(false, size); self.result(kind, size); self.arith(w::XOR, size);
                    if kind == cc::ADD { self.operand(true, size); self.result(kind, size) } else { self.operand(false, size); self.operand(true, size) }
                    self.arith(w::XOR, size); self.arith(w::AND, size); self.top_bit(size);
                }
                cc::INC | cc::DEC => { self.operand(false, size); let min = 1i64 << (size * 8 - 1); self.konst(if kind == cc::INC { if size == 4 { min as i32 as i64 } else { min } } else { min.wrapping_sub(1) }, size); self.arith(w::EQ, size) }
                cc::SHIFT => { self.operand(true, 4); self.i32(11); self.b(w::SHR_U); self.i32(1); self.b(w::AND) }
                _ => self.i32(0),
            },
            _ => { self.bits(k); self.i32(f.trailing_zeros() as i32); self.b(w::SHR_U); self.i32(1); self.b(w::AND) }
        }
    }
    /// Pushes all flags as bits.
    fn bits(&mut self, k: Kind) {
        if k == Kind::Known(cc::BITS) { self.operand(false, 4); return }
        self.get(self.cc_op); if self.quiet { self.i32(cc::QUIET as i32); self.b(w::OR) } self.get(self.cc_a); self.get(self.cc_b); self.call(helper::FLAGS);
    }
    fn cond(&mut self, k: Kind, c: u8) {
        let (n, not) = (c >> 1, c & 1 != 0);
        if let Kind::Known(op) = k {
            let (kind, size) = (op & !3, 1u8 << (op & 3));
            if kind == cc::SUB && !matches!(n, 0 | 4 | 5) {
                let signed = n >= 6;
                self.operand(false, size); if signed { self.sign_extend(size) } self.operand(true, size); if signed { self.sign_extend(size) }
                self.arith([0, w::LT_U, w::EQ, w::LE_U, 0, 0, w::LT_S, w::LE_S][n as usize], size);
                // the opposite comparison instead of a negation
                if not { self.o.b.pop(); self.b([0, w::GE_U, w::NE, w::GT_U, 0, 0, w::GE_S, w::GT_S][n as usize] + if size == 8 { w::WIDE_CMP } else { 0 }) }
                return;
            }
            if kind == cc::LOGIC {
                match n {
                    0 | 1 => { self.i32(not as i32); return }
                    2 | 3 => { self.operand(false, size); self.arith(if not { w::NE } else { w::EQ }, size); let op = self.o.b.pop().unwrap(); self.konst(0, size); self.b(op); return }
                    4 | 6 | 7 => { self.operand(false, size); self.sign_extend(size); self.konst(0, size); self.arith(match (n == 7, not) { (false, false) => w::LT_S, (false, true) => w::GE_S, (true, false) => w::LE_S, (true, true) => w::GT_S }, size); return }
                    _ => {}
                }
            }
            if kind == cc::FCMP && matches!(n, 1 | 3) { self.doubles(if n == 1 { 0x66 } else { 0x64 }); if !not { self.b(w::EQZ) } return }
        }
        let one = |s: &mut Self, f: u32| s.flag(k, f);
        if k == Kind::Varies || k == Kind::Known(cc::BITS) {
            self.bits(k);
            match n {
                6 | 7 => { self.tee(self.x32); self.i32(4); self.b(w::SHL); self.get(self.x32); self.b(w::XOR); self.i32(OF as i32); self.b(w::AND); if n == 7 { self.get(self.x32); self.i32(ZF as i32); self.b(w::AND); self.b(w::OR) } }
                _ => { self.i32(READS[n as usize] as i32); self.b(w::AND) }
            }
            self.b(w::EQZ); if !not { self.b(w::EQZ) }
            return;
        }
        match n {
            3 => { one(self, CF); one(self, ZF); self.b(w::OR) }
            6 => { one(self, SF); one(self, OF); self.b(w::XOR) }
            7 => { one(self, SF); one(self, OF); self.b(w::XOR); one(self, ZF); self.b(w::OR) }
            _ => one(self, READS[n as usize]),
        }
        if not { self.b(w::EQZ) }
    }
    /// The condition `c` of a comparison whose operands are on the stack.
    fn holds(&mut self, op: u8, c: u8) {
        let (kind, size, n, not) = (op & !3, 1u8 << (op & 3), (c >> 1) as usize, c & 1 != 0);
        if kind == cc::SUB { self.arith(if not { [0, w::GE_U, w::NE, w::GT_U, 0, 0, w::GE_S, w::GT_S] } else { [0, w::LT_U, w::EQ, w::LE_U, 0, 0, w::LT_S, w::LE_S] }[n], size); return }
        if n == 2 { self.arith(w::EQZ, size); if not { self.b(w::EQZ) } return }
        self.sign_extend(size); self.konst(0, size); self.arith(if not { [w::GE_S, w::GT_S] } else { [w::LT_S, w::LE_S] }[(n == 7) as usize], size);
    }
    fn set_flags(&mut self, op: u8) { self.i32(op as i32); self.set(self.cc_op) }

    // ---- memory checks ----
    fn check(&mut self, c: &Check, at: u32) {
        let start = |e: &mut Self, more: bool| match c.base {
            None => e.i64(c.lo),
            Some((t, off)) => {
                e.get(e.local(t)); let d = c.lo.wrapping_sub(off); if !more || d == 0 { return }
                if e.c.m64 { e.i64(d); e.b(0x7C) } else { e.i32(d as i32); e.b(w::ADD) }
            }
        };
        // The page table says for most pages at once that this page and the next one allow the access. Everything else, the last page of a
        // mapping for example, is the helper's. When the range ends less than a page behind the register's value, that value's page will do.
        let near = c.base.is_some_and(|(_, off)| { let d = c.lo.wrapping_sub(off); d >= 0 && d + c.size as i64 <= 4096 });
        let two = if c.write { WRITE_TWO } else { READ_TWO }; let careful = self.c.careful; let short = !careful && !self.exact.contains(&at);
        if short { self.i32(at.wrapping_sub(self.start) as i32) }
        if !careful {
            match c.base {
                None => { self.i32(0); self.mem(w::LOAD8U, 0, self.c.pages + (c.lo as u32 >> 12)) }
                Some(_) if !self.c.m64 => { start(self, !near); self.i32(12); self.b(w::SHR_U); self.mem(w::LOAD8U, 0, self.c.pages) }
                Some(_) => {     // an address beyond 4 GiB reads the byte behind the table, which allows nothing
                    start(self, !near); self.i64(12); self.b(0x88); self.tee(self.x64); self.i64(0x100000); self.get(self.x64); self.i64(0x100000); self.b(0x54); self.b(w::SELECT); self.b(w::WRAP); self.mem(w::LOAD8U, 0, self.c.pages);
                }
            }
            self.i32(two); self.b(w::AND); self.b(w::EQZ); self.hint(false);
            if short { self.refuse(0x0D); self.b(w::DROP); return }       // whoever it is answers there, and goes on without this function (`RETRY`)
            self.b(0x04); self.b(0x40); self.nest += 1;
        }
        let from = self.o.b.len();
        self.i32(at.wrapping_sub(self.start) as i32); start(self, true); if !self.c.m64 && c.base.is_some() { self.b(w::EXT_U) }
        self.i32(2 * c.size as i32 + c.write as i32); self.call(helper::CHECK); self.b(w::EQZ); self.refuse(0x0D); self.b(w::DROP);
        if !careful { self.b(0x0B); self.nest -= 1; }
        self.slow += self.o.b.len() - from;
    }
    /// To the exit for a refused access; how far behind the function's beginning the instruction is lies on the stack.
    fn refuse(&mut self, branch: u8) { let n = self.exits[&self.here]; self.b(branch); self.o.u((self.labels.len() as u32 + self.nest + n as u32) as u64); }
    /// How far out one of the two ways out is.
    fn way(&self, way: u32) -> u64 { (self.labels.len() as u32 + self.nest + self.inner + way) as u64 }
    fn deny(&mut self, at: u32) { self.i32(at.wrapping_sub(self.start) as i32); self.refuse(0x0C) }

    // ---- blocks ----
    fn exit(&mut self, to: u32, s: &State) { let n = self.o.b.len(); self.exit_(to, s); count(7, self.o.b.len() - n) }
    fn exit_(&mut self, to: u32, s: &State) {
        self.store_regs(s.dirty); if s.flags_dirty { self.store_flags() }
        if self.c.careful { self.i64(to as i64); self.b(0x0F); return }           // one instruction and no more
        let n = (self.slot)(to); self.b(0x42); self.slots.push((self.o.b.len(), to, 1)); self.o.fixed((JUMP - n as i64) as i32); self.set(self.out);
        self.i32(to as i32); self.leave(0);
    }
    fn leave(&mut self, way: u32) { self.b(0x0C); self.o.u(self.way(way)) }
    /// Pushes what a guest call returns when all is as expected.
    fn expected(&mut self, b: &Back) {
        if b.more != 0 { self.i64(b.to as i64 | (b.more as i64) << more_at(self.c.m64)) } else { self.get(self.local(b.local)); if !self.c.m64 { self.b(w::EXT_U) } }
    }
    /// After a guest call: is it as expected? If not even after some more way elsewhere, the region ends.
    fn came_back(&mut self, b: &Back) {
        self.tee(self.out); self.expected(b); self.b(0x52); self.hint(false); self.b(0x04); self.b(0x40);
        self.get(0); self.get(1); self.get(self.out); self.expected(b); self.call(helper::SETTLE);
        self.tee(self.out); self.b(0x50); self.b(w::EQZ); self.hint(false); self.b(0x0D); self.o.u(self.way(2));
        self.b(0x0B);
    }
    fn call_function(&mut self, n: u32) { self.b(0x10); self.o.u((helper::COUNT as u32 + n) as u64) }
    /// A guest call: of a function of this module directly, else through the table.
    fn call_guest(&mut self, to: u32) {
        self.get(0); self.get(1);
        self.calls.push(to);
        if let Some(n) = (self.member)(to) { self.i32(0); self.call_function(1 + n) }
        else { let n = (self.slot)(to); self.i32(to as i32); self.b(0x41); self.slots.push((self.o.b.len(), to, 0)); self.o.fixed(n as i32); self.b(0x11); self.o.u(0); self.o.u(0) }
    }
    fn guest_return(&mut self, v: Tmp, more: u32, flags: u32, changed: u32, s: &State) {
        self.store_regs(s.dirty); if flags != 0 { if s.flags_dirty { self.store_flags() } self.get(0); self.i32(self.r.function as i32); self.mem(w::STORE, 2, ctx::GIVEN) }
        self.get(self.local(v)); if !self.c.m64 { self.b(w::EXT_U) }
        if more != 0 { self.i64((more as i64) << more_at(self.c.m64)); self.b(0x84) }
        let word = if self.c.m64 { 8 } else { 4 }; let mut any = false;
        for q in 0..16 { if changed >> q & 1 != 0 {
            self.get(self.reg[q]); self.get(self.saved[q]); if q == 4 { self.konst(word as i64 + more as i64, word); self.arith(w::ADD, word) } self.arith(w::NE, word); if any { self.b(w::OR) } any = true;
        } }
        if any { self.b(w::EXT_U); self.i64(UNUSUAL.trailing_zeros() as i64); self.b(0x86); self.b(0x84) }
        if self.c.m64 {        // an address that cannot be one of ours must not look like something else: slot 0 finds out
            self.set(self.out); self.get(self.local(v)); self.i64(32); self.b(0x88); self.b(0x50); self.b(w::EQZ); self.hint(false); self.b(0x04); self.b(0x40);
            self.get(0); self.get(self.local(v)); self.mem(w::STORE64, 3, ctx::RIP); self.i64(JUMP); self.set(self.out); self.nest += 1; self.leave(1); self.nest -= 1; self.b(0x0B); self.get(self.out);
        }
        self.b(0x0F);
    }
    fn depth_of(&self, l: Label) -> u32 { (self.labels.iter().rev().position(|x| *x == l).expect("label")) as u32 }
    /// Is this edge one branch instruction, without code of its own?
    fn plain(&self, from: usize, e: Edge, s: &State) -> Option<u32> { match e { Edge::To(t) if self.f.pos[t] > self.f.pos[from] && self.f.merge[t] && s.dirty & self.f.before[t] == 0 => Some(self.depth_of(Label::Behind(t))), _ => None } }
    fn edge(&mut self, from: usize, e: Edge, s: &State) {
        match e {
            Edge::Exit(t) => self.exit(t, s),
            Edge::To(t) if self.f.pos[t] <= self.f.pos[from] => {
                count(22, 12); self.get(self.budget); self.i32(-1); self.b(w::ADD); self.tee(self.budget); self.b(w::EQZ); self.hint(false); self.b(0x04); self.b(0x40); self.nest += 1;
                self.exit(self.r.blocks[t].at, &State { flags_dirty: s.flags_dirty && self.f.live_in[t].flags != 0, ..*s }); self.nest -= 1; self.b(0x0B);
                let d = self.depth_of(Label::Loop(t)); self.b(0x0C); self.o.u(d as u64);
            }
            Edge::To(t) => {
                let n = self.o.b.len(); self.store_regs(s.dirty & self.f.before[t]); count(3, self.o.b.len() - n);
                if self.f.merge[t] { let d = self.depth_of(Label::Behind(t)); if d > 0 { self.b(0x0C); self.o.u(d as u64) } } else { self.tree(t) }      // to the end of the innermost block: it ends here anyway
            }
        }
    }
    fn tree(&mut self, x: usize) {
        if self.f.header[x] { self.b(0x03); self.b(0x40); self.labels.push(Label::Loop(x)) }
        let mut behind: Vec<usize> = self.f.kids[x].iter().copied().filter(|&k| self.f.merge[k]).collect();
        behind.sort_by_key(|&k| self.f.pos[k]);
        for &y in behind.iter().rev() { self.b(0x02); self.b(0x40); self.labels.push(Label::Behind(y)) }
        self.block(x);
        for &y in &behind { self.b(0x0B); self.labels.pop(); self.tree(y) }
        if self.f.header[x] { self.b(0x0B); self.labels.pop(); self.b(0x00) }
    }
    fn block(&mut self, x: usize) {
        let ops = &self.r.blocks[x].ops;
        // the state in front of every op, then what is live behind it
        let (states, dead, live) = &self.notes[x];
        let mut at = self.r.blocks[x].at;
        for (n, op) in ops.iter().enumerate() {
            if dead[n] { continue }
            self.here = (x, n); let s = states[n]; let l = live[n]; let before = self.o.b.len();
            match op {
                Op::B(b) => self.b(*b),
                Op::S(n) => { self.b(0xFD); self.o.u(*n as u64) }
                Op::Sl(n, lane) => { self.b(0xFD); self.o.u(*n as u64); self.b(*lane) }
                Op::A(n, align) => { self.b(0xFE); self.b(*n); self.o.u(*align as u64); self.o.u(0) }
                Op::C(n) => { self.b(0xFC); self.b(*n) }
                Op::I32(v) => self.i32(*v), Op::I64(v) => self.i64(*v),
                Op::F64(v) => { self.b(0x44); self.o.b.extend_from_slice(&v.to_le_bytes()) }
                Op::V(v) => { self.b(0xFD); self.b(12); self.o.b.extend_from_slice(v) }
                Op::Shuffle(v) => { self.b(0xFD); self.b(13); self.o.b.extend_from_slice(v) }
                Op::Get(t) => self.get(self.local(*t)), Op::Set(t) => self.set(self.local(*t)), Op::Tee(t) => self.tee(self.local(*t)),
                Op::M(op, align, off) => self.mem(*op, *align, *off),
                Op::Ms(n, align, off) => { self.b(0xFD); self.o.u(*n as u64); self.o.u(*align as u64); self.o.u(*off as u64) }
                Op::Msl(n, align, off, lane) => { self.b(0xFD); self.o.u(*n as u64); self.o.u(*align as u64); self.o.u(*off as u64); self.b(*lane) }
                Op::Cpu => self.get(0), Op::Depth => self.get(1), Op::PutAside => self.set(self.aside), Op::Aside => self.get(self.aside),
                Op::Fence => { self.b(0xFE); self.b(3); self.b(0) }
                Op::Call(h) => self.call(*h),
                Op::JumpTable if self.c.careful => { self.b(w::DROP); self.b(w::DROP); self.get(0); self.mem(w::LOAD64, 3, ctx::RIP); self.b(0x0F) }
                Op::JumpTable => { self.b(w::EXT_U); self.b(0x7D); self.set(self.out); self.leave(1) }
                Op::CallGuest(to, back) => { self.call_guest(*to); self.came_back(back) }
                Op::CallAny(to, back, seen) => {
                    let v = self.local(*to); if !seen.is_empty() { self.b(0x02); self.b(0x7E) }
                    for &t in seen { self.get(v); if self.c.m64 { self.i64(t as i64); self.b(0x51) } else { self.i32(t as i32); self.b(w::EQ) } self.b(0x04); self.b(0x40); self.call_guest(t); self.b(0x0C); self.o.u(1); self.b(0x0B) }
                    if self.c.m64 { self.get(0); self.get(v); self.mem(w::STORE64, 3, ctx::RIP) }
                    self.get(0); self.get(1); self.get(v); if self.c.m64 { self.b(w::WRAP) } self.any = true; self.call_function(0);
                    if !seen.is_empty() { self.b(0x0B) }
                    self.came_back(back)
                }
                Op::GuestReturn { to, more, flags } => self.guest_return(*to, *more, *flags, self.rules[x].changed, &s),
                Op::If(ty) => { self.b(0x04); self.b(ty.map_or(0x40, |t| t.code())); self.nest += 1 }
                Op::Else => self.b(0x05), Op::End => { self.b(0x0B); self.nest -= 1 }
                Op::Block => { self.b(0x02); self.b(0x40); self.nest += 1 }
                Op::Br(d) => { self.b(0x0C); self.b(*d) } Op::BrIf(d) => { self.b(0x0D); self.b(*d) }
                Op::Return => self.b(0x0F), Op::Unreachable => self.b(0x00),
                Op::Rget(r) => self.get(self.reg[*r as usize]), Op::Below(r) => self.get(self.low[*r as usize]),
                Op::Rset(r) => { let r = *r as usize; if r < 16 && self.below[r] != 0 && self.wanted_behind(x, n + 1, r) { self.tee(self.reg[r]); self.lower(r) } else { self.set(self.reg[r]) } }
                Op::Flags(k) => if l.flags == 0 { self.b(w::DROP); self.b(w::DROP) } else { self.set(self.cc_b); self.set(self.cc_a); self.set_flags(*k) },
                Op::FlagsKeepCarry(k) => {
                    if l.any() & CF != 0 { self.quiet = l.flags & CF == 0; self.flag(s.kind, CF); self.quiet = false; self.b(w::EXT_U); self.set(self.cc_b) }
                    self.set(self.cc_a); self.set_flags(*k);
                }
                Op::FlagsMerge { mask, cond } => {
                    if l.any() & mask == 0 { self.b(w::DROP); if *cond { self.b(w::DROP) } continue }
                    if *cond { self.set(self.y32) }
                    let keep = l.any() & !mask;
                    if keep != 0 || *cond { self.quiet = l.flags & if *cond { ALL } else { ALL & !mask } == 0; self.bits(s.kind); self.quiet = false; self.set(self.x32) }
                    if keep != 0 { self.get(self.x32); self.i32((ALL & !mask) as i32); self.b(w::AND); self.b(w::OR) }
                    if *cond { self.get(self.x32); self.get(self.y32); self.b(w::SELECT) }
                    self.b(w::EXT_U); self.set(self.cc_a); self.set_flags(cc::BITS);
                }
                Op::Cond(c) => self.cond(s.kind, *c),
                Op::FlagBits(pass) => { self.quiet = *pass; self.bits(s.kind); self.quiet = false }
                Op::Check(c) => { let c = *c; self.check(&c, at) }
                Op::Deny => self.deny(at),
                Op::FlushCall { flags } => { self.store_regs(s.dirty & !(1 << 4)); if *flags && s.flags_dirty { self.store_flags() } }
                Op::Operand(size) => if *size != 8 { self.b(w::EXT_U) },
                Op::Compare { op, stack } => if !stack { let k = if op & 3 == 3 { 2 } else { 0 }; if op & !3 != cc::LOGIC && op & !3 != cc::INC && op & !3 != cc::DEC { self.set(self.side[k + 1]) } self.set(self.side[k]) },
                Op::Holds { cc, op, stack } => if *stack { self.holds(*op, *cc) } else { self.narrow = true; self.cond(Kind::Known(*op), *cc); self.narrow = false },
                Op::Flush => { self.store_regs(s.dirty); if s.flags_dirty { self.store_flags() } }
                Op::Reload => self.load_state(l, false),
                Op::ReloadCall => self.load_state(Live { regs: l.regs & !(kept(self.c.m64) as u64), ..l }, false),
                Op::At(a) => at = *a,
                Op::FlagsBegin | Op::FlagsEnd | Op::Nop => {}
            }
            let size = self.o.b.len() - before;
            match op {
                Op::Check(_) => { #[cfg(not(target_arch = "wasm32"))] CHECKS.fetch_add(1, std::sync::atomic::Ordering::Relaxed); let slow = std::mem::take(&mut self.slow); count(0, size - slow); count(1, slow) }
                Op::Flush | Op::FlushCall { .. } => { let call = ops[n..].iter().find(|o| matches!(o, Op::CallGuest(..) | Op::CallAny(..) | Op::Return | Op::JumpTable)).is_some_and(|o| matches!(o, Op::CallGuest(..) | Op::CallAny(..)));
                    let flags = if s.flags_dirty && !matches!(op, Op::FlushCall { flags: false }) { 23 } else { 0 }; count(5, flags); count(if call { 3 } else { 6 }, size - flags) }
                Op::B(b) => count(if (0x02..=0x0F).contains(b) { 21 } else { 18 }, size),
                _ => count(match op { Op::CallGuest(..) | Op::CallAny(..) => 2, Op::Reload | Op::ReloadCall => 4, Op::GuestReturn { .. } => 6, Op::Flags(_) | Op::FlagsKeepCarry(_) | Op::FlagsMerge { .. } => 11, Op::Cond(_) | Op::FlagBits(_) | Op::Holds { .. } => 12, Op::Compare { .. } | Op::Operand(_) => 11, Op::Rget(_) | Op::Below(_) => 13, Op::Rset(_) => 14,
                    Op::Get(_) | Op::Set(_) | Op::Tee(_) | Op::Cpu | Op::Depth | Op::PutAside | Op::Aside => 15, Op::I32(_) | Op::I64(_) | Op::F64(_) | Op::V(_) => 16, Op::M(..) | Op::Ms(..) | Op::Msl(..) | Op::A(..) => 17, Op::S(_) | Op::Sl(..) | Op::Shuffle(_) | Op::C(_) => 19, Op::Call(_) => 20, Op::JumpTable => 23, _ => 21 }, size),
            }
        }
        let s = states[ops.len()];
        match self.r.blocks[x].term.clone() {
            Term::Gone => {}
            Term::Jump(e) => self.edge(x, e, &s),
            Term::Cond(t, f) => {
                if let Some(d) = self.plain(x, t, &s) { self.b(0x0D); self.o.u(d as u64); self.edge(x, f, &s) }
                else if let Some(d) = self.plain(x, f, &s) { self.b(w::EQZ); self.b(0x0D); self.o.u(d as u64); self.edge(x, t, &s) }
                else { self.b(0x04); self.b(0x40); self.labels.push(Label::Plain); self.edge(x, t, &s); self.b(0x0B); self.labels.pop(); self.edge(x, f, &s) }
            }
        }
    }
}

/// For one block: the state in front of each op (and at the end), which ops are dead flag work, and what is live behind each op.
pub fn notes(ops: &[Op], rules: Rules, start: State, out: Live) -> (Vec<State>, Vec<bool>, Vec<Live>) {
    let run = |dead: &[bool]| { let mut s = start; let mut v = Vec::with_capacity(ops.len() + 1); for (n, op) in ops.iter().enumerate() { v.push(s); if !dead[n] { step(op, &mut s) } } v.push(s); v };
    let mut dead = vec![false; ops.len()]; let mut live = vec![Live::default(); ops.len()];
    let first = run(&dead);
    backward(ops, rules, &first, out, |n, l| live[n] = l, &mut dead);
    (run(&dead), dead, live)
}

/// One function's body and its branch hints.
pub struct Function { code: Vec<u8>, hints: Vec<(usize, bool)>, slots: Vec<(usize, u32, u32)>, /// Functions that it calls, by guest address, whether they are in the same module or not.
    pub calls: Vec<u32>, any: bool }

/// The body of a region's function, and the functions called in it whose flags are read afterwards (None: one that is not known).
pub fn compile(mut r: Region, c: &Config, exact: &crate::region::Exact, member: &mut dyn FnMut(u32) -> Option<u32>, slot: &mut dyn FnMut(u32) -> u32) -> (Function, Vec<Option<u32>>) {
    let start = r.blocks[0].at;
    let mut f = shape(&mut r); f.loops(&r);
    let changed = if c.careful { vec![0; r.blocks.len()] } else { crate::checks::spare(&mut r, &f, c.m64) };
    let rules: Vec<Rules> = changed.iter().map(|&changed| Rules { keep: kept(c.m64), changed }).collect();
    // Forward: what may be newer in the locals than in the CPU block. Dead flag work counts as if it were done; that only makes the
    // set larger, and `notes` corrects it inside the blocks.
    let n = r.blocks.len(); let mut reached = vec![false; n]; reached[0] = true;
    let mut again = true;
    while again {
        again = false;
        for k in 0..f.rpo.len() {
            let b = f.rpo[k]; let out = forward(&r.blocks[b].ops, f.at_start[b], None);
            for e in edges(&r.blocks[b].term) { if let Edge::To(t) = e {
                let out = State { dirty: out.dirty & !f.stored(b, t), ..out };
                let old = f.at_start[t];
                let new = if !reached[t] { reached[t] = true; if t == 0 { State { kind: Kind::Varies, ..out } } else { out } } else { State { dirty: old.dirty | out.dirty, flags_dirty: old.flags_dirty || out.flags_dirty, kind: if old.kind == out.kind { old.kind } else { Kind::Varies } } };
                if new != old { f.at_start[t] = new; again = true }
            } }
        }
    }
    // Backward: what is still read.
    again = true;
    while again {
        again = false;
        for k in (0..f.rpo.len()).rev() {
            let b = f.rpo[k]; let ops = &r.blocks[b].ops;
            let states: Vec<State> = { let mut s = f.at_start[b]; let mut v = Vec::with_capacity(ops.len() + 1); for op in ops { v.push(s); step(op, &mut s) } v.push(s); v };
            let end = states[ops.len()]; let mut l = Live::default();
            for e in edges(&r.blocks[b].term) {
                match e {
                    Edge::Exit(_) => { l.regs |= end.dirty; if end.flags_dirty { l.flags |= ALL << SOFT } }
                    // a jump back may leave the region too (its budget); whoever goes on there reads what the loop's head reads
                    Edge::To(t) => { l.regs |= f.live_in[t].regs | end.dirty & f.stored(b, t); l.flags |= f.live_in[t].flags; if f.pos[t] <= f.pos[b] { l.regs |= end.dirty; if end.flags_dirty && f.live_in[t].flags != 0 { l.flags |= ALL << SOFT } } }
                }
            }
            f.live_out[b] = l;
            let mut dead = vec![false; ops.len()];
            let l = backward(ops, rules[b], &states, l, |_, _| {}, &mut dead);
            if l != f.live_in[b] { f.live_in[b] = l; again = true }
        }
    }
    // The kind of the flags on entry to a block has to hold for the flags that are really set: a dead setter leaves the older ones in place.
    fix_kinds(&r, &rules, &mut f);

    for b in 0..n { if f.pos[b] != usize::MAX { crate::flags::fuse(&mut r.blocks[b].ops, rules[b], f.at_start[b], f.live_out[b]); shorten(&mut r.blocks[b].ops, c.m64) } }
    let below = { let mut all: Vec<&mut Vec<Op>> = r.blocks.iter_mut().enumerate().filter(|(b, _)| f.pos[*b] != usize::MAX).map(|(_, x)| &mut x.ops).collect(); if c.careful { [0; 16] } else { crate::shorter::below(&mut all, c.m64) } };
    let wanted = wanted(&r, &f, c.m64);
    // The preserved registers as they are at the beginning: for whoever goes on after a jump out of here, and for the comparison at the return.
    let word = if c.m64 { Ty::I64 } else { Ty::I32 };
    let leaves = !c.careful && f.rpo.iter().any(|&b| f.header[b] || edges(&r.blocks[b].term).iter().any(|e| matches!(e, Edge::Exit(_))) || r.blocks[b].ops.iter().any(|o| matches!(o, Op::CallGuest(..) | Op::CallAny(..) | Op::JumpTable | Op::Check(_)) || c.m64 && matches!(o, Op::GuestReturn { .. })));
    let mut keep = 0u32; if !c.careful { for &b in &f.rpo { keep |= rules[b].changed; if leaves { for op in &r.blocks[b].ops { if let Op::Rset(q) = op { keep |= kept(c.m64) & (1u32 << q) } } } } if leaves { keep |= 1 << 4 } }
    f.live_in[0].regs |= keep as u64;
    let notes: Vec<_> = (0..n).map(|b| if f.pos[b] == usize::MAX { (Vec::new(), Vec::new(), Vec::new()) } else { notes(&r.blocks[b].ops, rules[b], f.at_start[b], f.live_out[b]) }).collect();
    let mut wants = Vec::new();
    for &b in &f.rpo { for (n, op) in r.blocks[b].ops.iter().enumerate() { if matches!(op, Op::ReloadCall) && notes[b].2[n].flags & ALL != 0 { wants.push(match &r.blocks[b].ops[n - 1] { Op::CallGuest(t, _) => Some(*t), _ => None }) } } }
    if r.gives { for &b in &f.rpo { for e in edges(&r.blocks[b].term) { if let Edge::Exit(t) = e { wants.push(Some(t)) } } if r.blocks[b].ops.iter().any(|o| matches!(o, Op::JumpTable)) { wants.push(None) } } }
    let (mut exits, refused) = refusals(&r, &f, c, exact, &notes);
    // first those that end the run (the division by zero; with exact checks all), then those where an access is tried again; behind each kind one block for its end
    let stops = refused.iter().filter(|g| g.2).count(); let kinds = [stops, refused.len() - stops]; let inner = kinds.iter().map(|&n| n + (n > 0) as usize).sum::<usize>() as u32;
    if stops > 0 { for n in exits.values_mut() { if *n >= stops { *n += 1 } } }
    // Locals: three parameters, then by type.
    let mut used = 0u64; let mut loops = false;
    for &b in &f.rpo { loops |= f.header[b]; for op in &r.blocks[b].ops { match op { Op::Rget(x) | Op::Rset(x) | Op::Below(x) => used |= 1u64 << *x as Reg, Op::Check(Check { base: Some((Tmp(_, t), _)), .. }) if *t >= OF_REGISTER => used |= 1u64 << (t - OF_REGISTER), _ => {} } } used |= f.live_in[b].regs }
    let mut next = 3u32; let mut decl: Vec<(u32, Ty)> = Vec::new(); let mut reg = [0; REGS];
    let mut take = |count: u32, ty: Ty| { let at = next; next += count; if count > 0 { decl.push((count, ty)) } at };
    let gprs = (used & 0xFFFF).count_ones(); let g = take(gprs, word); let x = take((used >> 16).count_ones(), Ty::V128);
    { let (mut g, mut x) = (g, x); for q in 0..REGS { if used >> q & 1 != 0 { if q < 16 { reg[q] = g; g += 1 } else { reg[q] = x; x += 1 } } } }
    // only what is used: the flags, the numbers for loops and for the check, the comparisons' operands
    let any = |p: fn(&Op) -> bool| f.rpo.iter().any(|&b| r.blocks[b].ops.iter().zip(&notes[b].1).any(|(o, dead)| !dead && p(o)));
    let small = take(4, Ty::I32); let big = take(3 + leaves as u32, Ty::I64); let out = big + 3;
    let apart = any(|o| matches!(o, Op::Compare { stack: false, .. })); let s32 = take(if apart { 2 } else { 0 }, Ty::I32); let s64 = take(if apart && c.m64 { 2 } else { 0 }, Ty::I64); let side = [s32, s32 + 1, s64, s64 + 1];
    let kept_at = take(keep.count_ones(), word); let mut saved = [0u32; 16]; { let mut n = kept_at; for q in 0..16 { if keep >> q & 1 != 0 { saved[q] = n; n += 1 } } }
    let aside = take(any(|o| matches!(o, Op::PutAside)) as u32, word);
    let mut low = [0; 16]; { let mut n = take(below.iter().filter(|&&d| d != 0).count() as u32, Ty::I32); for q in 0..16 { if below[q] != 0 { low[q] = n; n += 1 } } }
    let mut tmp = [0; 5];
    for ty in [Ty::I32, Ty::I64, Ty::F64, Ty::F32, Ty::V128] { tmp[ty as usize] = take(r.tmps[ty as usize] as u32, ty) }

    let mut e = Emit { r: &r, f: &f, c, o: Out { b: Vec::with_capacity(4096) }, labels: Vec::new(), nest: 0, hints: Vec::new(), slots: Vec::new(), slot, member, calls: Vec::new(), aside, any: false, rules: &rules, notes: &notes, out, inner, exact, saved, keep, below, low, wanted: &wanted, start, just_set: (usize::MAX, 0), just_set_at: 0, narrow: false, quiet: false, side, exits: &exits, here: (0, 0), slow: 0, reg, tmp, cc_op: small, budget: small + 1, x32: small + 2, y32: small + 3, cc_a: big, cc_b: big + 1, x64: big + 2 };
    if c.careful {
        e.get(0); e.mem(w::LOAD, 2, ctx::CONTROL); e.b(0x04); e.b(0x40); e.i64(STOP); e.b(0x0F); e.b(0x0B);
    } else {
        // Does the thread have to stop, or do the calls nest too deeply? From here on local 1 is the depth of what this region calls.
        // A function without loops and calls is soon over, and its caller looks.
        let calls = r.blocks.iter().any(|b| b.ops.iter().any(|o| matches!(o, Op::CallGuest(..) | Op::CallAny(..))));
        if calls || loops {
            e.get(0); e.mem(w::LOAD, 2, ctx::CONTROL); e.get(1); e.i32(MAX_DEPTH); e.b(w::GE_U); e.b(w::OR); e.hint(false); e.b(0x04); e.b(0x40);
            e.i32(start as i32); e.call(helper::PAUSE); e.b(0x0F); e.b(0x0B);
            if calls { e.get(1); e.i32(1); e.b(w::ADD); e.set(1) }
        }
    }
    count(9, e.o.b.len()); let n = e.o.b.len();
    e.load_state(f.live_in[0], true); count(10, e.o.b.len() - n);
    if loops { e.i32(LOOP_BUDGET); e.set(e.budget) }
    e.tree(0);
    // around that the exits for refused accesses
    let body = std::mem::take(&mut e.o.b); e.just_set.0 = usize::MAX;
    let mut code = Out { b: Vec::with_capacity(body.len() + 256) };
    code.u(decl.len() as u64); for (n, ty) in &decl { code.u(*n as u64); code.byte(ty.code()) }
    if leaves { code.b.extend([0x02, 0x40, 0x02, 0x7F]) }
    for _ in 0..inner { code.byte(0x02); code.byte(0x7F) }
    let front = code.b.len(); let hints: Vec<(usize, bool)> = e.hints.iter().map(|&(at, taken)| (front + at, taken)).collect(); let slots = e.slots.iter().map(|&(at, to, jump)| (front + at, to, jump)).collect();
    code.b.extend_from_slice(&body); code.byte(0x00);
    // each one goes on in the one behind it that writes back the most of what it has to
    let mut first = 0;
    for (kind, &count) in kinds.iter().enumerate() {
        let group = &refused[first..first + count]; first += count; if count == 0 { continue }
        for (n, &(dirty, flags, _)) in group.iter().enumerate() {
            let next = (n + 1..count).filter(|&k| group[k].0 & !dirty == 0 && group[k].1 <= flags).max_by_key(|&k| (group[k].0.count_ones() + 4 * group[k].1 as u32, std::cmp::Reverse(k)));
            let (done, too) = next.map_or((0, false), |k| (group[k].0, group[k].1));
            code.byte(0x0B);
            if dirty != done || flags != too { e.set(e.x32); e.store_regs(dirty & !done); if flags && !too { e.store_flags() } e.get(e.x32) }
            let far = next.unwrap_or(count) - n - 1; if far > 0 { e.b(0x0C); e.o.u(far as u64) }
            code.b.append(&mut e.o.b); e.just_set.0 = usize::MAX;
        }
        code.byte(0x0B); e.i32(start as i32); e.b(w::ADD);
        if kind == 0 { e.set(e.x32); e.get(0); e.get(e.x32); e.b(w::EXT_U); e.mem(w::STORE64, 3, ctx::RIP); e.i64(STOP); e.b(0x0F) } else { e.i64(JUMP - RETRY); e.set(e.out) }      // on to the end of way 0
        code.b.append(&mut e.o.b); e.just_set.0 = usize::MAX;
    }
    if leaves {
        if kinds[1] == 0 && kinds[0] > 0 { code.byte(0x00) }
        code.byte(0x0B); e.set(e.x32); e.get(0); e.get(e.x32); e.b(w::EXT_U); e.mem(w::STORE64, 3, ctx::RIP); e.b(0x0B);
        if c.m64 {
            e.get(0); e.i32(start as i32); e.mem(w::STORE, 2, ctx::FROM); e.get(0); e.i32(keep as i32); e.mem(w::STORE, 2, ctx::SAVED_MASK);
            for q in 0..16 { if keep >> q & 1 != 0 { e.get(0); e.get(e.saved[q]); e.mem(w::STORE64, 3, ctx::SAVED + 8 * q as u32) } }
            e.get(e.out);
        } else { e.get(0); e.i32(start as i32); e.i32(keep as i32); e.get(e.out); for q in 3..8 { if keep >> q & 1 != 0 { e.get(e.saved[q]) } else { e.i32(0) } } e.call(helper::LEAVE) }
         e.b(0x0F); code.b.append(&mut e.o.b); e.just_set.0 = usize::MAX; count(7, 1);
    }
    if !leaves && kinds[0] == 0 { code.byte(0x00) }
    count(8, code.b.len() - front - body.len());
    code.byte(0x0B);
    let _ = (status::DENIED, AF);
    let (mut calls, any) = (e.calls, e.any); calls.sort(); calls.dedup();
    (Function { code: code.b, hints, slots, calls, any }, wants)
}

/// The exits for refused accesses: what each has to write back, and which one every check takes. A register that is not newer than the CPU block
/// may be written all the same when its local holds the right value, so one exit serves many checks.
fn refusals(r: &Region, f: &Flow, c: &Config, exact: &crate::region::Exact, notes: &[(Vec<State>, Vec<bool>, Vec<Live>)]) -> (HashMap<(usize, usize), usize>, Vec<(u64, bool, bool)>) {
    const FLAGS: u64 = 1 << 63; let keep = kept(c.m64) as u64; let n = r.blocks.len();
    // forward: which locals hold their register's value on every way
    let through = |b: usize, mut valid: u64, note: &mut dyn FnMut(usize, u64)| { for (k, op) in r.blocks[b].ops.iter().enumerate() { if notes[b].1[k] { continue } note(k, valid); match op { Op::Rset(q) => valid |= 1 << q, Op::Reload => valid = notes[b].2[k].regs, Op::ReloadCall => valid = valid & keep | notes[b].2[k].regs, _ => {} } } valid };
    let mut at: Vec<u64> = vec![!0; n]; at[0] = f.live_in[0].regs; let mut again = true;
    while again { again = false; for &b in &f.rpo { let out = through(b, at[b], &mut |_, _| {}); for e in edges(&r.blocks[b].term) { if let Edge::To(t) = e { let new = at[t] & out; if new != at[t] { at[t] = new; again = true } } } } }
    let mut all: Vec<((usize, usize), u64, u64, bool)> = Vec::new();
    // the exact check knows for certain: it ends the run, and the kernel hears of it. The flags are wanted when anybody reads them from the beginning of the
    // instruction on, because it is begun again: SETcc and PUSHF have read them already when they come to their check.
    for &b in &f.rpo { let mut here = r.blocks[b].at; let mut wanted = f.live_in[b].flags; through(b, at[b], &mut |k, valid| { if let Op::At(a) = r.blocks[b].ops[k] { here = a; wanted = notes[b].2[k].flags } let s = &notes[b].0[k]; let flags = match &r.blocks[b].ops[k] { Op::Check(_) => s.flags_dirty && wanted != 0, Op::Deny => s.flags_dirty, _ => return }; let f = if flags { FLAGS } else { 0 }; all.push(((b, k), s.dirty | f, valid | s.dirty | f, c.careful || matches!(r.blocks[b].ops[k], Op::Deny) || exact.contains(&here))) }); }
    let mut order: Vec<usize> = (0..all.len()).collect(); order.sort_by_key(|&k| (!all[k].3, std::cmp::Reverse(all[k].1.count_ones())));
    let mut groups: Vec<(u64, u64, bool)> = Vec::new(); let mut exits = HashMap::with_capacity(all.len());
    for k in order {
        let (at, need, may, stop) = all[k];
        let g = match groups.iter().position(|g| g.2 == stop && (g.0 | need) & !(g.1 & may) == 0) { Some(g) => { groups[g].0 |= need; groups[g].1 &= may; g } None => { groups.push((need, may, stop)); groups.len() - 1 } };
        exits.insert(at, g);
    }
    (exits, groups.iter().map(|g| (g.0 & !FLAGS, g.0 & FLAGS != 0, g.2)).collect())
}

/// By block: registers whose `Op::Below` is read there or further on before they are written.
fn wanted(r: &Region, f: &Flow, m64: bool) -> Vec<u16> {
    let keep = kept(m64) as u16; let mut all = vec![0u16; r.blocks.len()]; let mut again = true;
    while again { again = false; for &b in f.rpo.iter().rev() {
        let mut l = 0; for e in edges(&r.blocks[b].term) { if let Edge::To(t) = e { l |= all[t] } }
        for op in r.blocks[b].ops.iter().rev() { match op { Op::Below(q) => l |= 1 << q, Op::Rset(q) if *q < 16 => l &= !(1 << q), Op::Reload => l = 0, Op::ReloadCall => l &= keep, _ => {} } }
        if l != all[b] { all[b] = l; again = true }
    } }
    all
}
fn fix_kinds(r: &Region, rules: &[Rules], f: &mut Flow) {
    let n = r.blocks.len(); let mut kind: Vec<Option<Kind>> = vec![None; n]; kind[0] = Some(Kind::Varies);
    let dead: Vec<Vec<bool>> = (0..n).map(|b| if f.pos[b] == usize::MAX { Vec::new() } else { notes(&r.blocks[b].ops, rules[b], f.at_start[b], f.live_out[b]).1 }).collect();
    let mut again = true;
    while again {
        again = false;
        for k in 0..f.rpo.len() {
            let b = f.rpo[k]; let Some(start) = kind[b] else { continue };
            let out = forward(&r.blocks[b].ops, State { kind: start, ..f.at_start[b] }, Some(&dead[b])).kind;
            for e in edges(&r.blocks[b].term) { if let Edge::To(t) = e { let new = match kind[t] { None => out, Some(o) if o == out => o, _ => Kind::Varies }; if kind[t] != Some(new) { kind[t] = Some(new); again = true } } }
        }
    }
    for b in 0..n { if let Some(k) = kind[b] { f.at_start[b].kind = k } }
}

/// A function that only calls the region `at` through the table.
pub fn through_table(at: u32, slot: u32) -> Function {
    let mut o = Out { b: vec![0, 0x20, 0, 0x20, 1, 0x41] }; o.i(at as i32 as i64); o.byte(0x41); let slots = vec![(o.b.len(), at, 0)]; o.fixed(slot as i32); o.b.extend([0x11, 0, 0, 0x0B]);
    Function { code: o.b, hints: Vec::new(), slots, calls: Vec::new(), any: false }
}
/// A module's first function: guest calls to an address that is only known now (`flags`: they are handed over). It looks into a small table in the thread
/// block, slot 0 looks further.
fn any_call(m64: bool, flags: bool) -> Vec<u8> {
    let mut o = Out { b: Vec::new() }; let get = |o: &mut Out, n: u8| o.b.extend([0x20, n]); let mem = |o: &mut Out, op: u8, align: u8, at: u32| { o.b.extend([op, align]); o.u(at as u64) };
    let number = |o: &mut Out, op: u8, v: i64| { o.byte(op); o.i(v) }; let bits = crate::op::LOOKUP_BITS as i64;
    o.b.extend([2, 1, 0x7E, 1, 0x7F]);                                                            // locals: 3: the entry, 4: the count
    if !m64 { get(&mut o, 0); get(&mut o, 2); o.byte(w::EXT_U); mem(&mut o, w::STORE64, 3, ctx::RIP) }
    if !flags { get(&mut o, 0); number(&mut o, 0x41, cc::LOST as i64); mem(&mut o, w::STORE, 2, ctx::CC_OP) }
    get(&mut o, 0); get(&mut o, 0); mem(&mut o, w::LOAD, 2, ctx::SAMPLES); number(&mut o, 0x41, -1); o.byte(w::ADD); o.b.extend([0x22, 4]); mem(&mut o, w::STORE, 2, ctx::SAMPLES);
    get(&mut o, 4); number(&mut o, 0x41, 0); o.byte(w::LE_S); o.b.extend([0x04, 0x40]); get(&mut o, 0); get(&mut o, 2); o.b.extend([0x10, helper::SAMPLE, 0x04, 0x40, 0x42, 0x7F, 0x0F, 0x0B, 0x0B]);     // it says stop: RIP is the target already
    get(&mut o, 0); get(&mut o, 1); number(&mut o, 0x41, 0);
    get(&mut o, 2); number(&mut o, 0x41, bits); o.byte(w::SHR_U); get(&mut o, 2); o.byte(w::XOR); number(&mut o, 0x41, (1 << bits) - 1); o.byte(w::AND); number(&mut o, 0x41, 3); o.byte(w::SHL); get(&mut o, 0); o.byte(w::ADD);
    mem(&mut o, w::LOAD64, 3, ctx::LOOKUP); o.b.extend([0x22, 3]); number(&mut o, 0x42, 32); o.byte(0x88); o.byte(w::WRAP); number(&mut o, 0x41, 0);
    get(&mut o, 3); number(&mut o, 0x42, 0xFFFF_FFFF); o.byte(0x83);
    if m64 { get(&mut o, 0); mem(&mut o, w::LOAD64, 3, ctx::RIP) } else { get(&mut o, 2); o.byte(w::EXT_U) }
    o.byte(0x51); o.byte(w::SELECT); o.b.extend([0x11, 0, 0, 0x0B]); o.b
}

/// Every function takes the CPU block's address, the call depth and the guest address it is called for (0: see RIP; 1: the same, and it is a jump),
/// and returns the next guest address, STOP, or JUMP minus a slot.
/// A module of these functions, exported as "f0", "f1" and so on. All helpers are imported, so a helper's number is its function's number.
/// The second list: where in the module numbers of table slots stand, by guest address (position with the highest bit for a jump, address).
pub fn module(functions: &[Function], m64: bool, flags: bool) -> (Vec<u8>, Vec<(u32, u32)>) {
    let mut m = Out { b: b"\0asm\x01\0\0\0".to_vec() };
    let mut section = |id: u8, f: &dyn Fn(&mut Out)| { let mut s = Out { b: Vec::new() }; f(&mut s); m.byte(id); m.u(s.b.len() as u64); m.b.extend_from_slice(&s.b) };
    const I: u8 = 0x7F; const L: u8 = 0x7E; const N: u64 = helper::COUNT as u64; let count = functions.len() as u64 + 1;       // the first one is `any_call`
    // type 0: a region; the others: the helpers, by number
    let types: [(&[u8], u8); 1 + helper::COUNT as usize] = [(&[I, I, I], L), (&[L, I], I), (&[I, L, L], I), (&[I], I), (&[I, L, I], I), (&[I, L, I], I), (&[I, I], I), (&[L, L], L), (&[L, L], L), (&[I, I, I], I), (&[I, I, I], I), (&[I, I, L, L], L), (&[I], L), (&[I, I, L, L], L), (&[I, I, I, L, I, I, I, I, I], L), (&[I, I], I)];
    section(1, &|s| { s.u(types.len() as u64); for (p, r) in types { s.byte(0x60); s.u(p.len() as u64); s.b.extend_from_slice(p); s.byte(1); s.byte(r) } });
    section(2, &|s| {
        s.u(2 + N);
        for h in 0..helper::COUNT { s.b.extend_from_slice(b"\x01e\x02h"); s.byte(b'0' + h); s.byte(0); s.u(1 + h as u64) }
        s.b.extend_from_slice(b"\x01e\x01m\x02\x03"); s.u(1); s.u(65536);
        s.b.extend_from_slice(b"\x01e\x01t\x01\x70\x00"); s.u(2);
    });
    section(3, &|s| { s.u(count); for _ in 0..count { s.u(0) } });
    section(7, &|s| { s.u(count - 1); for n in 0..count - 1 { let name = format!("f{n}"); s.u(name.len() as u64); s.b.extend_from_slice(name.as_bytes()); s.byte(0); s.u(N + 1 + n) } });
    if functions.iter().any(|f| !f.hints.is_empty()) { section(0, &|s| {
        s.b.extend_from_slice(b"\x19metadata.code.branch_hint"); s.u(functions.iter().filter(|f| !f.hints.is_empty()).count() as u64);
        for (n, f) in functions.iter().enumerate().filter(|(_, f)| !f.hints.is_empty()) {
            s.u(N + 1 + n as u64); s.u(f.hints.len() as u64); for &(at, taken) in &f.hints { s.u(at as u64); s.byte(1); s.byte(taken as u8) }
        }
    }) }
    let mut s = Out { b: Vec::new() }; let mut slots = Vec::new();
    s.u(count); let c = if functions.iter().any(|f| f.any) { any_call(m64, flags) } else { vec![0, 0, 0x0B] }; s.u(c.len() as u64); s.b.extend_from_slice(&c);
    for f in functions { s.u(f.code.len() as u64); slots.extend(f.slots.iter().map(|&(at, to, jump)| ((s.b.len() + at) as u32 | jump << 31, to))); s.b.extend_from_slice(&f.code) }
    m.byte(10); m.u(s.b.len() as u64); for p in &mut slots { p.0 += m.b.len() as u32 } m.b.extend_from_slice(&s.b); (m.b, slots)
}
#[allow(dead_code)] fn _unused(f: &Flow) { let _ = (&f.preds, &f.idom); }
