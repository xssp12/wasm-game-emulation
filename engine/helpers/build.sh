#!/bin/sh
# build.sh OUT: the helper module, with clang and wasm-ld (no C library)
set -e
here=$(cd "$(dirname "$0")" && pwd); out=${1:-$here/helpers.wasm}
clang --target=wasm32 -O2 -nostdlib -ffreestanding -fno-builtin-memset -msimd128 -mllvm -switch-to-lookup=false -matomics -mbulk-memory -msign-ext -mno-tail-call -mnontrapping-fptoint -Wall -Wno-unused-function -Wno-misleading-indentation -Wno-parentheses -Wno-bitwise-op-parentheses -Wno-shift-op-parentheses -Wno-logical-op-parentheses \
  -Wl,--no-entry -Wl,--import-memory -Wl,--shared-memory -Wl,--max-memory=4294967296 -Wl,--import-table -Wl,--no-check-features \
  -o "$out" "$here/helpers.c"
# The memory is the guest's: constants of ours may not lie in it
if llvm-objdump -h "$out" | grep -qE " (DATA|START|DATACOUNT) "; then echo "error: the helpers have a data segment" >&2; mv "$out" "$out.bad"; exit 1; fi
ls -l "$out"
