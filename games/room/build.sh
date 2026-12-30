#!/bin/sh
# The room: an ordinary 32-bit Linux program with SDL2 and OpenGL. Beside it go this computer's own 32-bit C libraries, which it needs.
set -e
here=$(cd "$(dirname "$0")" && pwd); root=$here/../..; out=$root/build/games/room; mkdir -p "$out"
gcc -m32 -O2 -msse2 -mfpmath=sse -I"$root/build/SDL2-2.32.10/include" -o "$out/room" "$here/room.c" -L"$root/build/guest32" -lSDL2 -lGL -lm
for l in ld-linux.so.2 libc.so.6 libm.so.6 libdl.so.2 libpthread.so.0 librt.so.1 libgcc_s.so.1; do cp -L "$(gcc -m32 -print-file-name=$l)" "$out/$l"; done
cp -L "$root/build/guest32/libGL.so.1" "$root/build/guest32/libSDL2-2.0.so.0" "$out/"
