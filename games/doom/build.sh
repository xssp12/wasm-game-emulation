#!/bin/bash
# Doom: fetches the engine (doomgeneric, GPL-2.0) and free game data (Freedoom, BSD-3-Clause) and builds the engine, unchanged, as an ordinary static
# 64-bit Linux program with its own "Linux virtual terminal" output (frame buffer and key events). Nothing of either is in this folder.
set -e
here=$(cd "$(dirname "$0")" && pwd); root=$here/../..; out=$root/build/games/doom; mkdir -p "$out"
sh "$root/fetch.sh" doomgeneric; sh "$root/fetch.sh" freedoom-0.13.0.zip
cd "$root/build/fetched/doomgeneric/doomgeneric"; o=$(mktemp -d); trap 'rm "$o"/*.o; rmdir "$o"' EXIT
sed -n 's/^SRC_DOOM = //p' Makefile.linuxvt | tr ' ' '\n' | sed -n 's/\.o$//p' | xargs -P "$(nproc)" -I{} gcc -std=gnu17 -O2 -w -DNORMALUNIX -DLINUX -DSNDSERV -D_DEFAULT_SOURCE -I. -c {}.c -o "$o/{}.o"
gcc -static -o "$out/doom" "$o"/*.o -lm; cp "$root/build/fetched/freedoom1.wad" "$out/"
