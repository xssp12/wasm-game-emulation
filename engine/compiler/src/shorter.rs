//! The same code with fewer instructions: every instruction of WebAssembly costs room in the browser's machine code, too.
//!
//! All of this works inside one block, when it is settled which checks stay (`checks.rs`) and which flags are needed (`flags.rs`).

use crate::lower::w;
use crate::op::{Op, Reg, Tmp, Ty};

const SP: Reg = 4;

/// How many values an operation takes from the stack and leaves on it. None: not known, or it is no plain calculation.
fn effect(op: &Op) -> Option<(usize, usize)> {
    Some(match op {
        Op::Get(_) | Op::Rget(_) | Op::Below(_) | Op::I32(_) | Op::I64(_) | Op::F64(_) | Op::V(_) | Op::Cpu | Op::Depth | Op::Aside | Op::Cond(_) | Op::FlagBits(_) | Op::Holds { stack: false, .. } => (0, 1),
        Op::Set(_) | Op::Rset(_) | Op::PutAside => (1, 0),
        Op::Tee(_) | Op::Operand(_) => (1, 1),
        Op::Nop | Op::At(_) | Op::Check(_) | Op::FlagsBegin | Op::FlagsEnd => (0, 0),
        Op::M(0x28..=0x35, ..) | Op::Ms(0..=10 | 92 | 93, ..) => (1, 1),
        Op::M(0x36..=0x3E, ..) | Op::Ms(11, ..) => (2, 0),
        Op::B(b) => match b {
            0x1A => (1, 0), 0x1B => (3, 1),
            0x45 | 0x50 | 0x67..=0x69 | 0x79..=0x7B | 0x8B..=0x91 | 0x99..=0x9F | 0xA7..=0xC4 => (1, 1),
            0x46..=0x4F | 0x51..=0x66 | 0x6A..=0x78 | 0x7C..=0x8A | 0x92..=0x98 | 0xA0..=0xA6 => (2, 1),
            _ => return None,
        },
        _ => return None,
    })
}
/// Has an operation no effect but its value? (A load is one of these: whether it is allowed was checked before, and by an operation of its own.)
fn pure(op: &Op) -> bool { matches!(op, Op::Get(_) | Op::Rget(_) | Op::I32(_) | Op::I64(_) | Op::F64(_) | Op::V(_) | Op::Cpu | Op::Cond(_) | Op::FlagBits(_) | Op::Holds { .. } | Op::Operand(_) | Op::M(0x28..=0x35, ..) | Op::B(0x1B | 0x45..=0x6C | 0x71..=0x7E | 0x83..=0xA7 | 0xAC | 0xAD | 0xB2..=0xC4)) }

/// Where the expression begins whose value is on top of the stack behind `end`. None: something in it is not known.
fn begin(ops: &[Op], end: usize) -> Option<usize> {
    let mut need = 1; let mut n = end + 1;
    while need > 0 { if n == 0 { return None } n -= 1; if matches!(ops[n], Op::At(_)) { return None } let (takes, gives) = effect(&ops[n])?; if gives > need { return None } need = need - gives + takes; }
    Some(n)
}

/// The access whose address is on top of the stack behind operation `n`.
fn user(ops: &[Op], n: usize) -> Option<usize> {
    let mut depth = 1;
    for (m, o) in ops.iter().enumerate().skip(n + 1) { let (takes, gives) = effect(o)?; if takes >= depth { return (depth == takes && matches!(o, Op::M(..) | Op::Ms(..))).then_some(m) } depth = depth - takes + gives }
    None
}
/// Accesses below the address in a register (locals below a frame pointer) need an addition each, since an access cannot have a negative offset.
/// Where that is worth it the register gets a second local with its value minus a constant, `Op::Below`. Returns these constants by register, 0: none.
/// (The sum does not wrap: what a check allowed never lies in the first page.)
pub fn below(blocks: &mut [&mut Vec<Op>], m64: bool) -> [i32; 16] {
    let find = |ops: &[Op], n: usize| -> Option<(Reg, i32, usize, usize)> {        // register, distance, last operation of the address, the access
        let Op::Rget(r) = ops[n] else { return None }; let next = |mut n: usize| { n += 1; while matches!(ops.get(n), Some(Op::Nop)) { n += 1 } n };
        let mut a = next(n); if r >= 16 { return None } if m64 { if !matches!(ops.get(a), Some(Op::B(w::WRAP))) { return None } a = next(a) }
        let Some(Op::I32(k)) = ops.get(a) else { return None }; let b = next(a); if !matches!(ops.get(b), Some(Op::B(w::ADD))) || !(-2048..0).contains(k) { return None }
        let u = user(ops, b)?; let (Op::M(_, _, off) | Op::Ms(_, _, off)) = ops[u] else { return None }; (off < 1024).then_some((r, *k, b, u))
    };
    let (mut uses, mut sets, mut far) = ([0; 16], [0; 16], [0; 16]);
    for ops in blocks.iter() { for n in 0..ops.len() { match ops[n] { Op::Rset(r) if r < 16 => sets[r as usize] += 1, Op::Rget(_) => if let Some((r, k, ..)) = find(ops, n) { uses[r as usize] += 1; far[r as usize] = far[r as usize].min(k) }, _ => {} } } }
    let far: [i32; 16] = std::array::from_fn(|r| if uses[r] * 7 > (sets[r] + 1) * 13 + 7 { -far[r] } else { 0 });
    if far == [0; 16] { return far }
    for ops in blocks.iter_mut() { for n in 0..ops.len() { if let Some((r, k, last, u)) = find(ops, n) { let d = far[r as usize]; if d != 0 {
        ops[n] = Op::Below(r); for o in &mut ops[n + 1..=last] { *o = Op::Nop } if let Op::M(_, _, off) | Op::Ms(_, _, off) = &mut ops[u] { *off += (k + d) as u32 }
    } } } }
    far
}

/// Values that are worked out and thrown away.
pub fn unused(ops: &mut [Op]) {
    for mut d in 0..ops.len() {
        while matches!(ops[d], Op::B(w::DROP)) {
            let Some(p) = (0..d).rev().find(|&p| !matches!(ops[p], Op::Nop)) else { break };
            if let Op::Tee(t) = ops[p] { ops[p] = Op::Set(t); ops[d] = Op::Nop; break }
            if !pure(&ops[p]) { break }
            match effect(&ops[p]) {
                Some((0, 1)) => { ops[p] = Op::Nop; ops[d] = Op::Nop }
                Some((1, 1)) => { ops[d] = Op::Nop; ops[p] = Op::B(w::DROP); d = p }
                Some((2, 1)) => {       // the second operand goes, then the first one
                    let Some(from) = begin(ops, p - 1) else { break };
                    if !ops[from..p].iter().all(|o| pure(o) || matches!(o, Op::Nop)) { break }
                    for o in &mut ops[from..p] { *o = Op::Nop } ops[p] = Op::Nop; ops[d] = Op::Nop; ops[from] = Op::B(w::DROP); d = from;
                }
                _ => break,
            }
        }
    }
}

/// A local that is set on the way and never read.
pub fn idle(ops: &mut [Op]) {
    for p in 0..ops.len() {
        let Op::Tee(t) = ops[p] else { continue };
        let mut end = p + 1; while end < ops.len() && !matches!(ops[end], Op::At(_)) { end += 1 }
        if !ops[p + 1..end].iter().any(|o| match o { Op::Get(x) => *x == t, Op::Check(c) => c.base.is_some_and(|b| b.0 == t), Op::CallGuest(_, b) => b.local == t, Op::CallAny(x, b, _) => *x == t || b.local == t, Op::GuestReturn { to, .. } => *to == t, _ => false }) { ops[p] = Op::Nop }
    }
}
/// A value that is put aside while others are pushed, and is needed once behind them: the others are pushed first.
pub fn in_order(ops: &mut [Op]) {
    for p in 1..ops.len() {
        let Op::Set(t) = ops[p] else { continue };
        let mut end = p + 1; while end < ops.len() && !matches!(ops[end], Op::At(_)) { end += 1 }
        let mut start = p; while start > 0 && !matches!(ops[start - 1], Op::At(_)) { start -= 1 }
        let uses = |o: &Op| match o { Op::Get(x) | Op::Tee(x) | Op::Set(x) => *x == t, Op::Check(c) => c.base.is_some_and(|b| b.0 == t), Op::CallGuest(_, b) => b.local == t, Op::CallAny(x, b, _) => *x == t || b.local == t, Op::GuestReturn { to, .. } => *to == t, _ => false };
        if ops[start..end].iter().filter(|o| uses(o)).count() != 2 { continue }
        let Some(g) = (p + 1..end).find(|&g| matches!(ops[g], Op::Get(x) if x == t)) else { continue };
        // between the two: only copies of registers and locals, constants and simple arithmetic
        if !ops[p + 1..g].iter().all(|o| matches!(o, Op::Nop | Op::Get(_) | Op::Rget(_) | Op::I32(_) | Op::I64(_) | Op::Cpu | Op::B(w::ADD | w::SUB | w::SHL | w::AND | w::WRAP | 0x7C | 0x7D | 0x86))) { continue }
        let mut height = 0; let mut below = false; for o in &ops[p + 1..g] { let (a, b) = effect(o).unwrap(); if a > height { below = true; break } height = height - a + b }
        if below { continue }
        let Some(from) = begin(ops, p - 1) else { continue };
        let safe = |o: &Op| match o { Op::Rset(_) => false, Op::Tee(x) | Op::Set(x) => !ops[p + 1..g].iter().any(|y| matches!(y, Op::Get(z) if z == x)), _ => true };
        if !ops[from..p].iter().all(safe) { continue }
        ops[p] = Op::Nop; ops[g] = Op::Nop; ops[from..g].rotate_left(p - from);
    }
}

/// The stack pointer moves with every PUSH and POP. Between two places where its value has to be right (a check that can stop here, a call, the
/// end of the block) it moves once, and the accesses get offsets.
pub fn stack_pointer(ops: Vec<Op>, m64: bool) -> Vec<Op> {
    enum Kind { Move(i64, Option<Tmp>), Read(i64, Option<usize>), Right }
    struct Event { from: usize, to: usize, kind: Kind }
    if ops.iter().filter(|o| matches!(o, Op::Rset(SP))).count() == 0 { return ops }
    let next = |mut n: usize| { n += 1; while matches!(ops.get(n), Some(Op::Nop)) { n += 1 } n };
    let number = |n: usize| match ops.get(n) { Some(Op::I32(k)) => Some(*k as i64), Some(Op::I64(k)) => Some(*k), _ => None };
    let mut events: Vec<Event> = Vec::new(); let mut n = 0; let mut flags = false;
    while n < ops.len() {
        let mut to = n;
        match &ops[n] {
            // what serves the flags only may still go as a whole, and never looks at the CPU block's stack pointer
            Op::FlagsBegin => flags = true, Op::FlagsEnd => flags = false,
            Op::Rget(SP) => {
                let a = next(n); let (tee, b) = if let Some(Op::Tee(t)) = ops.get(a) { (Some(*t), next(a)) } else { (None, a) };
                // a sum with a constant?
                let sum = |b: usize| number(b).and_then(|k| { let c = next(b); match ops.get(c) { Some(Op::B(w::ADD | 0x7C)) => Some((k, c)), Some(Op::B(w::SUB | 0x7D)) => Some((-k, c)), _ => None } });
                let mut kind = None;
                if let Some((k, c)) = sum(b) { let d = next(c); if matches!(ops.get(d), Some(Op::Rset(SP))) { kind = Some(Kind::Move(k, tee)); to = d } }
                if kind.is_none() {
                    let (mut k, mut last) = (0, n);
                    if tee.is_none() {
                        let b = if matches!(ops.get(a), Some(Op::B(w::WRAP))) { last = a; next(a) } else { a };
                        if let Some((x, c)) = sum(b) { k = x; last = c }
                    }
                    kind = Some(Kind::Read(k, user(&ops, last))); to = last;
                }
                events.push(Event { from: n, to, kind: kind.unwrap() });
            }
            Op::Rset(SP) | Op::Check(_) | Op::Deny | Op::Flush | Op::FlushCall { .. } | Op::Reload | Op::ReloadCall | Op::GuestReturn { .. } | Op::CallGuest(..) | Op::CallAny(..) | Op::JumpTable | Op::Return | Op::Unreachable | Op::Call(_)
                | Op::If(_) | Op::Else | Op::End | Op::Block | Op::Br(_) | Op::BrIf(_) | Op::B(0x02..=0x11) if !flags => events.push(Event { from: n, to: n, kind: Kind::Right }),
            _ => {}
        }
        n = to + 1;
    }
    events.push(Event { from: ops.len(), to: ops.len(), kind: Kind::Right });
    let word = if m64 { Ty::I64 } else { Ty::I32 };
    let mut ops = ops; let mut before: Vec<(usize, Vec<Op>)> = Vec::new();          // what to put in front of an operation
    let step = |k: i64| if word == Ty::I64 { vec![Op::Rget(SP), Op::I64(k), Op::B(0x7C), Op::Rset(SP)] } else { vec![Op::Rget(SP), Op::I32(k as i32), Op::B(w::ADD), Op::Rset(SP)] };
    let mut first = 0; let mut floor = 0;
    while first < events.len() {
        let mut end = first; while !matches!(events[end].kind, Kind::Right) { end += 1 }
        let part = &events[first..end]; let (from, till) = (floor, events[end].from); first = end + 1; floor = till + 1;
        let Some(m0) = part.iter().find(|e| matches!(e.kind, Kind::Move(..))) else { continue };
        let m1 = part.iter().rfind(|e| matches!(e.kind, Kind::Move(..))).unwrap();
        // it moves at the beginning of the instruction with the first change, and at the end of the one with the last
        let start = (from..m0.from).rev().find(|&n| matches!(ops[n], Op::At(_))).map_or(from, |n| n + 1);
        let stop = (m1.to + 1..till).find(|&n| matches!(ops[n], Op::At(_))).unwrap_or(till);
        let mut now = 0; let mut low = 0; for e in part { if let Kind::Move(k, _) = e.kind { now += k; low = low.min(now) } } let total = now;
        let folds = |x: i64, user: &Option<usize>, ops: &[Op]| user.is_some_and(|u| match &ops[u] { Op::M(_, _, off) | Op::Ms(_, _, off) => (0..4096).contains(&(*off as i64 + x)), _ => false });
        let cost = |base: i64| { let mut now = 0; let mut c = if base != 0 { 7 } else { 0 } + if base != total { 7 } else { 0 };
            for e in part { let here = if e.from < start || e.from >= stop { None } else { Some(now - base) }; match &e.kind { Kind::Move(k, tee) => { now += k; if let (Some(x), true) = (here, tee.is_some()) { if x != 0 { c += 3 } } } Kind::Read(k, user) => if let Some(x) = here { let x = x + k; if x != 0 && !folds(x, user, &ops) { c += 3 } }, Kind::Right => {} } } c };
        let base = [0, total, low].into_iter().min_by_key(|&b| cost(b)).unwrap();
        if base != 0 { before.push((start, step(base))) }
        if base != total { before.push((stop, step(total - base))) }
        now = 0;
        for e in part {
            let x = if e.from < start { 0 } else if e.from >= stop { 0 } else { now - base };
            match &e.kind {
                Kind::Move(k, tee) => {
                    now += k; let mut new = Vec::new();
                    if let Some(t) = tee { new.push(Op::Rget(SP)); if x != 0 { if word == Ty::I64 { new.extend([Op::I64(x), Op::B(0x7C)]) } else { new.extend([Op::I32(x as i32), Op::B(w::ADD)]) } } new.push(Op::Set(*t)) }
                    let mut new = new.into_iter(); for o in &mut ops[e.from..=e.to] { *o = new.next().unwrap_or(Op::Nop) } debug_assert!(new.next().is_none());
                }
                Kind::Read(k, user) => {
                    if e.from < start || e.from >= stop { continue }
                    let mut sum = x + k; if folds(sum, user, &ops) { match &mut ops[user.unwrap()] { Op::M(_, _, off) | Op::Ms(_, _, off) => { *off = (*off as i64 + sum) as u32; sum = 0 } _ => {} } }
                    let wrap = ops[e.from..=e.to].iter().any(|o| matches!(o, Op::B(w::WRAP)));
                    let mut new = vec![Op::Rget(SP)]; if wrap { new.push(Op::B(w::WRAP)) }
                    if sum != 0 { if word == Ty::I64 && !wrap { new.extend([Op::I64(sum), Op::B(0x7C)]) } else { new.extend([Op::I32(sum as i32), Op::B(w::ADD)]) } }
                    let room = e.to + 1 - e.from;
                    if new.len() <= room { let mut new = new.into_iter(); for o in &mut ops[e.from..=e.to] { *o = new.next().unwrap_or(Op::Nop) } }
                    else { for o in &mut ops[e.from..=e.to] { *o = Op::Nop } before.push((e.from, new)) }
                }
                Kind::Right => {}
            }
        }
    }
    if before.is_empty() { return ops }
    before.sort_by_key(|b| b.0);
    let mut out = Vec::with_capacity(ops.len() + 8 * before.len()); let mut b = before.into_iter().peekable();
    for (n, op) in ops.into_iter().enumerate() { while b.peek().is_some_and(|x| x.0 == n) { out.extend(b.next().unwrap().1) } out.push(op) }
    for x in b { out.extend(x.1) }
    out
}
