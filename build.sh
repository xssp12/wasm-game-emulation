#!/bin/sh
# Builds everything: the compiler and the helpers (WebAssembly), the guest's OpenGL and SDL2 libraries (32 and 64 bit), and the two demos.
#   build.sh            all of it
#   build.sh engine     only the two WebAssembly modules
# Needs: Rust with the target wasm32-unknown-unknown; clang, wasm-ld and llvm-objdump; gcc that also builds for 32 bit (gcc-multilib, lib32-glibc);
# the headers GL/gl.h and GL/glext.h; python3, curl, git, unzip, tar.
set -e
cd "$(dirname "$0")"
sh engine/build.sh
[ "$1" = engine ] && exit 0
sh fetch.sh SDL2-2.32.10.tar.gz
[ -d build/SDL2-2.32.10 ] || tar -xzf build/fetched/SDL2-2.32.10.tar.gz -C build
for bits in 32 64; do bash guest/gl/build.sh $bits; bash guest/sdl2/build.sh build/SDL2-2.32.10 $bits; done
sh games/room/build.sh
sh games/doom/build.sh
echo "Done. Start:  node host/serve.mjs   and open http://127.0.0.1:8080/"
