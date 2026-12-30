#!/bin/bash
# build.sh [32|64] OUTDIR: libGL.so.1. Needs gcc (with -m32 for 32) and the headers GL/gl.h, GL/glext.h.
set -e
here=$(cd "$(dirname "$0")" && pwd); bits=${1:-32}; out=${2:-$here/../../build/guest$bits}; mkdir -p "$out/gen"
gen=$out/gen
f="-m$bits -std=gnu11 -O2 -fPIC -fvisibility=hidden -Wall -Wextra -Wno-parentheses -fno-stack-protector -fno-asynchronous-unwind-tables -U_FORTIFY_SOURCE -fcf-protection=none -I$gen -I$here"
# Old 32-bit programs keep their stack on 4 bytes only; without -msse2 floats would go over the x87.
[ $bits = 32 ] && f="$f -march=i686 -msse2 -mfpmath=sse -mtune=generic -mincoming-stack-boundary=2"
python3 "$here/gen.py" "$gen" "$gen/ops.js"
gcc $f -DNO_NAMES -E -P "$here/libgl.c" -o "$gen/all.i"
python3 "$here/gen.py" "$gen" "$gen/ops.js" "$gen/all.i"
gcc $f -shared -Wl,-soname,libGL.so.1 -Wl,-z,defs -Wl,--hash-style=both -Wl,-O1 -o "$out/libGL.so.1" "$here/libgl.c" ${LIBGL_EXTRA:-}
strip --strip-unneeded -o "$out/libGL.so.1.s" "$out/libGL.so.1" && mv "$out/libGL.so.1.s" "$out/libGL.so.1"
ln -sf libGL.so.1 "$out/libGL.so"
cmp -s "$gen/ops.js" "$here/../../player/ops.js" || cp "$gen/ops.js" "$here/../../player/ops.js"
