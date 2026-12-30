#!/bin/bash
# build.sh SDL2-SOURCE [32|64] [OUTDIR]: libSDL2-2.0.so.0 with our video and sound drivers.
# The source of SDL2 is not changed; the four lines that name our drivers go into a copy.
set -e
here=$(cd "$(dirname "$0")" && pwd); src=$(realpath "$1"); b=${2:-32}; out=${3:-$here/../../build/guest$b}; w=$here/../../build/sdl$b; mkdir -p "$w/obj" "$w/inc" "$out"
mkdir -p "$w/tree"; ln -sfn "$w/inc" "$w/tree/include"
cmp -s "$here/SDL_config.h" "$w/inc/SDL_config.h" || { cp "$src"/include/*.h "$w/inc/"; cp "$here/SDL_config.h" "$w/inc/SDL_config.h"; }
cp -ru "$src/src" "$w/tree/"; mkdir -p "$w/tree/src/video/wge" "$w/tree/src/audio/wge"
cp -u "$here/video/"*.c "$w/tree/src/video/wge/"; cp -u "$here/audio/"*.c "$w/tree/src/audio/wge/"
v=$w/tree/src/video a=$w/tree/src/audio
grep -q WGE_bootstrap $v/SDL_video.c || { sed -i 's/^static VideoBootStrap \*bootstrap\[\] = {$/&\n#ifdef SDL_VIDEO_DRIVER_WGE\n    \&WGE_bootstrap,\n#endif/' $v/SDL_video.c; sed -i 's/^extern VideoBootStrap DUMMY_bootstrap;$/&\nextern VideoBootStrap WGE_bootstrap;/' $v/SDL_sysvideo.h; }
grep -q WGEAUDIO_bootstrap $a/SDL_audio.c || { sed -i 's/^static const AudioBootStrap \*const bootstrap\[\] = {$/&\n#ifdef SDL_AUDIO_DRIVER_WGE\n    \&WGEAUDIO_bootstrap,\n#endif/' $a/SDL_audio.c; sed -i 's/^extern AudioBootStrap DUMMYAUDIO_bootstrap;$/&\nextern AudioBootStrap WGEAUDIO_bootstrap;/' $a/SDL_sysaudio.h; }
grep -q WGE_bootstrap $v/SDL_video.c && grep -q WGEAUDIO_bootstrap $a/SDL_audio.c || { echo "SDL2's driver lists were not found"; exit 1; }
cd "$w/tree/src"
f="-include $here/old_glibc.h -m$b -O2 -fPIC -msse2 -D_REENTRANT -DUSING_GENERATED_CONFIG_H -DHAVE_LINUX_VERSION_H -Dstrtol=strtol -fvisibility=hidden -DDLL_EXPORT -I$w/inc -I$v/khronos -fno-stack-protector -U_FORTIFY_SOURCE -w"
# SDL2 mixes unsigned long and unsigned long long, which are the same there; new compilers refuse it.
[ $b = 64 ] && f="$f -Wno-incompatible-pointer-types"
[ $b = 32 ] && f="$f -march=i686 -mfpmath=sse -mtune=generic -mincoming-stack-boundary=2"
list=$(ls *.c {atomic,audio,audio/dummy,audio/disk,audio/wge,cpuinfo,dynapi,events,file,filesystem/unix,haptic,haptic/dummy,joystick,joystick/dummy,joystick/virtual,libm,loadso/dlopen,locale,locale/unix,misc,misc/unix,power,power/linux,render,render/opengl,render/software,sensor,sensor/dummy,stdlib,thread,thread/pthread,timer,timer/unix,video,video/dummy,video/offscreen,video/wge,video/yuv2rgb,core/unix,hidapi}/*.c core/linux/SDL_threadprio.c)
todo=(); for c in $list; do o=$w/obj/$(echo ${c%.c} | tr / _).o; [ $o -nt $c ] && [ $o -nt "$here/SDL_config.h" ] && [ $o -nt "$here/old_glibc.h" ] && [ $o -nt $v/SDL_sysvideo.h ] || todo+=("$c"); done
printf '%s\n' "${todo[@]}" | grep . | xargs -r -P 2 -I{} sh -c 'gcc '"$f"' -c {} -o '"$w"'/obj/$(echo {} | sed "s/\.c$//" | tr / _).o || exit 255'
gcc -m$b -shared -Wl,-soname,libSDL2-2.0.so.0 -Wl,--no-undefined -Wl,-O1 -o "$out/libSDL2-2.0.so.0" "$w"/obj/*.o -static-libgcc -lm -Wl,--no-as-needed "$(gcc -m$b -print-file-name=libdl.so.2)" "$(gcc -m$b -print-file-name=libpthread.so.0)"      # systems before 2.34 have threads and dlopen in files of their own
strip --strip-unneeded "$out/libSDL2-2.0.so.0"; ln -sf libSDL2-2.0.so.0 "$out/libSDL2.so"
