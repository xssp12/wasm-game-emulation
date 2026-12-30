#!/usr/bin/env python3
"""speed.py [RUNS]: how much slower six small calculations are in the emulator than on this computer's own processor.

The calculations are in tests/guest/cpukernels.c. Processor and emulator take turns, RUNS times (7). Timed is
the whole program; the time that the emulator needs to start and to end is measured in the same way with a program that does nothing, and taken off.
Other programs on the computer can only make a run slower, so the fastest run of each side counts. "all runs" shows how far the pairs lay apart."""
import os, subprocess, sys, time
TOP = os.path.dirname(os.path.dirname(os.path.realpath(__file__))); O = TOP + '/build/tests'; NODE = os.environ.get('NODE', 'node'); runs = int(sys.argv[1]) if len(sys.argv) > 1 else 7
exe = O + '/cpukernels'; os.makedirs(O, exist_ok=True); subprocess.run(['gcc', '-O2', '-static', '-o', exe, TOP + '/tests/guest/cpukernels.c'], check=True)
def run(where, name, scale):
    env = {**os.environ, 'WARM': '0'}; cmd = [exe, name, str(scale)] if where == 'processor' else [NODE, TOP + '/host/node.mjs', exe, name, str(scale)]
    began = time.monotonic(); out = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=1800).stdout; return time.monotonic() - began, out
start = {w: min(run(w, 'none', 1)[0] for _ in range(runs)) for w in ('processor', 'compiled')}
print(f"{'':8} {'processor s':>12} {'compiled s':>11} {'times slower':>13} {'all runs':>14}", flush=True)
for name in ('alu', 'memcpy', 'chase', 'sort', 'calls', 'sse'):
    pairs = []; texts = set()
    for _ in range(runs):
        a, x = run('processor', name, 4); b, y = run('compiled', name, 4); pairs.append((a - start['processor'], b - start['compiled'])); texts |= {x, y}
    a, b = (min(p[n] for p in pairs) for n in (0, 1)); ratios = [q / p for p, q in pairs]
    print(f"{name:8} {a:12.3f} {b:11.3f} {b / a:13.1f} {min(ratios):6.1f} - {max(ratios):5.1f} {'':3}{'same results' if len(texts) == 1 else 'RESULTS DIFFER'}", flush=True)
