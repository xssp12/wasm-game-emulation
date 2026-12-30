//! How long the compiler needs for the functions of an ELF library: speed LIBRARY [INSTRUCTIONS]. Entry points: the dynamic symbols that are functions.
use std::time::Instant;
fn main() {
    let args: Vec<String> = std::env::args().collect(); let f = std::fs::read(&args[1]).unwrap(); let limit = args.get(2).map_or(1500, |s| s.parse().unwrap());
    let m64 = f[4] == 2; let u = |at: usize, n: usize| (0..n).fold(0u64, |v, k| v | (f[at + k] as u64) << (8 * k));
    let (ph, phsize, phnum) = if m64 { (u(32, 8), u(54, 2), u(56, 2)) } else { (u(28, 4), u(42, 2), u(44, 2)) };
    let mut memory = vec![0u8; 0]; let mut runs = vec![];
    for n in 0..phnum { let p = (ph + n * phsize) as usize; if u(p, 4) != 1 { continue }
        let (flags, off, at, size, room) = if m64 { (u(p + 4, 4), u(p + 8, 8), u(p + 16, 8), u(p + 32, 8), u(p + 40, 8)) } else { (u(p + 24, 4), u(p + 4, 4), u(p + 8, 4), u(p + 16, 4), u(p + 20, 4)) };
        let end = (at + room) as usize; if memory.len() < end { memory.resize(end, 0) } memory[at as usize..(at + size) as usize].copy_from_slice(&f[off as usize..(off + size) as usize]); if flags & 1 != 0 { runs.push(at..at + size) } }
    let (sh, shsize, shnum) = if m64 { (u(40, 8), u(58, 2), u(60, 2)) } else { (u(32, 4), u(46, 2), u(48, 2)) };
    let mut entries = vec![];
    for n in 0..shnum { let s = (sh + n * shsize) as usize; let kind = u(s + 4, 4); if kind != 11 && kind != 2 { continue }
        let (off, size) = if m64 { (u(s + 24, 8), u(s + 32, 8)) } else { (u(s + 16, 4), u(s + 20, 4)) }; let one = if m64 { 24 } else { 16 };
        for k in 0..size / one { let e = (off + k * one) as usize; let (value, info) = if m64 { (u(e + 8, 8), f[e + 4]) } else { (u(e + 4, 4), f[e + 12]) }; if info & 15 == 2 && runs.iter().any(|r| r.contains(&value)) { entries.push(value as u32) } } }
    entries.sort(); entries.dedup(); if let Some(list) = args.get(3) { entries = std::fs::read_to_string(list).unwrap().lines().map(|l| u32::from_str_radix(l.trim(), 16).unwrap()).collect(); }
    let mut c = x86_to_wasm::Compiler::new(m64, 0x1000000, 2); let (mut insns, mut bytes, mut bad) = (0u64, 0u64, 0); let t = Instant::now(); let mut sizes = vec![];
    for &e in &entries {
        let mut fetch = |a: u32| if runs.iter().any(|r| r.contains(&(a as u64))) { Some(memory[a as usize]) } else { None };
        match c.compile(e, false, limit, &mut fetch) { Ok((b, _, n)) => { insns += n as u64; bytes += b.len() as u64; sizes.push(n) } Err(_) => bad += 1 }
    }
    let s = t.elapsed().as_secs_f64(); sizes.sort(); let total: u64 = sizes.iter().map(|&n| n as u64).sum(); let mut sum = 0;
    print!("{} functions ({bad} refused), {insns} instructions, {bytes} bytes, {:.3} s, {:.3} us per instruction; ", entries.len(), s, s * 1e6 / insns as f64);
    for (n, z) in sizes.iter().enumerate() { let before = sum * 4 / total; sum += *z as u64; if sum * 4 / total != before { print!("{}% of the functions (up to {z} instructions) hold {}%; ", n * 100 / sizes.len(), sum * 100 / total) } }
    println!();
    let k: Vec<f64> = x86_to_wasm::flow::BYTES.iter().map(|b| b.load(std::sync::atomic::Ordering::Relaxed) as f64 / insns as f64).collect();
    println!("bytes per instruction {:.1}: checks {:.1}, calls {:.1}, register stores and loads at calls {:.1}, exits {:.1}, refusals and locals {:.1}, flags {:.1}, the rest {:.1}", bytes as f64 / insns as f64, k[0], k[1], k[2], k[3], k[4], k[5], k[6]);
}
