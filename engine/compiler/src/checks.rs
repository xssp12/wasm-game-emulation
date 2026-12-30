//! Which checks of the page table a region needs at all.
//!
//! The rights of a page only shrink while this thread runs nothing of the region: whoever takes a right away makes every thread of the address
//! space leave its compiled code (engine.mjs). So a range that was allowed once stays allowed for as long as the region runs, over blocks, loops
//! and guest calls, and an access needs a check of its own only when no earlier one on EVERY way to it covers it. For that the values of the
//! registers are followed through the region: an address is "this value plus that number".

use crate::flow::Flow;
use crate::lower::Part;
use crate::op::{kept, Op};
use crate::region::Region;
use std::collections::HashMap;

/// A value: where it was made (block and value number there), and what was added since.
type Val = (u64, i64);
const fn name(block: usize, number: u32) -> u64 { (block as u64) << 40 | number as u64 }

fn find(parts: &[Part], number: u32) -> Option<(usize, usize)> {
    let p = parts.iter().rposition(|p| p.base <= number)?; let r = number - parts[p].base; (r < 16).then_some((p, r as usize))
}
struct Values { at: Vec<Vec<[Val; 16]>> }        // block, part -> the registers at its beginning
impl Values {
    fn of(&self, r: &Region, b: usize, number: u32) -> Val { match find(&r.blocks[b].parts, number) { Some((p, q)) => self.at[b][p][q], None => (name(b, number), 0) } }
    fn end(&self, r: &Region, b: usize, part: usize, reg: usize) -> Val { let (n, d) = r.blocks[b].parts[part].end[reg]; let v = self.of(r, b, n); (v.0, v.1.wrapping_add(d)) }
}

fn values(r: &Region, f: &Flow, m64: bool) -> Values {
    let keep = kept(m64);
    let n = r.blocks.len(); let mut v = Values { at: r.blocks.iter().enumerate().map(|(b, x)| x.parts.iter().map(|p| std::array::from_fn(|q| (name(b, p.base + q as u32), 0))).collect()).collect() };
    let mut out: Vec<Option<[Val; 16]>> = vec![None; n]; let mut fixed = vec![0u16; n];        // fixed: registers whose value differs from way to way
    fixed[0] = 0xFFFF; let mut again = true;
    while again {
        again = false;
        for &b in &f.rpo {
            let own = &r.blocks[b]; let mut now: Vec<[Val; 16]> = Vec::with_capacity(own.parts.len().max(1));
            let mut first = [(0, 0); 16]; let base = own.parts.first().map_or(0, |p| p.base);
            for (q, x) in first.iter_mut().enumerate() {
                let mut seen: Option<Val> = None;
                if fixed[b] >> q & 1 == 0 { for &p in &f.preds[b] { if let Some(o) = &out[p] { match seen { None => seen = Some(o[q]), Some(s) if s == o[q] => {} _ => { fixed[b] |= 1 << q; break } } } } }
                *x = if fixed[b] >> q & 1 != 0 { (name(b, base + q as u32), 0) } else { seen.unwrap_or((name(b, base + q as u32), 0)) };
            }
            now.push(first); v.at[b].truncate(1); if v.at[b].is_empty() { v.at[b].push(first) } else { v.at[b][0] = first }
            for p in 1..own.parts.len() {
                let next = std::array::from_fn(|q| if own.parts[p].after_call && keep >> q & 1 != 0 { v.end(r, b, p - 1, q) } else { (name(b, own.parts[p].base + q as u32), 0) });
                v.at[b].push(next);
            }
            let end = if own.parts.is_empty() { first } else { std::array::from_fn(|q| v.end(r, b, own.parts.len() - 1, q)) };
            if out[b] != Some(end) { out[b] = Some(end); again = true }
        }
    }
    v
}

struct Seen { block: usize, op: usize, lo: i64, hi: i64, write: bool }

/// Takes out the checks that others cover. Returns for every block that ends with a return of the guest function which of the preserved registers
/// are NOT known to be as they were when the region was entered.
pub fn spare(r: &mut Region, f: &Flow, m64: bool) -> Vec<u32> {
    let v = values(r, f, m64); let word = if m64 { 8 } else { 4 };
    let changed = (0..r.blocks.len()).map(|b| { let Some(Op::GuestReturn { more, .. }) = r.blocks[b].ops.last() else { return 0 }; if r.blocks[b].parts.is_empty() || v.at[b].len() != r.blocks[b].parts.len() { return kept(m64) }
        (0..16).filter(|&q| kept(m64) >> q & 1 != 0 && { let (a, e) = (v.at[0][0][q], v.end(r, b, r.blocks[b].parts.len() - 1, q)); e.0 != a.0 || e.1 != a.1 + if q == 4 { word + *more as i64 } else { 0 } }).fold(0, |m, q| m | 1 << q) }).collect();
    let stack = |n: u64| { let (b, k) = ((n >> 40) as usize, n as u32); find(&r.blocks[b].parts, k).is_some_and(|(_, q)| q == 4) };
    let mut all: Vec<Seen> = Vec::new(); let mut table: HashMap<(u64, u64, u8, u32), Vec<usize>> = HashMap::new(); let mut gone: Vec<(usize, usize)> = Vec::new();
    // the dominator tree, parents first; what a block has seen counts for the blocks below it
    enum Step { In(usize), Out(Vec<(u64, u64, u8, u32)>) }
    let mut work = vec![Step::In(0)];
    while let Some(s) = work.pop() {
        let b = match s { Step::Out(keys) => { for k in keys { table.get_mut(&k).unwrap().pop(); } continue } Step::In(b) => b };
        let mut mine = Vec::new(); let mut nest = 0;
        for (n, op) in r.blocks[b].ops.iter().enumerate() {
            match op { Op::If(_) => nest += 1, Op::End => nest -= 1, _ => {} }
            let Op::Check(c) = op else { continue };
            let (sb, sx, scale, seg) = c.sym; let vb = if sb == 0 { (0, 0) } else { v.of(r, b, sb) }; let vx = if sx == 0 { (0, 0) } else { v.of(r, b, sx) };
            let key = (vb.0, vx.0, scale, if seg == 0 { 0 } else { (b as u32) << 12 | c.part << 2 | seg as u32 }); let lo = c.lo.wrapping_add(vb.1).wrapping_add(vx.1 << scale); let hi = lo + c.size as i64;
            let list = table.entry(key).or_default(); let own = sb != 0 && stack(vb.0);
            let cover = list.iter().rev().copied().find(|&k| { let s = &all[k]; (s.write || !c.write || own || s.block == b) && hi.max(s.hi) - lo.min(s.lo) <= 4096 });
            match cover {
                Some(k) => { let s = &mut all[k]; s.lo = s.lo.min(lo); s.hi = s.hi.max(hi); s.write |= c.write; gone.push((b, n)) }
                None => { all.push(Seen { block: b, op: n, lo, hi, write: c.write }); if nest == 0 { list.push(all.len() - 1); mine.push(key) } }
            }
            // where it began, to widen it afterwards
            if cover.is_none() { all.last_mut().unwrap().lo = lo }
        }
        work.push(Step::Out(mine)); for &k in &f.kids[b] { work.push(Step::In(k)) }
    }
    for (b, n) in gone { r.blocks[b].ops[n] = Op::Nop }
    for s in all {
        let blocks_sym = { let Op::Check(c) = &r.blocks[s.block].ops[s.op] else { unreachable!() }; c.sym };
        let shift = { let (sb, sx, scale, _) = blocks_sym; let vb = if sb == 0 { 0 } else { v.of(r, s.block, sb).1 }; let vx = if sx == 0 { 0 } else { v.of(r, s.block, sx).1 }; vb.wrapping_add(vx << scale) };
        let Op::Check(c) = &mut r.blocks[s.block].ops[s.op] else { unreachable!() }; c.lo = s.lo.wrapping_sub(shift); c.size = (s.hi - s.lo) as u32; c.write = s.write;
    }
    changed
}
