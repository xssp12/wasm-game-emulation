//! From an address to a region: the blocks reachable without leaving the function, lowered, with the edges between them.

use crate::decode::{decode, Bad, Insn};
use crate::lower::{w, Flow, Low, Part, Pushed};
use crate::op::{ctx, Back, Op, Tmp, Ty, JUMP, LOOKUP_BITS};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};

/// What is known of the program beyond a region.
pub struct Known {
    /// Beginnings of guest functions: the targets of calls.
    pub functions: BTreeSet<u32>,
    /// By return address: how many bytes the function called there took off the stack besides, when that was not as expected.
    pub pops: HashMap<u32, u32>,
    /// By function: the same as its code says it.
    pub takes: HashMap<u32, Option<u32>>,
    /// By address: does the code there read flags that it did not set?
    pub reads: HashMap<u32, bool>,
    /// Functions whose callers read flags that the function set. The calling convention has nothing like it; hand-written code may.
    pub returns: HashSet<u32>,
    /// Hand the flags over at calls through a pointer too: some function reads them.
    pub hand: bool,
    /// Instructions whose accesses the short check often does not answer (the last page of a mapping, above all): they ask the helper on the spot.
    pub exact: Exact,
    /// By address of a call or jump through a pointer: where it went when the interpreter was there; empty when it is not known or too many.
    pub targets: Box<dyn Fn(u32) -> Vec<u32>>,
}
/// Does the code at an address read arithmetic flags before it has set all of them? In doubt: yes.
pub fn reads_flags<F: FnMut(u32) -> Option<u8>>(at: u32, seen: &mut HashMap<u32, bool>, m64: bool, fetch: &mut F) -> bool { reads(at, seen, &mut vec![], m64, fetch) != Some(false) }
/// None: in doubt, because it calls itself, too many are open, or its code cannot be read yet. That is not noted: it holds only for the way we came here, and the answer shall not depend on
/// which function was asked about first (kept translations rely on it).
fn reads<F: FnMut(u32) -> Option<u8>>(at: u32, seen: &mut HashMap<u32, bool>, open: &mut Vec<u32>, m64: bool, fetch: &mut F) -> Option<bool> {
    if let Some(&r) = seen.get(&at) { return Some(r) } if open.len() > 6 || open.contains(&at) { return None }
    open.push(at); let r = reads_inside(at, seen, open, m64, fetch); open.pop();
    if let Some(r) = r { seen.insert(at, r); } r
}
fn reads_inside<F: FnMut(u32) -> Option<u8>>(at: u32, seen: &mut HashMap<u32, bool>, open: &mut Vec<u32>, m64: bool, fetch: &mut F) -> Option<bool> {
    let mut to = at; let mut doubt = false;
    let r = (|| { for _ in 0..80 {
        let Ok(i) = decode(to, m64, fetch) else { doubt = true; return true };        // that page may still come
        if i.vex { return true }
        match i.op {
            // ADD OR AND SUB XOR CMP, TEST, NEG, MUL and the rest of their group, shifts by a constant, COMISS: they set all (or leave some undefined)
            0x000..=0x03F if i.op & 7 < 6 => return matches!(i.op >> 3, 2 | 3),
            0x080..=0x083 => return matches!(i.ext(), 2 | 3),
            0x084 | 0x085 | 0x0A8 | 0x0A9 | 0x069 | 0x06B | 0x1AF | 0x12E | 0x12F | 0x0D0 | 0x0D1 if !matches!(i.op, 0x0D0 | 0x0D1) || i.ext() >= 4 => return false,
            0x0C0 | 0x0C1 if i.ext() >= 4 && i.imm & 31 != 0 => return false,
            0x0F6 | 0x0F7 if i.ext() != 2 => return false,
            // moves, stack, addresses, strings, vectors and floating point; INC, DEC and BT set only some
            0x050..=0x05F | 0x068 | 0x06A | 0x086..=0x08E | 0x090 | 0x098 | 0x099 | 0x0A0..=0x0A5 | 0x0AA..=0x0AD | 0x0B0..=0x0BF | 0x0C6 | 0x0C7 | 0x0C9 | 0x0F6 | 0x0F7 | 0x0FC | 0x1B6 | 0x1B7 | 0x1BE | 0x1BF | 0x11E | 0x11F | 0x1A3 | 0x1C8..=0x1CF => {}
            0x110..=0x118 | 0x128..=0x12D | 0x150..=0x17F | 0x1C2 | 0x1C4..=0x1C6 | 0x1D0..=0x1FE => {}
            0x040..=0x04F if !m64 => {}
            0x0FE => {}
            0x0FF if matches!(i.ext(), 0 | 1 | 6) => {}
            0x0FF if i.ext() == 2 => {}          // through a pointer: they are not handed on there, and whoever reads them is heard (`cc::LOST`)
            0x0D8..=0x0DF if i.mem.is_some() || matches!(i.op, 0x0D8 | 0x0D9 | 0x0DC | 0x0DD | 0x0DE) => {}
            0x063 if m64 => {}
            0x0E8 => if copies_return(i.target(), m64, fetch).is_none() { match reads(i.target(), seen, open, m64, fetch) { Some(false) => {} Some(true) => return true, None => { doubt = true; return true } } },
            0x0E9 | 0x0EB => { to = i.target(); continue }
            0x0C2 | 0x0C3 => return false,         // whether the caller reads them is known at the call (`returns`)
            _ => return true,
        }
        to = i.next();
    } true })();
    if doubt { None } else { Some(r) }
}
/// Where accesses have the exact check, because the short one often does not answer there: places in the program (from -> to), and what the interpreter
/// has noted for single instructions.
#[derive(Default)]
pub struct Exact(std::collections::BTreeMap<u32, u32>, pub Option<Box<dyn Fn(u32) -> bool>>);
impl Exact {
    pub fn insert(&mut self, mut from: u32, mut to: u32) {
        while let Some((&a, &b)) = self.0.range(..=to).next_back() { if b < from { break } self.0.remove(&a); from = from.min(a); to = to.max(b); }
        self.0.insert(from, to);
    }
    pub fn contains(&self, at: &u32) -> bool { self.0.range(..=*at).next_back().is_some_and(|(_, to)| at < to) || self.1.as_ref().is_some_and(|f| f(*at)) }
}
impl Default for Known { fn default() -> Known { Known { functions: BTreeSet::new(), pops: HashMap::new(), takes: HashMap::new(), reads: HashMap::new(), returns: HashSet::new(), hand: false, exact: Exact::default(), targets: Box::new(|_| Vec::new()) } } }
/// Does a loop begin at this address: can the way lead from here to a jump back to here?
pub fn loops<F: FnMut(u32) -> Option<u8>>(at: u32, m64: bool, fetch: &mut F) -> bool {
    let mut seen: HashSet<u32> = HashSet::new(); let mut work = vec![at];
    while let Some(mut to) = work.pop() { while seen.len() < 2000 && seen.insert(to) {
        let Ok(i) = decode(to, m64, fetch) else { break };
        let t = match next_of(&i, m64) { Next::Go => None, Next::Jump(t) => { if t == at && i.at >= at { return true } to = t; continue } Next::Cond(t) => Some(t), Next::Leave => break };
        if let Some(t) = t { if t == at && i.at >= at { return true } work.push(t) }
        to = i.next();
    } }
    false
}
/// Is the function at this address short, and does it call nobody? Up to 24 instructions, jumps only forward. Then it goes into the module of its callers,
/// again and again: a call inside a module costs a fraction of one through the table, and the browser may put it in the caller's place.
pub fn short<F: FnMut(u32) -> Option<u8>>(at: u32, m64: bool, fetch: &mut F) -> bool {
    let (mut to, mut far) = (at, at);
    for _ in 0..24 {
        let Ok(i) = decode(to, m64, fetch) else { return false };
        match next_of(&i, m64) {
            Next::Go => if i.op == 0x0E8 && copies_return(i.target(), m64, fetch).is_none() || i.op == 0x0FF && i.ext() == 2 || matches!(i.op, 0x105 | 0x0CD) { return false },
            Next::Cond(t) => { if t <= i.at { return false } far = far.max(t) }
            Next::Jump(t) => { if t <= i.at || t - i.at > 256 { return false } far = far.max(t); }
            Next::Leave => { if !matches!(i.op, 0x0C2 | 0x0C3) { return false } if far <= i.at { return true } }
        }
        to = i.next();
    }
    false
}
/// The operand of the first return instruction that is found in a function.
fn taken<F: FnMut(u32) -> Option<u8>>(at: u32, m64: bool, fetch: &mut F) -> Option<u32> {
    let mut at = at;
    for _ in 0..400 {
        let i = decode(at, m64, fetch).ok()?;
        match i.op { 0x0C3 => return Some(0), 0x0C2 => return Some(i.imm as u32 & 0xFFFF), 0x0E9 | 0x0EB => at = i.target(), 0x0FF if i.ext() == 4 => return None, 0x0F4 | 0x10B => return None, _ => at = i.next() }
    }
    None
}

/// Where control goes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Edge { To(usize), Exit(u32) }
#[derive(Clone, Debug)]
pub enum Term {
    Jump(Edge),
    /// An i32 is on the stack: not zero = the first edge.
    Cond(Edge, Edge),
    /// The block's code has already left the region.
    Gone,
}
#[derive(Clone)]
pub struct Block { pub at: u32, pub ops: Vec<Op>, pub term: Term, pub parts: Vec<Part> }
pub struct Region {
    /// The first one is where the guest function begins.
    pub blocks: Vec<Block>,
    pub tmps: [u16; 5], pub ranges: Vec<(u32, u32)>, pub insns: u32,
    /// Not everything fitted in.
    pub full: bool,
    /// It is a loop in a function and no more.
    pub looping: bool,
    /// Its callers read flags that it sets.
    pub gives: bool,
    /// Functions that are called without their caller's flags, because they do not read them.
    pub silent: Vec<u32>,
    /// Where the guest function begins that this is or is a part of; 0: not known.
    pub function: u32,
}

/// The next depth of nested guest calls that starts over from the run loop instead of using more of the host's stack.
pub const MAX_DEPTH: i32 = 600;

#[derive(Clone, Copy)]
pub struct Limits { pub insns: usize, pub single: bool }

enum Next { Go, Jump(u32), Cond(u32), Leave }
fn next_of(i: &Insn, m64: bool) -> Next {
    match i.op {
        0x070..=0x07F | 0x180..=0x18F | 0x0E0..=0x0E3 => Next::Cond(i.target()),
        0x0E9 | 0x0EB => Next::Jump(i.target()),
        0x0C2 | 0x0C3 | 0x0CA | 0x0CB | 0x0CC | 0x0CF | 0x0F1 | 0x0F4 | 0x10B | 0x1FF | 0x1B9 => Next::Leave,
        0x0CD if i.imm as u8 != 0x80 => Next::Leave,
        0x105 if !m64 => Next::Leave,
        0x0FF if matches!(i.ext(), 3 | 4 | 5 | 7) => Next::Leave,
        _ => Next::Go,
    }
}

/// What a region is made of.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    /// The guest function that begins at the address.
    Function,
    /// The address is inside a function, where the interpreter was. When it is in a loop: this loop and no more. The function may be compiled too, or
    /// never be worth it. Otherwise: what follows, up to `REST` instructions.
    /// The number: where that function begins, 0 when it is not known.
    Inside(u32),
}
const REST: usize = 300;

/// Builds the region that starts at `entry`. An error: it cannot be read there.
/// A jump to the beginning of a known function is a tail call and not followed.
pub fn build<F: FnMut(u32) -> Option<u8>>(entry: u32, kind: Kind, m64: bool, limits: Limits, known: &mut Known, fetch: &mut F) -> Result<Region, Bad> {
    let Known { functions, pops, takes, reads, returns, hand, targets, .. } = known; let function = if let Kind::Inside(f) = kind { f } else { entry };
    // code inside a function cannot know whether what it only passes on is wanted
    let returns_flags = if !returns.contains(&0) && (function == 0 || !returns.contains(&function)) { 0 } else if kind == Kind::Function { crate::op::ALL } else { crate::op::ALL << crate::flow::SOFT };
    if kind == Kind::Function && !limits.single { functions.insert(entry); }
    // where a call through a pointer went so far, and whether flags have to be handed over
    let reads = std::cell::RefCell::new(reads); let silent = std::cell::RefCell::new(BTreeSet::new());
    let direct_reads = |t: u32, fetch: &mut F| { let r = returns.contains(&t) || returns.contains(&0) || reads_flags(t, &mut reads.borrow_mut(), m64, fetch); if !r { silent.borrow_mut().insert(t); } r };
    let seen = |at: &[u32], fetch: &mut F| { let mut to: Vec<u32> = at.iter().flat_map(|&a| targets(a)).collect(); to.sort(); to.dedup(); to.truncate(4); let flags = *hand || to.iter().any(|&t| direct_reads(t, fetch)); (to, flags) };
    // Pass 1: find the instructions and the places control can arrive at.
    let mut insns: BTreeMap<u32, Insn> = BTreeMap::new();
    let mut starts: BTreeSet<u32> = BTreeSet::new();
    // jumps through a pointer into this same function (what a `switch` becomes), as far as the interpreter has seen them
    let mut inner: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut work: VecDeque<u32> = [entry].into(); starts.insert(entry); let mut full = false; let mut tails = Vec::new();
    while let Some(start) = work.pop_front() {
        let mut at = start;
        loop {
            if insns.contains_key(&at) { if at != start { /* ran into known code */ } break; }
            if insns.len() >= limits.insns { full = true; break; }
            let i = match decode(at, m64, fetch) { Ok(i) => i, Err(e) => { if at == entry { return Err(e); } break; } };
            insns.insert(at, i);
            let mut arrive = |to: u32, work: &mut VecDeque<u32>| { if starts.insert(to) { work.push_back(to) } };
            match next_of(&i, m64) {
                _ if limits.single => break,
                Next::Go => {}
                Next::Jump(t) => { if !functions.contains(&t) || t == entry { arrive(t, &mut work) } else { tails.push(t) } break; }
                Next::Cond(t) => { arrive(i.next(), &mut work); arrive(t, &mut work); break; }
                Next::Leave => {
                    if i.op == 0x0FF && i.ext() == 4 { let to: Vec<u32> = targets(i.at).into_iter().filter(|t| !functions.contains(t) && t.abs_diff(entry) < 1 << 17).collect(); if !to.is_empty() { for &t in &to { arrive(t, &mut work) } inner.insert(i.at, to); } }
                    break;
                }
            }
            at = i.next();
        }
    }
    let mut looping = false;
    if matches!(kind, Kind::Inside(_)) && !limits.single {
        // the blocks from which the way leads back here
        let next = |start: u32| -> (Vec<u32>, Vec<u32>) { let mut own = Vec::new(); let mut at = start; loop { let Some(i) = insns.get(&at) else { return (own, vec![]) }; own.push(at);
            match next_of(i, m64) { Next::Go => {} Next::Jump(t) => return (own, vec![t]), Next::Cond(t) => return (own, vec![t, i.next()]), Next::Leave => return (own, inner.get(&at).cloned().unwrap_or_default()) }
            at = i.next(); if starts.contains(&at) { return (own, vec![at]) } } };
        let mut before: HashMap<u32, Vec<u32>> = HashMap::new(); for &s in &starts { for t in next(s).1 { before.entry(t).or_default().push(s) } }
        // (from a jump back only: an outer loop comes here too, but that one has its own beginning)
        let mut work: Vec<u32> = before.get(&entry).into_iter().flatten().copied().filter(|&p| p >= entry).collect(); looping = !work.is_empty(); let mut keep: HashSet<u32> = work.iter().copied().chain([entry]).collect();
        while let Some(b) = work.pop() { if b != entry { for &p in before.get(&b).into_iter().flatten() { if keep.insert(p) { work.push(p) } } } }
        if looping { let own: HashSet<u32> = keep.iter().flat_map(|&s| next(s).0).collect(); insns.retain(|a, _| own.contains(a)); starts.retain(|s| keep.contains(s)); full = false }
        else if insns.len() > REST { return build(entry, kind, m64, Limits { insns: REST, ..limits }, known, fetch) }
    }
    starts.extend(tails.into_iter().filter(|t| insns.contains_key(t)));      // it is here all the same
    // Pass 2: one block per start that has an instruction. (Overlapping instructions each get their own block.)
    let mut number: HashMap<u32, usize> = HashMap::new();
    let mut order = vec![entry];
    number.insert(entry, 0);
    for &s in &starts { if s != entry && insns.contains_key(&s) { number.insert(s, order.len()); order.push(s); } }
    let edge = |t: u32| if limits.single { Edge::Exit(t) } else { number.get(&t).map_or(Edge::Exit(t), |&n| Edge::To(n)) };
    let mut low = Low::new(m64); low.single = limits.single; let mut stubs = Vec::new();
    let mut blocks = Vec::with_capacity(order.len()); let mut extra: Vec<Block> = Vec::new();
    // How many bytes a function takes off the stack besides the return address: what was seen at this very call, else what its code says, else 4 when the
    // caller puts 4 back at once (functions that return a structure).
    let mut more = |i: &Insn, to: Option<u32>, fetch: &mut F| -> u32 {
        if let Some(&n) = pops.get(&i.next()) { return n }
        if let Some(n) = to.and_then(|t| *takes.entry(t).or_insert_with(|| taken(t, m64, fetch))) { return n }
        match decode(i.next(), m64, fetch) { Ok(j) if !m64 && j.op == 0x083 && j.ext() == 5 && j.mem.is_none() && j.rm == 4 && j.imm == 4 => 4, _ => 0 }
    };
    'blocks: for &start in &order {
        low.start_block();
        let mut at = start;
        let term = loop {
            let Some(i) = insns.get(&at) else { break Term::Jump(Edge::Exit(at)) };
            // How position-independent 32-bit code learns where it is: a function that copies its return address into a register. No call is needed.
            if let (0x0E8, false, false, Some((r, end))) = (i.op, m64, limits.single, if i.op == 0x0E8 { copies_return(i.target(), m64, fetch) } else { None }) {
                low.o(Op::At(i.at)); low.i32(i.next() as i32); low.write(r, 4, 1); stubs.push((i.target(), end)); at = i.next(); if starts.contains(&at) { break Term::Jump(edge(at)); } continue;
            }
            let flow = low.insn(i);
            match flow {
                Flow::Next => {}
                Flow::Jump(t) => break Term::Jump(edge(t)),
                Flow::Cond(t) => break Term::Cond(edge(t), edge(i.next())),
                // one instruction alone: a call only goes to its target; whoever runs next goes on from there
                Flow::Call(t, _) if limits.single => break Term::Jump(Edge::Exit(t)),
                Flow::CallTo(v, _) if limits.single => { jump_to(&mut low, v); break Term::Gone }
                // the callee may change everything, then the block goes on
                Flow::Call(t, p) => {
                    functions.insert(t);
                    // A stub that only jumps through a pointer (how calls into other libraries are linked) is done here
                    match stub(t, m64, fetch) {
                        Some(j) => { stubs.push((t, j.next())); low.inside = true; let Flow::JumpTo(v) = low.insn(&j) else { unreachable!() }; low.inside = false; { let s = seen(&[j.at, i.next()], fetch); call(&mut low, None, Some(v), i, p, more(i, None, fetch), s.1, s.0) } }
                        None => call(&mut low, Some(t), None, i, p, more(i, Some(t), fetch), direct_reads(t, fetch), Vec::new()),
                    }
                }
                Flow::CallTo(v, p) => { let s = seen(&[i.next()], fetch); call(&mut low, None, Some(v), i, p, more(i, None, fetch), s.1, s.0) }
                Flow::JumpTo(v) => {
                    // one comparison for each place where it went so far; the last block does the rest
                    let to: Vec<usize> = inner.get(&i.at).into_iter().flatten().filter_map(|t| number.get(t).copied()).collect(); if to.is_empty() { jump_to(&mut low, v); break Term::Gone }
                    let word = low.wsize(); let next = order.len() + extra.len(); let is = |low: &mut Low, b: usize| { low.o(Op::Aside); low.k(order[b] as i64, word); low.a(w::EQ, word); low.end_part() };
                    low.get(v); low.o(Op::PutAside); is(&mut low, to[0]); blocks.push(Block { at: start, ops: std::mem::take(&mut low.ops), term: Term::Cond(Edge::To(to[0]), Edge::To(next)), parts: std::mem::take(&mut low.parts) });
                    for (k, &b) in to.iter().enumerate().skip(1) { low.start_block(); is(&mut low, b); extra.push(Block { at: i.at, ops: std::mem::take(&mut low.ops), term: Term::Cond(Edge::To(b), Edge::To(next + k)), parts: std::mem::take(&mut low.parts) }) }
                    low.start_block(); low.o(Op::Aside); let v = low.keep(low.word()); jump_to(&mut low, v); low.end_part(); extra.push(Block { at: i.at, ops: std::mem::take(&mut low.ops), term: Term::Gone, parts: std::mem::take(&mut low.parts) });
                    continue 'blocks
                }
                Flow::Return(v, _) if limits.single => { low.o(Op::Flush); if v.0 == Ty::I64 { store_rip(&mut low, None, Some(v)); low.i64(JUMP) } else { low.get(v); low.b(w::EXT_U) } low.o(Op::Return); break Term::Gone }
                Flow::Return(v, n) => { low.o(Op::GuestReturn { to: v, more: n, flags: returns_flags }); break Term::Gone }
                Flow::Stop => { low.o(Op::Unreachable); break Term::Gone }
            }
            at = i.next();
            if limits.single || starts.contains(&at) { break Term::Jump(edge(at)); }
        };
        low.end_part(); let ops = std::mem::take(&mut low.ops);
        blocks.push(Block { at: start, ops, term, parts: std::mem::take(&mut low.parts) });
    }
    blocks.extend(extra); let mut ranges = ranges(&insns); ranges.extend(stubs);
    let count = insns.len() as u32;
    // No block may leave the region for an instruction that the region has: that would compile the rest of the function again and again.
    let missing = blocks.iter().any(|b| matches!(b.term, Term::Jump(Edge::Exit(t)) if insns.contains_key(&t)));
    assert!(limits.single || !missing, "a block of {entry:x} leaves its region for no reason");
    let silent = silent.take().into_iter().collect();
    Ok(Region { gives: returns_flags != 0, silent, function, blocks, tmps: low.most, ranges, insns: count, full, looping })
}

fn ranges(insns: &BTreeMap<u32, Insn>) -> Vec<(u32, u32)> {
    let mut out: Vec<(u32, u32)> = Vec::new();
    for i in insns.values() {
        let end = i.at as u64 + i.len as u64;
        match out.last_mut() { Some(r) if r.1 >= i.at => r.1 = r.1.max(end.min(u32::MAX as u64) as u32), _ => out.push((i.at, end.min(u32::MAX as u64) as u32)) }
    }
    out
}

/// Pushes the table slot of the region at a guest address that is only known now: a small direct-mapped table in the thread block.
/// Slot 0 is the function that looks further.
fn look_up(low: &mut Low, v: Tmp) {
    low.get(v); if v.0 == Ty::I64 { low.b(w::WRAP) } let t = low.keep(Ty::I32);
    low.get(t); low.i32(LOOKUP_BITS as i32); low.b(w::SHR_U); low.get(t); low.b(w::XOR); low.i32((1 << LOOKUP_BITS) - 1); low.b(w::AND); low.i32(3); low.b(w::SHL);
    low.o(Op::Cpu); low.b(w::ADD); low.o(Op::M(w::LOAD64, 3, ctx::LOOKUP)); let e = low.keep(Ty::I64);
    low.get(e); low.i64(32); low.a(w::SHR_U, 8); low.b(w::WRAP); low.i32(0);
    low.get(e); low.i64(0xFFFF_FFFF); low.a(w::AND, 8); low.get(v); if v.0 == Ty::I32 { low.b(w::EXT_U) } low.a(w::EQ, 8); low.b(w::SELECT);
}
fn store_rip(low: &mut Low, to: Option<u32>, v: Option<Tmp>) {
    low.o(Op::Cpu);
    match (to, v) { (Some(t), _) => low.i64(t as i64), (_, Some(v)) => { low.get(v); if v.0 == Ty::I32 { low.b(w::EXT_U) } } _ => {} }
    low.o(Op::M(w::STORE64, 3, ctx::RIP));
}
fn jump_to(low: &mut Low, v: Tmp) {
    low.o(Op::Flush); store_rip(low, None, Some(v));
    low.i64(JUMP); look_up(low, v); low.o(Op::JumpTable);
}
/// A guest call is a WebAssembly call. It comes back with the address behind the call when the guest function did what every compiler relies on: it
/// took off the stack what was expected, and the registers that a function has to preserve are as they were. Whoever is called makes sure of that
/// (`flow.rs`, GuestReturn). Anything else (a longjmp, a signal, a stop) ends this region too.
fn call(low: &mut Low, to: Option<u32>, v: Option<Tmp>, i: &Insn, p: Pushed, more: u32, flags: bool, seen: Vec<u32>) {
    low.o(Op::FlushCall { flags }); low.o(Op::Cpu); low.get(p.sp); low.o(if low.m64 { Op::M(w::STORE64, 3, ctx::GPR + 32) } else { Op::M(w::STORE, 2, ctx::GPR + 32) });
    let back = Back { to: i.next(), local: p.back, more };
    match (to, v) {
        (Some(t), _) => low.o(Op::CallGuest(t, back)),
        (_, Some(v)) => low.o(Op::CallAny(v, back, seen)),
        _ => unreachable!(),
    }
    low.o(Op::ReloadCall); low.next_part(true);
    if more > 0 { low.move_sp(more as i64) }
}
/// Does the function at this address only copy its return address into a register? Then: which one, and where the function ends.
fn copies_return<F: FnMut(u32) -> Option<u8>>(at: u32, m64: bool, fetch: &mut F) -> Option<(u8, u32)> {
    let i = decode(at, m64, fetch).ok()?; let r = decode(i.next(), m64, fetch).ok()?; let m = i.mem?;
    (i.op == 0x08B && i.size == 4 && m.base == Some(4) && m.index.is_none() && m.disp == 0 && m.seg == 0 && i.reg != 4 && r.op == 0x0C3 && !r.osize16).then_some((i.reg, r.next()))
}
/// Is there nothing at this address but a jump through a pointer in memory?
fn stub<F: FnMut(u32) -> Option<u8>>(at: u32, m64: bool, fetch: &mut F) -> Option<Insn> {
    let mut i = decode(at, m64, fetch).ok()?;
    if i.op == 0x11E { i = decode(i.next(), m64, fetch).ok()? }           // ENDBR
    (i.op == 0x0FF && i.ext() == 4 && i.mem.is_some()).then_some(i)
}
