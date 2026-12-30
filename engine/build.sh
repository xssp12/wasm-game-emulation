#!/bin/sh
# Builds the compiler (Rust) and the helpers (C) and puts both modules beside engine.mjs.
set -e
here=$(cd "$(dirname "$0")" && pwd)
(cd "$here/compiler" && cargo build --release --target wasm32-unknown-unknown)
sh "$here/helpers/build.sh" "$here/helpers.wasm"
cp "$here/compiler/target/wasm32-unknown-unknown/release/x86_to_wasm.wasm" "$here/compiler.wasm"
