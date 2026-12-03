# Injected into the UE1 project via -DCMAKE_PROJECT_INCLUDE so the wasm build gets
# its port shims without passing space-containing paths through CMAKE_CXX_FLAGS
# (the project lives under "C:/Games/Klingon Honor Guard", and CMake splits flags on spaces).

# <android/log.h> shim and any future platform headers.
include_directories("${CMAKE_CURRENT_LIST_DIR}/shims")

# Emscripten's SDL2 port must be enabled at both compile and link time.
add_compile_options(-sUSE_SDL=2)
add_link_options(-sUSE_SDL=2)

# The renderer (NOpenGLESDrv) feeds GLES2 client-side vertex and index arrays
# straight from engine memory. WebGL 1 rejects those ("no buffer is bound to
# enabled attribute" on every draw), so the context must be WebGL 2, where they
# are legal. This also matches the port's WebGPU plans: WebGL2 is the interim.
add_link_options(-sMIN_WEBGL_VERSION=2 -sMAX_WEBGL_VERSION=2)

# WebGL has no client-side vertex or index arrays, but NOpenGLESDrv hands GL ES2
# client arrays straight from engine memory (glVertexAttribPointer with a data
# pointer, glDrawElements with an index pointer). Without emulation every draw
# fails with "no buffer is bound to enabled attribute". FULL_ES2 makes
# Emscripten copy those arrays into buffers behind the GL calls.
add_link_options(-sFULL_ES2)

# UE1 passes FString objects through variadic printf-style helpers (a 1998 MSVC-ism).
# clang promotes -Wnon-pod-varargs to an error; the behavior is what the engine
# already relied on, so keep it a warning.
add_compile_options(-Wno-non-pod-varargs)

# Do not turn warnings into errors while the port is still being stood up.
add_compile_options(-Wno-error)

# Emit a module the page can drive: the engine must not start until the user's
# game data has been mounted into the virtual filesystem, and the process should
# not tear down the runtime when main() returns.
add_link_options(
  -sMODULARIZE=1
  -sEXPORT_NAME=KHGModule
  -sINVOKE_RUN=0
  -sEXIT_RUNTIME=0
  -sFORCE_FILESYSTEM=1
  -sEXPORTED_RUNTIME_METHODS=['FS','callMain','UTF8ToString','addRunDependency','removeRunDependency','ccall']
)

# The engine is heavily pointer-based; allow the heap to grow and keep a sane initial size.
add_link_options(-sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=268435456 -sMAXIMUM_MEMORY=2147483648)

# Emscripten's default stack is 64 KB, which UE1 exhausts: the script VM recurses
# through nested actor/state calls, and map load runs several deep chains at once.
# 8 MB matches what the engine assumes of a native thread stack.
add_link_options(-sSTACK_SIZE=8388608)

# Phase 0 diagnostics: the engine aborted as `Aborted(undefined)`, which names no
# cause. Assertions turn internal Emscripten failures into a message plus a stack
# trace; the stack-overflow check catches runaway engine recursion. Both are
# cheap enough to leave on while the port is being stood up (drop ASSERTIONS for
# release builds once it boots).
add_link_options(-sASSERTIONS=1 -sSTACK_OVERFLOW_CHECK=2)
add_compile_options(-g)
add_link_options(-g)

# UE1 reports every fatal error by throwing (appThrowf -> throw) and catching it in
# the loader, which then prints a real message. Emscripten disables catching at
# link time by default, so those throws killed the runtime as
# `Aborted(undefined)` before the engine could say what went wrong.
# It must be on at *compile* time too: without it every try/catch in the engine
# is compiled out, so a recoverable 'object not found' (e.g. the missing
# Title.Title music M02 asks for) escaped the frame callback and froze the game
# on the level-load screen.
# Native wasm exception handling: the JS-emulated mode (-sNO_DISABLE_EXCEPTION_
# CATCHING) wraps every call that may throw in a JS invoke_* trampoline, and the
# engine's deep recursive serialisation then overflows the JS stack at boot.
add_compile_options(-fwasm-exceptions)
add_link_options(-fwasm-exceptions)

if(NOT DEFINED KHG_WEB_MARKER)
  set(KHG_WEB_MARKER TRUE CACHE INTERNAL "wasm port shims active")
  message(STATUS "KHG web: shims + SDL2 + modular output enabled for Emscripten")
endif()

# [web] NOpenALDrv (sound effects through Emscripten's OpenAL -> Web Audio).
# Its tracker-music dependency is replaced by a stub; see native/xmpstub.
set(KHG_WEB_XMP_STUB "${CMAKE_CURRENT_LIST_DIR}/xmpstub/xmp_web_stub.c")
