//! The instruction decoder: prefixes, opcode, ModRM, SIB, displacement and immediate, for 32-bit and 64-bit code.
//! From the Intel SDM, volume 2, chapter 2 and appendix A. It finds the parts of an instruction; `lower.rs` gives them their meaning.

/// A memory operand: [segment base + base + index * 2^scale + disp].
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Mem {
    pub base: Option<u8>,
    pub index: Option<u8>,
    pub scale: u8,
    pub disp: i32,
    /// `disp` is relative to the next instruction; `Insn::next` is already added in `abs`.
    pub rip: bool,
    /// 0 none, 1 FS, 2 GS.
    pub seg: u8,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Insn {
    pub at: u32,
    pub len: u8,
    /// Opcode map (0: one byte, 1: 0F, 2: 0F 38, 3: 0F 3A) in the high byte, opcode in the low byte.
    pub op: u16,
    pub modrm: u8,
    /// Register numbers with the REX bits added.
    pub reg: u8,
    pub rm: u8,
    /// The memory operand when ModRM names one.
    pub mem: Option<Mem>,
    /// The immediate, sign-extended. For relative branches: the displacement.
    pub imm: i64,
    pub imm2: u16,
    /// Operand size in bytes for the instructions that have one size rule (2, 4 or 8).
    pub size: u8,
    pub rex: u8,
    pub osize16: bool,
    pub rep: bool,
    pub repne: bool,
    pub lock: bool,
    /// Address size in bytes.
    pub asize: u8,
    /// A VEX prefix was there: `v` is its extra register, `wide` says 256 bits.
    pub vex: bool,
    pub v: u8,
    pub wide: bool,
}
impl Insn {
    pub fn next(&self) -> u32 { self.at.wrapping_add(self.len as u32) }
    pub fn target(&self) -> u32 { self.next().wrapping_add(self.imm as u32) }
    /// The /digit of ModRM.
    pub fn ext(&self) -> u8 { (self.modrm >> 3) & 7 }
}

/// Why an instruction could not be decoded.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Bad {
    /// The bytes at this address cannot be read (not mapped, not executable).
    Fetch(u32),
    /// More than 15 bytes, or an encoding this decoder does not know.
    Unknown,
}

struct Reader<'a, F: FnMut(u32) -> Option<u8>> { at: u32, start: u32, fetch: &'a mut F }
impl<F: FnMut(u32) -> Option<u8>> Reader<'_, F> {
    fn u8(&mut self) -> Result<u8, Bad> {
        if self.at.wrapping_sub(self.start) >= 15 { return Err(Bad::Unknown); }
        let byte = (self.fetch)(self.at).ok_or(Bad::Fetch(self.at))?;
        self.at = self.at.wrapping_add(1);
        Ok(byte)
    }
    fn u16(&mut self) -> Result<u16, Bad> { Ok(self.u8()? as u16 | (self.u8()? as u16) << 8) }
    fn i32(&mut self) -> Result<i32, Bad> { Ok((self.u16()? as u32 | (self.u16()? as u32) << 16) as i32) }
    fn i64(&mut self) -> Result<i64, Bad> { Ok((self.i32()? as u32 as u64 | (self.i32()? as u32 as u64) << 32) as i64) }
}

#[derive(PartialEq)]
enum Imm { None, B, Z, V, W, Moffs, Far, Enter }

fn shape0(op: u8, m64: bool) -> (bool, Imm) {
    match op {
        0x00..=0x3F => match op & 7 { 0..=3 => (true, Imm::None), 4 => (false, Imm::B), 5 => (false, Imm::Z), _ => (false, Imm::None) },
        0x62 | 0xC4 | 0xC5 => (!m64, Imm::None),
        0x63 | 0x84..=0x8F | 0xD0..=0xD3 | 0xD8..=0xDF | 0xF6 | 0xF7 | 0xFE | 0xFF => (true, Imm::None),
        0x68 | 0xA9 | 0xE8 | 0xE9 => (false, Imm::Z),
        0x69 | 0x81 | 0xC7 => (true, Imm::Z),
        0x6A | 0x70..=0x7F | 0xA8 | 0xB0..=0xB7 | 0xCD | 0xD4 | 0xD5 | 0xE0..=0xE7 | 0xEB => (false, Imm::B),
        0x6B | 0x80 | 0x82 | 0x83 | 0xC0 | 0xC1 | 0xC6 => (true, Imm::B),
        0xA0..=0xA3 => (false, Imm::Moffs),
        0xB8..=0xBF => (false, Imm::V),
        0xC2 | 0xCA => (false, Imm::W),
        0xC8 => (false, Imm::Enter),
        0x9A | 0xEA => (false, Imm::Far),
        _ => (false, Imm::None),
    }
}
fn shape1(op: u8) -> (bool, Imm) {
    match op {
        0x05..=0x09 | 0x0B | 0x0E | 0x30..=0x37 | 0x77 | 0xA0..=0xA2 | 0xA8..=0xAA | 0xC8..=0xCF => (false, Imm::None),
        0x80..=0x8F => (false, Imm::Z),
        0x70..=0x73 | 0xA4 | 0xAC | 0xBA | 0xC2 | 0xC4..=0xC6 => (true, Imm::B),
        _ => (true, Imm::None),
    }
}

/// Decodes the instruction at `at`. `fetch` returns the byte at an address, or None when it may not be executed.
pub fn decode<F: FnMut(u32) -> Option<u8>>(at: u32, m64: bool, fetch: &mut F) -> Result<Insn, Bad> {
    let mut r = Reader { at, start: at, fetch };
    let mut i = Insn { at, size: 4, asize: if m64 { 8 } else { 4 }, ..Default::default() };
    let mut seg = 0u8;
    let mut op;
    loop {
        op = r.u8()?;
        match op {
            0x66 => i.osize16 = true,
            0x67 => i.asize = if m64 { 4 } else { 2 },
            0xF0 => i.lock = true,
            0xF2 => { i.repne = true; i.rep = false }
            0xF3 => { i.rep = true; i.repne = false }
            0x2E | 0x36 | 0x3E | 0x26 => { if !m64 { seg = 0 } }
            0x64 => seg = 1,
            0x65 => seg = 2,
            _ => break,
        }
    }
    if m64 && op & 0xF0 == 0x40 { i.rex = op; op = r.u8()?; }
    let mut map = 0u16;
    // VEX. In 32-bit code its two first bytes are LES and LDS unless the next byte would be a register form.
    if matches!(op, 0xC4 | 0xC5) && i.rex == 0 && !i.lock && !i.osize16 && !i.rep && !i.repne {
        let a = r.u8()?;
        if !m64 && a >> 6 != 3 { return Err(Bad::Unknown); }
        let mut rex = if a & 0x80 == 0 { 4 } else { 0 };
        let mut z = a; map = 1;
        if op == 0xC4 { if a & 0x40 == 0 { rex |= 2 } if a & 0x20 == 0 { rex |= 1 } map = (a & 31) as u16; z = r.u8()?; if z & 0x80 != 0 { rex |= 8 } if !(1..=3).contains(&map) { return Err(Bad::Unknown); } }
        i.vex = true; i.rex = if m64 { 0x40 | rex } else { rex & 8 }; i.v = !(z >> 3) & if m64 { 15 } else { 7 }; i.wide = z & 4 != 0;
        match z & 3 { 1 => i.osize16 = true, 2 => i.rep = true, 3 => i.repne = true, _ => {} }
        op = r.u8()?;
    } else if op == 0x0F {
        op = r.u8()?;
        map = match op { 0x38 => 2, 0x3A => 3, _ => 1 };
        if map > 1 { op = r.u8()?; }
    }
    i.op = map << 8 | op as u16;
    i.size = if i.rex & 8 != 0 && m64 { 8 } else if i.osize16 && !i.vex { 2 } else { 4 };
    let (has_modrm, imm) = match map { 0 => shape0(op, m64), 1 => shape1(op), 2 => (true, Imm::None), _ => (true, Imm::B) };
    // LES, LDS, BOUND and EVEX are not supported.
    if map == 0 && matches!(op, 0x62 | 0xC4 | 0xC5) { return Err(Bad::Unknown); }
    if map == 0 && m64 && matches!(op, 0x06 | 0x07 | 0x0E | 0x16 | 0x17 | 0x1E | 0x1F | 0x27 | 0x2F | 0x37 | 0x3F | 0x60 | 0x61 | 0x82 | 0x9A | 0xCE | 0xD4 | 0xD5 | 0xD6 | 0xEA) { return Err(Bad::Unknown); }
    if has_modrm {
        i.modrm = r.u8()?;
        let (mode, rm) = (i.modrm >> 6, i.modrm & 7);
        i.reg = (i.modrm >> 3 & 7) | (i.rex & 4) << 1;
        i.rm = rm | (i.rex & 1) << 3;
        if mode != 3 {
            let mut m = Mem { seg, ..Default::default() };
            if i.asize == 2 {   // 16-bit addressing: BX or BP, plus SI or DI
                let (b, x) = [(3, 6), (3, 7), (5, 6), (5, 7), (6, 9), (7, 9), (5, 9), (3, 9)][rm as usize];
                if rm == 6 && mode == 0 { m.disp = r.u16()? as i32 } else { m.base = Some(b); if x != 9 { m.index = Some(x) } }
                match mode { 1 => m.disp = r.u8()? as i8 as i32, 2 => m.disp = r.u16()? as i16 as i32, _ => {} }
                i.mem = Some(m);
            } else {
            if rm == 4 {
                let sib = r.u8()?;
                let index = (sib >> 3 & 7) | (i.rex & 2) << 2;
                if index != 4 { m.index = Some(index); m.scale = sib >> 6; }
                if sib & 7 == 5 && mode == 0 { m.disp = r.i32()?; } else { m.base = Some((sib & 7) | (i.rex & 1) << 3); }
            } else if rm == 5 && mode == 0 {
                m.disp = r.i32()?;
                m.rip = m64;
            } else {
                m.base = Some(i.rm);
            }
            match mode { 1 => m.disp = r.u8()? as i8 as i32, 2 => m.disp = r.i32()?, _ => {} }
            i.mem = Some(m);
            }
        }
        // Group 3: only TEST has an immediate.
        if map == 0 && matches!(op, 0xF6 | 0xF7) && i.ext() < 2 {
            i.imm = if op == 0xF6 { r.u8()? as i8 as i64 } else if i.size == 2 { r.u16()? as i16 as i64 } else { r.i32()? as i64 };
        }
    }
    match imm {
        Imm::None => {}
        Imm::B => i.imm = r.u8()? as i8 as i64,
        Imm::W => i.imm = r.u16()? as i64,
        Imm::Z => {
            let near = map == 1 || matches!(op, 0xE8 | 0xE9);
            i.imm = if i.size == 2 && !(near && m64) { r.u16()? as i16 as i64 } else { r.i32()? as i64 };
        }
        Imm::V => i.imm = match i.size { 8 => r.i64()?, 2 => r.u16()? as i16 as i64, _ => r.i32()? as i64 },
        Imm::Moffs => {
            let address = if i.asize == 8 { r.i64()? } else { r.i32()? as u32 as i64 };
            i.imm = address;
            i.imm2 = seg as u16;
        }
        Imm::Enter => { i.imm = r.u16()? as i64; i.imm2 = r.u8()? as u16; }
        Imm::Far => { i.imm = if i.size == 2 { r.u16()? as i64 } else { r.i32()? as i64 }; i.imm2 = r.u16()?; }
    }
    // In 64-bit code the stack and the near branches work on 64 bits without REX.W.
    if m64 && i.size == 4 {
        let wide = match map {
            0 => matches!(op, 0x50..=0x5F | 0x68 | 0x6A | 0x8F | 0x9C | 0x9D | 0xC2 | 0xC3 | 0xC8 | 0xC9 | 0xE8 | 0xE9 | 0xEB | 0x70..=0x7F | 0xE0..=0xE3) || op == 0xFF && matches!(i.ext(), 2 | 4 | 6),
            1 => matches!(op, 0x80..=0x8F | 0xA0 | 0xA1 | 0xA8 | 0xA9),
            _ => false,
        };
        if wide { i.size = 8; }
    }
    i.len = r.at.wrapping_sub(at) as u8;
    Ok(i)
}
