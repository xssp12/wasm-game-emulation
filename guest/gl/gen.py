#!/usr/bin/env python3
"""usage: gen.py OUTDIR OPS.JS [preprocessed libgl.c]. Makes ops.h, forward.inc, names.inc (guest) and ops.js (player) from gl.tbl, ops.tbl and the hand-written functions."""
import re, sys, pathlib
here = pathlib.Path(__file__).parent
out, js = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
C = {'e': 'GLuint', 'i': 'GLint', 'b': 'GLboolean', 'f': 'GLfloat', 'd': 'GLdouble'}
own = [l for l in (here / 'ops.tbl').read_text().split() if l]
ops, fwd, names, sig = [], [], [], []
for l in (here / 'ops.tbl').read_text().splitlines():
    if l and l[0] != '#': ops.append(l.strip()); sig.append('')
for l in (here / 'gl.tbl').read_text().splitlines():
    if not l or l[0] == '#': continue
    m = re.match(r'(\w+)((?: [eibfd]:\w+)*)((?: /\S+)*)\s*(\{.*\})?$', l)
    if not m: sys.exit('bad line: ' + l)
    n, args, alias, code = m[1], [a.split(':') for a in m[2].split()], m[3].split(), m[4] or ''
    op = 'F_' + n
    ops.append(op); sig.append(''.join(t for t, _ in args))
    fwd.append('API void gl%s(%s)\n{\n\t%s\n\tuint32_t *o_ = rec(OP_%s, %d);\n%s\t(void)o_;\n}' % (
        n, ', '.join('%s %s' % (C[t], a) for t, a in args) or 'void', code, op, len(args) + 1,
        ''.join('\t%s;\n' % ('o_[%d] = %s' % (i + 1, a) if t in 'eib' else 'wf(o_ + %d, %s)' % (i + 1, a)) for i, (t, a) in enumerate(args))))
    names.append('gl' + n)
    for x in alias:
        x = x[1:]
        a = 'gl' + (x[1:] if x[0] == '=' else n + x)
        fwd.append('ALIAS(%s, gl%s)' % (a, n)); names.append(a)
for f in sys.argv[3:]:     # libgl.c after the preprocessor: everything that is exported
    t = pathlib.Path(f).read_text()
    names += re.findall(r'visibility\("default"\)\)\)\s+[\w\s*]*?\b(gl\w+)\s*\([^;]*?\)\s*\{', t) + re.findall(r'\b(gl\w+) __attribute__\(\(alias', t)
names = sorted(set(names), key=lambda s: s.encode())
out.mkdir(parents=True, exist_ok=True)
(out / 'ops.h').write_text('enum {\n' + ''.join('\tOP_%s,\n' % o for o in ops) + '\tOP_COUNT\n};\n')
(out / 'forward.inc').write_text('\n'.join(fwd) + '\n')
(out / 'names.inc').write_text(''.join('{"%s", (void *)%s},\n' % (n, n) for n in names))
js.write_text('// made by guest/gen.py: do not edit\nexport const OPS = %s;\nexport const SIG = %s;\nexport const OP = Object.fromEntries(OPS.map((n, i) => [n, i]));\n' % (
    '[' + ','.join('"%s"' % o for o in ops) + ']', '[' + ','.join('"%s"' % s for s in sig) + ']'))
print(len(ops), 'operations,', len(names), 'names')
