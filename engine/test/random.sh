#!/bin/bash
# random.sh 64|32 SEED COUNT CLASS: runs COUNT random blocks of 64-bit or 32-bit code on this computer's processor and on the engine and lists the
# first differences. CLASS: 0 all, 1 integer, 2 SSE, 3 AVX2 and BMI, 4 one VEX instruction in each block. Instead of 64 or 32 also a built random.c.
here=$(cd "$(dirname "$0")" && pwd); p=$1 s=$2 n=$3 c=$4; case $p in 64|32) mkdir -p $here/../../build/tests; o=$here/../../build/tests/random$p
  [ $o -nt $here/random.c ] || sh $here/tinylibc/cc.sh $o $here/random.c -m$p || exit 1; p=$o;; esac; T=$(mktemp -d "${TMPDIR:-/tmp}/rnd.XXXX")
timeout 60 $p $s $n $c > $T/native; timeout ${TMO:-300} ${NODE:-node} --stack-size=3000 $here/mini.mjs $p $s $n $c > $T/engine 2> $T/err
diff $T/native $T/engine | grep '^<' | head -${SHOW:-8} | cut -c3-; echo "seed $s class $c: $(wc -l < $T/native) blocks, $(diff $T/native $T/engine | grep -c '^<') differ; $(tail -1 $T/err | cut -c1-300)"; rm "$T"/native "$T"/engine "$T"/err; rmdir "$T"
