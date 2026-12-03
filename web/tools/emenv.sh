#!/usr/bin/env bash
# Activates the local emsdk install for this project's wasm builds.
# Source it:  . web/tools/emenv.sh
# emsdk on this machine has no `emcc` wrapper on PATH, so we call emcc.py directly.

export EMSDK_ROOT="${EMSDK_ROOT:-$HOME/emsdk}"
export EM_CONFIG="${EM_CONFIG:-$EMSDK_ROOT/.emscripten}"

if [ ! -f "$EM_CONFIG" ]; then
  echo "emenv: no emsdk config at $EM_CONFIG" >&2
  return 1 2>/dev/null || exit 1
fi

export EMSCRIPTEN_ROOT="$EMSDK_ROOT/upstream/emscripten"

emcc()  { python "$EMSCRIPTEN_ROOT/emcc.py"  "$@"; }
emcxx() { python "$EMSCRIPTEN_ROOT/em++.py"  "$@"; }
emar()  { python "$EMSCRIPTEN_ROOT/emar.py"  "$@"; }
emranlib() { python "$EMSCRIPTEN_ROOT/emranlib.py" "$@"; }
emcmake()  { python "$EMSCRIPTEN_ROOT/emcmake.py"  "$@"; }
emmake()   { python "$EMSCRIPTEN_ROOT/emmake.py"   "$@"; }

export -f emcc emcxx emar emranlib emcmake emmake

echo "emenv: emscripten $(python "$EMSCRIPTEN_ROOT/emcc.py" --version 2>/dev/null | head -1 | awk '{print $2}')"
