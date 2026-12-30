//! The compiler's working form: WebAssembly instructions, plus a few "pseudo" instructions for the guest's registers and flags.
//!
//! Every guest instruction is lowered to a list of `Op`s. WebAssembly is a stack machine, so most of the list is final code already. What is
//! not known while one instruction is lowered (is this flag ever read? is this register already in its local? does an earlier check cover
//! this access?) is left as a pseudo instruction, and `flow.rs` answers it with the whole region in view.

/// The type of a WebAssembly local.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(u8)]
pub enum Ty { I32 = 0, I64 = 1, F64 = 2, F32 = 3, V128 = 4 }
impl Ty {
    pub fn code(self) -> u8 { match self { Ty::I32 => 0x7F, Ty::I64 => 0x7E, Ty::F32 => 0x7D, Ty::F64 => 0x7C, Ty::V128 => 0x7B } }
}
/// A scratch local: its type and its number among the locals of that type.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Tmp(pub Ty, pub u16);
/// From this number on it is no scratch local but the general register `number - OF_REGISTER` (made by `flow::tidy` only).
pub const OF_REGISTER: u16 = 0x8000;

/// Guest registers as the pseudo instructions name them: 0..16 general, 16..32 XMM, 32..48 the upper halves of YMM.
pub type Reg = u8;
pub const XMM: Reg = 16;
pub const REGS: usize = 48;

/// An access that has to be allowed by the page table before it is made.
#[derive(Clone, Copy, Debug)]
pub struct Check {
    /// Which base value the address is relative to; equal keys in one block mean the same value.
    pub key: u32,
    /// The same for the whole region (`checks.rs`): the name of that value, and in which part of the block it was given.
    pub sym: crate::lower::Sym,
    pub part: u32,
    /// Offset of the first byte, relative to the key's value.
    pub lo: i64,
    pub size: u32,
    pub write: bool,
    /// A local that holds an address, and that address's offset relative to the key's value (None: the address is the constant `lo`).
    pub base: Option<(Tmp, i64)>,
}

/// How a guest call has to come back: the return address, a local that holds it, and how many bytes the function takes off the stack besides.
#[derive(Clone, Copy, Debug)]
pub struct Back { pub to: u32, pub local: Tmp, pub more: u32 }

#[derive(Clone, Debug)]
pub enum Op {
    /// An instruction of one byte without operands.
    B(u8),
    /// A SIMD instruction (prefix 0xFD), with an optional lane number.
    S(u16),
    Sl(u16, u8),
    /// An atomic (prefix 0xFE) memory instruction: opcode, alignment (log2).
    A(u8, u8),
    /// A saturating truncation or bulk instruction (prefix 0xFC).
    C(u8),
    I32(i32), I64(i64), F64(u64), V([u8; 16]), Shuffle([u8; 16]),
    Get(Tmp), Set(Tmp), Tee(Tmp),
    /// A plain memory access: opcode, alignment (log2), constant offset.
    M(u8, u8, u32),
    /// A SIMD memory access.
    Ms(u16, u8, u32),
    /// A SIMD lane access.
    Msl(u16, u8, u32, u8),
    /// The CPU block's address and the call depth (parameters of every region).
    Cpu, Depth,
    /// Where a jump through a pointer goes, kept over a few blocks that compare it: put it there, push it.
    PutAside, Aside,
    /// A memory fence.
    Fence,
    /// Calls of an imported helper.
    Call(u8),
    /// A call through the table, and a jump through the table.
    JumpTable,
    /// A guest call to a known address, and one to an address in a local; the numbers are where it went when the interpreter was there.
    CallGuest(u32, Back), CallAny(Tmp, Back, Vec<u32>),
    /// The end of a guest function: the address in the local, and how many bytes besides the return address were taken off the stack.
    GuestReturn { to: Tmp, more: u32, flags: u32 },
    If(Option<Ty>), Else, End, Block, BrIf(u8), Br(u8), Return, Unreachable,

    // ---- pseudo instructions ----
    Rget(Reg), Rset(Reg),
    /// Push the low 32 bits of a register minus a constant (`shorter::below`).
    Below(Reg),
    /// Push the operands' 64-bit forms a, then b, then this: the flags are now those of operation `op` on (a, b).
    Flags(u8),
    /// As `Flags`, for INC and DEC: only the result is on the stack, the carry flag stays as it was.
    FlagsKeepCarry(u8),
    /// Flags given as bits in their RFLAGS places. The bits outside `mask` stay as they were. With `cond` there is an i32 above the bits:
    /// when it is zero nothing changes.
    FlagsMerge { mask: u32, cond: bool },
    /// Behind each operand of `Flags` and `FlagsKeepCarry` (its size in bytes): make it 64 bits wide.
    Operand(u8),
    /// `flags.rs`: the operands of `Flags(op)` in locals of their own, only for the conditions that follow; or, when the one condition comes at once, left
    /// on the stack.
    Compare { op: u8, stack: bool },
    /// Push condition `cc` of such a comparison.
    Holds { cc: u8, op: u8, stack: bool },
    /// Everything up to the matching `FlagsEnd` serves the flags only and is left out when nobody reads them.
    FlagsBegin, FlagsEnd,
    /// Push condition `cc` (0..16, as in Jcc) as 0 or 1.
    Cond(u8),
    /// Push the flags as bits in their RFLAGS places (CF PF AF ZF SF OF). True: only to put them somewhere (PUSHF: most look at other bits there).
    FlagBits(bool),
    Check(Check),
    /// Stop here: the instruction did nothing, the status word says why.
    Deny,
    /// Write what is newer in the locals back to the CPU block.
    Flush,
    /// The same at a guest call: without the stack pointer (the function called gets its own), and without the flags unless the function reads them.
    FlushCall { flags: bool },
    /// The CPU block may have changed: read again what is used from here on.
    Reload,
    /// The same behind a guest call that came back as expected: the stack pointer and the registers that a function has to preserve are as before.
    ReloadCall,
    /// Nothing (a check that an earlier one covers).
    Nop,
    /// Start of the guest instruction at this address.
    At(u32),
}

// Arithmetic flags, in their RFLAGS places.
pub const CF: u32 = 1; pub const PF: u32 = 4; pub const AF: u32 = 16; pub const ZF: u32 = 64; pub const SF: u32 = 128; pub const OF: u32 = 2048;
pub const ALL: u32 = CF | PF | AF | ZF | SF | OF;

// The lazy flags: which operation made them (low 2 bits: log2 of the operand size) and its operands.
pub mod cc {
    pub const BITS: u8 = 0;       // a: the flags themselves, in their RFLAGS places
    pub const ADD: u8 = 1 << 2;   // a + b
    pub const SUB: u8 = 2 << 2;   // a - b
    pub const LOGIC: u8 = 3 << 2; // a: the result; CF = OF = AF = 0
    pub const INC: u8 = 4 << 2;   // a: the result, b: the carry flag
    pub const DEC: u8 = 5 << 2;   // a: the result, b: the carry flag
    pub const SHIFT: u8 = 6 << 2; // a: the result, b: CF and OF in their RFLAGS places
    pub const LOST: u8 = 8 << 2;  // not handed over by a caller or a called function; whoever reads them has to be heard (helpers.c)
    pub const QUIET: u8 = 64;     // to the helper besides: LOST is nothing special here
    pub const FCMP: u8 = 7 << 2;  // a, b: two doubles, compared as COMISD does
}

/// Offsets in the CPU block and the thread block behind it. The kernel reads and writes the same places.
pub mod ctx {
    pub const RIP: u32 = 24;
    pub const GPR: u32 = 32;
    pub const XMM: u32 = 448;
    pub const YMM_HIGH: u32 = 192;
    pub const MXCSR: u32 = 972;
    pub const GS_BASE: u32 = 992;
    pub const FS_BASE: u32 = 1000;
    pub const CC_OP: u32 = 1008;
    pub const DF: u32 = 1012;
    pub const SAVED: u32 = 3840;      // on a jump out of a function: `kept` registers as they were when it was called, 8 bytes each
    pub const SAVED_MASK: u32 = 3968; // which of them are there; the others have not changed
    pub const FROM: u32 = 3300;       // which guest function the thread leaves by a jump: the target may belong to it
    pub const GIVEN: u32 = 3304;      // the guest function that gave back its flags with its last return
    pub const SAMPLES: u32 = 3312;    // counts down to the next `helper::SAMPLE`
    pub const FLAGS_KEPT: u32 = 3252;   // NT, AC and ID: kept for POPF and PUSHF, without any other effect
    pub const CC_A: u32 = 1016;
    pub const CC_B: u32 = 1024;
    pub const FPU_TOP: u32 = 1032;
    pub const FPU_SW: u32 = 1036;     // condition bits C0..C3 and the sticky exceptions; TOP is kept apart
    pub const FPU: u32 = 1056;        // eight registers of 16 bytes; the value is a double in the first 8
    pub const FPU_CW: u32 = 1200;
    pub const FPU_TAGS: u32 = 1202;   // one bit per physical register: 1 = in use
    pub const STATUS: u32 = 3072;     // why the last run stopped (`status`)
    pub const FAULT: u32 = 3080;      // the address (i64) a refused access wanted
    pub const FAULT_WRITE: u32 = 3088;
    pub const LOOKUP: u32 = 266240;   // the region lookup: LOOKUP_ENTRIES x {address: u32, table slot: u32}
    pub const CONTROL: u32 = 1773568; // set by the kernel when this thread has to stop
}
pub const LOOKUP_BITS: u32 = 15;

/// Values of `ctx::STATUS`.
pub mod status {
    pub const DENIED: i32 = 2;        // the page table refuses an access of the instruction at RIP
    pub const DIVIDE: i32 = 3;        // #DE
    pub const UNKNOWN: i32 = 4;       // an instruction the compiler does not know
    pub const PROTECTION: i32 = 7;    // #GP: a misaligned operand, a refused state image
    pub const TRAP: i32 = 5;          // INT3, INT1, UD2, HLT ...: the kernel looks at the bytes
}
/// What a region returns instead of the next guest address when the run has to stop.
pub const STOP: i64 = -1;
/// What a region returns when the guest goes on in another region: `JUMP - slot`. RIP is stored then. Whoever called the region calls that slot
/// next, so no tail call ever goes into another WebAssembly module: WebKit without its fix of late 2026 can crash there.
pub const JUMP: i64 = -2;
/// The table slot whose function interprets from RIP on (helpers.c, `retry`): the short check of an access did not answer.
pub const RETRY: i64 = 2;
/// Added to a returned address when the registers are not as whoever called expects them: the stack pointer behind the return address, the preserved
/// registers unchanged. The next higher bits of an expected return say how many bytes more it took off the stack (32-bit: from bit 32, 64-bit: 48).
pub const UNUSUAL: i64 = 1 << 62;
pub fn more_at(m64: bool) -> u32 { if m64 { 48 } else { 32 } }
/// The registers that a guest function preserves, and the stack pointer, as bits.
pub const fn kept(m64: bool) -> u32 { if m64 { 0xF038 } else { 0xF8 } }

/// Imported helpers, by number.
pub mod helper {
    pub const CHECK: u8 = 0;      // (address i64, 2 * bytes + write i32) -> i32: 1 when the whole access is allowed
    pub const FLAGS: u8 = 1;      // (op i32, a i64, b i64) -> i32: the flag bits
    pub const SYSCALL: u8 = 2;    // (cpu i32) -> i32: 0 go on
    pub const DIVU: u8 = 3;       // (cpu, divisor i64, size i32) -> i32: 128/64 (64/32 ...) unsigned division of the registers
    pub const DIVS: u8 = 4;       // the same, signed
    pub const STRING: u8 = 5;     // (cpu, kind i32) -> i32: a REP string instruction on the registers in the CPU block
    pub const MULHU: u8 = 6;      // (a i64, b i64) -> i64: high half
    pub const MULHS: u8 = 7;
    pub const FPU: u8 = 8;        // (cpu, address i32, op i32) -> i32: the x87 instructions that are not worth inline code
    pub const MISC: u8 = 9;       // (cpu, address i32, op i32) -> i32: CPUID, RDTSC, FXSAVE, CMPXCHG16B ...
    pub const SPLIT: u8 = 10;     // (address i32, kind and bytes i32, value i64, expected i64) -> i64: a locked instruction on an address that is not aligned
    pub const PAUSE: u8 = 11;     // (this region's address i32) -> i64: what to return when the thread has to stop or the calls are too deep
    pub const SETTLE: u8 = 12;    // (cpu, depth, what a region returned i64, what was expected i64) -> i64: goes on where it leads; 0: it is as expected after all, else what to return
    pub const LEAVE: u8 = 13;     // (cpu, where the guest function begins, which registers were kept i32, what to return i64, EBX ESP EBP ESI EDI as they were at the beginning i32) -> i64: to another region; 32-bit code only
    pub const SAMPLE: u8 = 14;    // (cpu, address i32) -> i32: now and then a call to any address tells where it goes; 1: the thread has to stop first
    pub const COUNT: u8 = 15;
}
