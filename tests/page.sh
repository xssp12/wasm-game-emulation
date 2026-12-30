#!/bin/bash
# page.sh chromium|firefox PROGRAM [SECONDS] [MORE]: opens web/run.html with programs/PROGRAM.json in a browser without a window, lets it run and
# prints what the page counted: pictures in each second, the time to the first one.   MORE: further parts of the address, such as '&warm=100'
# Environment: NODE; CARD=1 draws WebGL with the graphics card, without it the processor draws in both browsers
here=$(cd "$(dirname "$0")/.." && pwd); what=$1 program=$2 seconds=${3:-60}; port=$((8900 + RANDOM % 90)); profile=$(mktemp -d "${TMPDIR:-/tmp}/page.XXXXXX")
"${NODE:-node}" "$here/engine/test/serve.mjs" "$here" $port > "$profile/said" & server=$!
address="http://127.0.0.1:$port/web/run.html?program=programs/$program.json&report&seconds=$seconds$4"
case $what in
  chromium) [ -n "$CARD" ] && draw="--use-angle=vulkan --ignore-gpu-blocklist" || draw="--use-angle=swiftshader --enable-unsafe-swiftshader"
    "${CHROMIUM:-chromium}" --headless=new --no-first-run --user-data-dir="$profile/p" $draw "$address" > /dev/null 2>&1 & ;;
  firefox) mkdir "$profile/p"; mesa=/usr/share/glvnd/egl_vendor.d/50_mesa.json
    [ -n "$CARD" ] || export LIBGL_ALWAYS_SOFTWARE=1 __GLX_VENDOR_LIBRARY_NAME=mesa __EGL_VENDOR_LIBRARY_FILENAMES=$mesa
    firefox --headless --no-remote --profile "$profile/p" "$address" > /dev/null 2>&1 & ;;
  *) echo "page.sh: chromium or firefox" >&2; kill $server; exit 2 ;;
esac
browser=$!; for ((i = 0; i < seconds + 60; i++)); do kill -0 $server 2>/dev/null || break; sleep 1; done
kill $browser $server 2>/dev/null; wait $browser $server 2>/dev/null
"${NODE:-node}" -e '
const text = require("fs").readFileSync(process.argv[1], "utf8"), line = text.split("\n").find(l => l.startsWith("{")); if (!line) { console.log("no report: " + text); process.exit(1); }
const r = JSON.parse(line), a = (r.perSecond ?? []).slice(-31, -1), sorted = [...a].sort((x, y) => x - y);
console.log(JSON.stringify({first_picture_s: r.title == null ? null : +(r.title / 1000).toFixed(1), last_30_s: {mean: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1), slowest: sorted[0], middle: sorted[a.length >> 1]}, drawn_by: r.renderer, ended: r.end, browser: r.agent}));' "$profile/said"
status=$?; echo "left behind: $profile"; exit $status
