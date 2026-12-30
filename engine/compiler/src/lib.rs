//! A compiler from x86 and x86-64 machine code to WebAssembly that runs in the page itself.
//!
//! `decode` finds the parts of an instruction, `lower` / `sse` / `fpu` say what it does, `region` collects the code reachable inside one
//! function with its loops, and `flow` turns that into one WebAssembly function with the guest's registers in locals.

pub mod checks;
pub mod decode;
pub mod flags;
pub mod flow;
pub mod fpu;
pub mod lower;
pub mod op;
pub mod region;
pub mod shorter;
pub mod sse;
pub mod vex;

use std::collections::HashMap;

/// A compiler for one address space and one thread's table.
pub struct Compiler { pub m64: bool, pub pages: u32, slots: HashMap<u32, u32>, next_slot: u32, pub known: region::Known, group: Vec<flow::Function>, members: HashMap<u32, u32>, extra: std::collections::VecDeque<u32>, short: HashMap<u32, bool>, #[allow(dead_code)] out: Vec<u8>, #[allow(dead_code)] info: Vec<u32>, #[allow(dead_code)] marks: Vec<(u32, u32)> }
/// What a region was made of.
pub struct Made { pub ranges: Vec<(u32, u32)>, pub insns: u32, pub full: bool, pub looping: bool, /// Functions that have to give back their flags and did not know it (0: any function at all).
    pub wants: Vec<u32>, /// The same, whether it was known or not.
    pub needs: Vec<u32>, /// Does it give back its flags? And functions that it calls without its flags, because they do not read them.
    pub gives: bool, pub silent: Vec<u32>, /// Functions that it calls at known addresses.
    pub calls: Vec<u32> }
/// No short functions are added to a module of so many.
const MOST_MEMBERS: usize = 160;

impl Compiler {
    pub fn new(m64: bool, pages: u32, first_slot: u32) -> Compiler { Compiler { m64, pages, slots: HashMap::new(), next_slot: first_slot, known: region::Known::default(), group: Vec::new(), members: HashMap::new(), extra: Default::default(), short: HashMap::new(), out: Vec::new(), info: Vec::new(), marks: Vec::new() } }
    pub fn slot(&mut self, at: u32) -> u32 { let n = &mut self.next_slot; *self.slots.entry(at).or_insert_with(|| { *n += 1; *n - 1 }) }
    /// A module with this region alone, and the guest addresses it was made from.
    pub fn compile<F: FnMut(u32) -> Option<u8>>(&mut self, at: u32, careful: bool, max_insns: usize, fetch: &mut F) -> Result<(Vec<u8>, Vec<(u32, u32)>, u32), decode::Bad> {
        self.group.clear(); let m = self.add(at, region::Kind::Inside(0), careful, max_insns, fetch)?; Ok((self.finish().0, m.ranges, m.insns))
    }
    /// The module of all regions added since the last one, and where in it numbers of table slots stand (`flow::module`).
    pub fn finish(&mut self) -> (Vec<u8>, Vec<(u32, u32)>) { let m = flow::module(&self.group, self.m64, self.known.hand); self.group.clear(); self.members.clear(); self.extra.clear(); m }
    /// The regions of the next module, in the order in which they will be added: they can call each other directly.
    pub fn member(&mut self, at: u32) { let n = self.members.len() as u32; self.members.insert(at, n); }
    /// A short function that one of the regions added so far calls: it has to be added too, next.
    pub fn extra(&mut self) -> Option<u32> { self.extra.pop_front() }
    /// One of them cannot be made: a function that calls it through the table takes its place.
    pub fn missing(&mut self, at: u32) { let n = self.slot(at); self.group.push(flow::through_table(at, n)); }
    /// Adds a region to the module being made.
    pub fn add<F: FnMut(u32) -> Option<u8>>(&mut self, at: u32, kind: region::Kind, careful: bool, max_insns: usize, fetch: &mut F) -> Result<Made, decode::Bad> {
        let limits = region::Limits { insns: if careful { 1 } else { max_insns }, single: careful };
        let r = region::build(at, kind, self.m64, limits, &mut self.known, fetch)?;
        let mut made = Made { ranges: r.ranges.clone(), insns: r.insns, full: r.full, looping: r.looping, wants: Vec::new(), needs: Vec::new(), gives: r.gives, silent: r.silent.clone(), calls: Vec::new() };
        let config = flow::Config { m64: self.m64, pages: self.pages, careful };
        let Compiler { slots, next_slot, known, members, extra, short, m64, .. } = self;
        let mut slot = |t: u32| *slots.entry(t).or_insert_with(|| { *next_slot += 1; *next_slot - 1 });
        let mut member = |t: u32| { if let Some(&n) = members.get(&t) { return Some(n) } if members.len() >= MOST_MEMBERS || !*short.entry(t).or_insert_with(|| region::short(t, *m64, fetch)) { return None } let n = members.len() as u32; members.insert(t, n); extra.push_back(t); Some(n) };
        let (f, wants) = flow::compile(r, &config, &known.exact, &mut member, &mut slot); made.calls = f.calls.clone(); self.group.push(f);
        for w in wants { let w = w.unwrap_or(0); if w == 0 || self.known.functions.contains(&w) { made.needs.push(w); if self.known.returns.insert(w) { made.wants.push(w) } } }
        Ok(made)
    }
}

// ---- the interface to JavaScript ----
#[cfg(target_arch = "wasm32")]
mod page {
    use super::*;
    #[link(wasm_import_module = "env")]
    extern "C" {
        /// Copies the 4 KiB of guest page `page` to `to`; 0 when the page may not be executed.
        fn fetch_page(page: u32, to: *mut u8) -> i32;
        /// Where the call or jump through a pointer at `at` went when the interpreter was there: up to `room` addresses; the count, 0 also when there were more.
        fn targets(at: u32, to: *mut u32, room: u32) -> u32;
        /// Did the instruction at this address touch the last page before a gap?
        fn slow(at: u32) -> i32;
    }
    static mut C: Option<Compiler> = None;
    #[allow(static_mut_refs)]
    fn c() -> &'static mut Compiler { unsafe { C.as_mut().unwrap() } }

    #[no_mangle] pub extern "C" fn init(m64: i32, pages: u32, first_slot: u32) { let mut c = Compiler::new(m64 != 0, pages, first_slot); c.known.exact.1 = Some(Box::new(|at| unsafe { slow(at) != 0 })); c.known.targets = Box::new(|at| { let mut t = [0u32; 8]; let n = unsafe { targets(at, t.as_mut_ptr(), MOST_TARGETS) }; t[..n as usize].to_vec() }); unsafe { C = Some(c) } }
    /// Calls through a pointer that went to no more functions than this compare the address with them first.
    const MOST_TARGETS: u32 = 4;
    #[no_mangle] pub extern "C" fn member(at: u32) { c().member(at) }
    #[no_mangle] pub extern "C" fn missing(at: u32) { c().missing(at) }
    #[no_mangle] pub extern "C" fn slot(at: u32) -> u32 { c().slot(at) }
    #[no_mangle] pub extern "C" fn slots() -> u32 { c().next_slot }
    /// The next short function that has to be added to this module; 0: none.
    #[no_mangle] pub extern "C" fn extra() -> u32 { c().extra().unwrap_or(0) }
    /// Is this known to be where a guest function begins?
    #[no_mangle] pub extern "C" fn is_function(at: u32) -> i32 { c().known.functions.contains(&at) as i32 }
    /// The function called just before `back` took `more` bytes off the stack besides its return address.
    #[no_mangle] pub extern "C" fn pops(back: u32, more: u32) { c().known.pops.insert(back, more); }
    /// Somebody reads flags that the function `at` set. 1: this was not known.
    #[no_mangle] pub extern "C" fn returns_flags(at: u32) -> i32 { c().known.returns.insert(at) as i32 }
    /// The short check of the instruction at `at` fails often.
    #[no_mangle] pub extern "C" fn exact(from: u32, bytes: u32) { c().known.exact.insert(from, from + bytes); }
    /// Code has changed: what was found out by reading it does not count any more.
    #[no_mangle] pub extern "C" fn forget() { let c = c(); c.known.takes.clear(); c.known.reads.clear(); c.short.clear(); }
    /// Some function reads flags of a caller that called it through a pointer: they are handed over from now on, and given back by everybody. 1: this was known.
    #[no_mangle] pub extern "C" fn hand_flags() -> i32 { let was = c().known.hand; c().known.hand = true; c().known.returns.insert(0); was as i32 }
    /// The guest's code as far as one call needs it, page by page.
    struct Pages { all: HashMap<u32, Option<Box<[u8; 4096]>>>, last: (u32, *const u8) }
    impl Default for Pages { fn default() -> Pages { Pages { all: HashMap::new(), last: (u32::MAX, std::ptr::null()) } } }
    impl Pages {
        fn byte(&mut self, a: u32) -> Option<u8> {
            if a >> 12 != self.last.0 {
                let p = self.all.entry(a >> 12).or_insert_with(|| { let mut b = Box::new([0u8; 4096]); (unsafe { fetch_page(a >> 12, b.as_mut_ptr()) } != 0).then_some(b) });
                self.last = (a >> 12, p.as_ref().map_or(std::ptr::null(), |b| b.as_ptr()));
            }
            if self.last.1.is_null() { None } else { Some(unsafe { *self.last.1.add((a & 4095) as usize) }) }
        }
    }
    /// Does a loop begin at this address?
    #[no_mangle] pub extern "C" fn loops(at: u32) -> i32 { let mut pages = Pages::default(); region::loops(at, c().m64, &mut |a| pages.byte(a)) as i32 }
    /// Adds the region at `at` to the module being made (`inside`: see `region::Kind`). 0: done, `info` = table slot, instructions, 1 when not all of the function fitted in, count of ranges, ranges, count of functions that have to be compiled again because somebody reads the flags they set, these (0: all), count of functions that it calls, these, count of functions that have to give back their flags, these, count of functions called without flags, these, 1 when it gives back its own;
    /// 1: an instruction where it begins cannot be fetched (info[0]: the address); 2: it is not known.
    #[no_mangle] pub extern "C" fn add(at: u32, inside: i32, careful: i32, max_insns: u32) -> i32 {
        let mut pages = Pages::default(); let mut fetch = |a: u32| pages.byte(a);
        let c = c(); let kind = if inside != 0 { region::Kind::Inside(if inside == 1 { 0 } else { inside as u32 }) } else { region::Kind::Function };
        match c.add(at, kind, careful != 0, max_insns as usize, &mut fetch) {
            Ok(m) => {
                let s = c.slot(at);
                c.info.clear();
                c.info.extend([s, m.insns, m.full as u32 | (m.looping as u32) << 1, m.ranges.len() as u32]);
                for (a, b) in m.ranges { c.info.push(a); c.info.push(b) }
                c.info.push(m.wants.len() as u32); c.info.extend(m.wants); for list in [m.calls, m.needs, m.silent] { c.info.push(list.len() as u32); c.info.extend(list) } c.info.push(m.gives as u32);
                0
            }
            Err(decode::Bad::Fetch(a)) => { c.info.clear(); c.info.push(a); 1 }
            Err(decode::Bad::Unknown) => 2,
        }
    }
    /// Ends the module: `info` = its address and length, address and count of the pairs (position, guest address) where numbers of table slots stand in it, 1 when
    /// flags are handed over at calls through pointers. Its functions f0, f1 ... are the regions in the order in which they were added.
    #[no_mangle] pub extern "C" fn finish() { let c = c(); (c.out, c.marks) = Compiler::finish(c); c.info.clear(); c.info.extend([c.out.as_ptr() as u32, c.out.len() as u32, c.marks.as_ptr() as u32, c.marks.len() as u32, c.known.hand as u32]) }
    // for a module that was made earlier, perhaps in another run:
    /// A guest function begins at this address.
    #[no_mangle] pub extern "C" fn function(at: u32) { c().known.functions.insert(at); }
    /// Does this function read flags that its caller has set? Then a call without them is wrong. The same for one that gives flags back (`gives`), when this caller
    /// uses those: they may be the ones that it had set itself.
    #[no_mangle] pub extern "C" fn reads(at: u32) -> i32 { let mut pages = Pages::default(); let c = c(); region::reads_flags(at, &mut c.known.reads, c.m64, &mut |a| pages.byte(a)) as i32 }
    /// Does this function have to give back its flags (0: is it so for any function)?
    #[no_mangle] pub extern "C" fn gives(at: u32) -> i32 { let k = &c().known; (k.returns.contains(&0) || at != 0 && k.returns.contains(&at)) as i32 }
    #[no_mangle] pub extern "C" fn hands() -> i32 { c().known.hand as i32 }
    #[no_mangle] pub extern "C" fn info() -> *const u32 { c().info.as_ptr() }
}
