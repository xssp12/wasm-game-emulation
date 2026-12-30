//! Comparisons whose flags are read only by the conditions that follow at once: they need no flags at all, only their two operands.

use crate::flow::{notes, Live, Rules, State};
use crate::op::{cc, Op, CF};

/// Can the condition be made from the operands alone, on the stack in their order, with one comparison?
fn simple(op: u8, c: u8) -> bool {
    let (kind, size) = (op & !3, 1u8 << (op & 3)); let n = c >> 1;
    match kind { cc::SUB => matches!(n, 1..=3) || matches!(n, 6 | 7) && size >= 4, cc::LOGIC => matches!(n, 2 | 4 | 6 | 7), cc::INC | cc::DEC => n == 2 || n == 4 && size >= 4, _ => false }
}
/// Rewrites a block's operations: flag work that nobody needs goes, and comparisons as above get a form of their own. `start` and `out` as in `flow::notes`.
pub fn fuse(ops: &mut [Op], rules: Rules, start: State, out: Live) {
    let (_, dead, live) = notes(ops, rules, start, out);
    for n in 0..ops.len() { if dead[n] { ops[n] = Op::Nop } }
    let mut begin = 0;
    for n in 0..ops.len() {
        if matches!(ops[n], Op::FlagsBegin) { begin = n; continue }
        let (op, carry) = match ops[n] { Op::Flags(k) if k & !3 != cc::FCMP && k & !3 != cc::SHIFT => (k, true), Op::FlagsKeepCarry(k) => (k, false), _ => continue };
        if op & !3 == cc::SHIFT || op & !3 == cc::BITS { continue }
        let marks: Vec<usize> = (begin..n).filter(|&m| matches!(ops[m], Op::Operand(_))).collect(); if marks.len() != if carry { 2 } else { 1 } { continue }
        // who reads them?
        let mut readers = Vec::new(); let mut fine = live[n].flags != 0 && (carry || live[n].any() & CF == 0);
        let mut m = n + 1; let mut wanted = live[n].flags;       // `wanted`: from the beginning of the instruction on; a refused access begins it again
        while fine && m < ops.len() {
            match &ops[m] {
                Op::At(_) => wanted = live[m].flags,
                Op::Check(_) if wanted != 0 => fine = false,
                Op::Cond(c) => { if !carry && matches!(c >> 1, 0 | 1 | 3 | 6 | 7) { fine = false } readers.push((m, *c)); if live[m].flags == 0 && !ops[m + 1..].iter().take_while(|o| !matches!(o, Op::At(_))).any(|o| matches!(o, Op::Check(_))) { break } }
                Op::FlagBits(_) | Op::Flush | Op::FlushCall { .. } | Op::Deny | Op::GuestReturn { .. } | Op::FlagsMerge { .. } | Op::FlagsKeepCarry(_) | Op::Reload | Op::ReloadCall if live[m - 1].flags != 0 => fine = false,
                Op::Flags(_) => fine = false,
                _ => {}
            }
            m += 1;
        }
        if !fine || m == ops.len() || readers.is_empty() { continue }
        let stack = readers.len() == 1 && simple(op, readers[0].1) && ops[n + 1..readers[0].0].iter().all(|o| matches!(o, Op::Nop | Op::At(_) | Op::FlagsEnd));
        for &(m, c) in &readers { ops[m] = Op::Holds { cc: c, op, stack } }
        if op & !3 == cc::LOGIC { for o in &mut ops[marks[0]..=marks[1]] { *o = Op::Nop } } else { for &m in &marks { ops[m] = Op::Nop } }
        ops[n] = Op::Compare { op, stack }; ops[begin] = Op::Nop;
        if let Some(e) = ops[n..].iter().position(|o| matches!(o, Op::FlagsEnd)) { ops[n + e] = Op::Nop }
    }
}
