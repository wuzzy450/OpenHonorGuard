#!/usr/bin/env bash
# Builds the UE1 engine to WebAssembly for the browser port.
# Usage:  ./web/build.sh [clean]
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$PWD"
. web/tools/emenv.sh >/dev/null

BUILD="$ROOT/web/build/wasm"
DIST="$ROOT/web/app/dist"

if [ "${1:-}" = "clean" ]; then
  rm -rf "$BUILD"
  echo "cleaned $BUILD"
fi

python web/native/patch_source.py

mkdir -p "$BUILD"
emcmake cmake -S web/vendor/ue1/Source -B "$BUILD" -G Ninja \
  -DUSE_SDL=ON \
  -DBUILD_STATIC=ON \
  -DBUILD_EDITOR=OFF \
  -DBUILD_VULKANDRV=OFF \
  -DBUILD_NOPENGLDRV=OFF \
  -DBUILD_NOPENGLESDRV=ON \
  -DBUILD_NOPENALDRV=ON \
  -DOPENAL_LIBRARY=-lopenal \
  -DOPENAL_INCLUDE_DIR="$ROOT/web/vendor/ue1/Thirdparty/openal-soft/include" \
  -DLIBXMP_LIBRARY= \
  -DLIBXMP_INCLUDE_DIR="$ROOT/web/vendor/ue1/Thirdparty/libxmp-lite/include/libxmp-lite" \
  -DBUILD_NULLSOUNDDRV=ON \
  -DBUILD_WINDRV=OFF \
  -DBUILD_SOFTDRV=OFF \
  -DBUILD_IPDRV=OFF \
  -DCMAKE_PROJECT_INCLUDE="$ROOT/web/native/shims.cmake"

emmake ninja -C "$BUILD" -j"${JOBS:-8}"

# Emscripten emits the JS glue as Unreal.bin (the project sets CMAKE_EXECUTABLE_SUFFIX).
mkdir -p "$DIST"
# Keep the names the glue expects: it derives the .wasm URL from the script name.
# Strip debug info so no local build paths end up in the published file.
"$EMSDK_ROOT/upstream/bin/llvm-strip" --strip-debug "$BUILD/Unreal/Unreal.wasm" -o "$DIST/Unreal.wasm"
cp "$BUILD/Unreal/Unreal.bin" "$DIST/Unreal.js"

echo
echo "built:"
ls -la "$DIST/Unreal.wasm" "$DIST/Unreal.js"
