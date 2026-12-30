#!/usr/bin/env python3
"""run.py [NAME...]: builds the guest programs, runs each on this computer's processor and kernel and in the emulator, and compares what they print.

Without names all of them. Needs an x86-64 computer with Linux, gcc that also builds for 32 bit, static C libraries, and Node (tried with 26).
Environment: JOBS (how many at once, 2), NODE (which node), WARM (how often code is interpreted before it is compiled, 24).
The list KNOWN names the programs that differ, and why. The exit code is 0 when nothing else differs."""
import glob, os, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
HERE = os.path.dirname(os.path.realpath(__file__)); TOP = os.path.dirname(HERE); G = HERE + '/guest'; O = TOP + '/build/tests'; HOST = TOP + '/host/node.mjs'; NODE = os.environ.get('NODE', 'node')
FREE = '-O1 -ffreestanding -fno-stack-protector -mgeneral-regs-only -msse4.2 -nostdlib -static-pie -fPIE -fno-asynchronous-unwind-tables -fno-tree-loop-distribute-patterns'
LIBC = '-O1 -static -no-pie -pthread'
ARGS = {'aliasx': [['threads'], ['fork'], ['late']], 'aliasy': [['late']], 'unaligned': [[], ['single'], ['count']], 'unalignedsweep': [['sweep'], ['count']], 'smcwarm': [['rwx'], ['wx']]}
SORT = {'sleepread'}                                        # two processes print; the order of their lines is free
SLOW = {'cpukernels', 'spin', 'sysloop'}                    # measure, print times or run without an end
KNOWN = {
    'afx2': 'PF after BSF, BSR, BZHI, BLSR, BEXTR and ANDN, which Intel leaves undefined',
    'capx': 'a desktop session can hand down a capability; in the emulator there is none',
    'fxsx': 'an MMX value in an x87 register comes back rounded to double precision',
    'gather32': 'does not build with every gcc',
    'inetctl': 'default values of socket options that a computer can set for itself',
    'mxcsrx': 'the exception bits of MXCSR are not kept',
    'procdev_system': 'the clock speed in /proc/cpuinfo changes on a real computer',
    'procx': 'the first program has no parent in /proc',
    'spawn32': 'starts /bin/true, which is not in the emulator',
    'unixwait': 'sending no bytes on a stream that is closed for writing returns 0 instead of raising SIGPIPE',
    'x87state': 'x87 calculates in double precision',
    'x87trans': 'sine, logarithm and so on of x87 are calculated in double precision',
    'xinuse': 'XSAVE tells by the value which parts are in use',
}
def flags(name, text):
    m = re.search(r'gcc ((?:\[-m32\] )?-[^`\n]*?)(?: -o |\n)', text[:6000])
    if m and name + '.' in text[:6000]: return m[1].replace('[-m32] ', '')
    if re.search(r'#include <(stdio|stdlib|unistd|pthread|sys/)', text): return ('-m32 ' if name.endswith('32') else '') + LIBC
    return '-m32 ' + FREE.replace('-static-pie -fPIE', '-static -fno-pie -no-pie').replace('-msse4.2', '') if name.endswith('32') else FREE
def sh(cmd, seconds):
    try: p = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, timeout=seconds); return p.returncode, p.stdout, p.stderr
    except subprocess.TimeoutExpired as e: return 'timeout', e.stdout or b'', b''
def one(name):
    src = next(p for p in (f'{G}/{name}.c', f'{G}/{name}.S') if os.path.exists(p)); exe = f'{O}/{name}'
    if not os.path.exists(exe) or os.path.getmtime(exe) < os.path.getmtime(src):
        rc, _, err = sh(['bash', '-c', f'cd {G} && gcc {flags(name, open(src).read())} -w -o {exe} {src} -lm'], 120)
        if rc: return name, ['does not build: ' + (err.decode().strip().splitlines() or [''])[-1][:120]]
    wrong = []
    for args in ARGS.get(name, [[]]):
        nrc, native, _ = sh([exe, *args], 30); erc, here, _ = sh([NODE, HOST, '--timeout', '90', exe, *args], 120)
        if name in SORT: native, here = (b''.join(sorted(x.splitlines(True))) for x in (native, here))
        if native == here and (nrc == erc or nrc == 'timeout' or nrc < 0 and erc == -nrc): continue
        a, b = native.decode(errors='replace').splitlines(), here.decode(errors='replace').splitlines()
        at = next((n for n, (x, y) in enumerate(zip(a + [''] * len(b), b + [''] * len(a))) if x != y), None)
        wrong.append(f"{' '.join(args)} exit {nrc}/{erc}, " + ('same text' if at is None else f"line {at + 1}: processor {(a + [''] * len(b))[at]!r}, emulator {(b + [''] * len(a))[at]!r}")[:260])
    return name, wrong
os.makedirs(O, exist_ok=True); os.environ.setdefault('WARM', '24')
names = sys.argv[1:] or sorted({os.path.basename(p)[:-2] for p in glob.glob(G + '/*.c') + glob.glob(G + '/*.S')} - SLOW)
with ThreadPoolExecutor(int(os.environ.get('JOBS', 2))) as pool: results = list(pool.map(one, names))
new = 0
for name, wrong in results:
    if wrong and name not in KNOWN: new += 1
    for w in wrong: print(f"{'known  ' if name in KNOWN else 'DIFFERS'} {name}: {KNOWN[name] if name in KNOWN else w}")
print(f'{sum(not w for _, w in results)} of {len(results)} programs print the same as on the processor, {sum(bool(w) and n in KNOWN for n, w in results)} differ in a known way, {new} differ otherwise')
sys.exit(1 if new else 0)
