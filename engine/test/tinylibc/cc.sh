#!/bin/sh
# cc.sh OUT SOURCE [FLAGS...]: a test program with the small library, baseline x86-64 (or 32-bit with -m32)
here=$(cd "$(dirname "$0")" && pwd); out=$1 src=$2; shift 2
exec gcc -O2 -march=x86-64 -static -nostdlib -fno-stack-protector -fno-pie -no-pie -fno-builtin -fcf-protection=none -Wno-stringop-overflow -o "$out" "$src" "$here/tiny.c" "$@" -lgcc
