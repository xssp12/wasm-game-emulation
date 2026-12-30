#!/bin/sh
# fetch.sh NAME: gets one input of inputs.txt into build/fetched and checks it. What is there already and right is not fetched again, so the
# files can also be put there by hand.
set -e
here=$(cd "$(dirname "$0")" && pwd); to=$here/build/fetched; mkdir -p "$to"
set -- $(grep "^$1 " "$here/inputs.txt"); name=$1 sum=$2 from=$3; [ -n "$from" ] || { echo "fetch.sh: not in inputs.txt" >&2; exit 2; }
right() { [ "$(sha256sum "$1" 2>/dev/null | cut -d' ' -f1)" = "$2" ]; }
case $sum in
commit:*) c=${sum#commit:}
  [ -d "$to/$name/.git" ] || git clone --quiet "$from" "$to/$name"
  git -C "$to/$name" checkout --quiet "$c"; [ "$(git -C "$to/$name" rev-parse HEAD)" = "$c" ];;
file:*) rest=${sum#file:} f=${rest%%:*} s=${rest#*:}
  right "$to/$f" "$s" || { curl -fL -o "$to/$name" "$from"; unzip -ojq "$to/$name" "*/$f" -d "$to"; right "$to/$f" "$s"; } || { echo "fetch.sh: $f is not the file it should be" >&2; exit 1; };;
*) right "$to/$name" "$sum" || { curl -fL -o "$to/$name" "$from"; right "$to/$name" "$sum"; } || { echo "fetch.sh: $name is not the file it should be" >&2; exit 1; };;
esac
