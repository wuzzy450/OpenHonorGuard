OpenHonorGuard
==============

[![OpenHonorGuard: Klingon Honor Guard in your browser](.github/thumbnail.png)](https://wuzzy450.github.io/OpenHonorGuard/)

Play Star Trek: The Next Generation - Klingon Honor Guard (1998) in your
web browser. No installer, no CD drive, no compatibility patches.

    >>> Play now: https://wuzzy450.github.io/OpenHonorGuard/ <<<

Discord (help and updates): https://discord.gg/nuvpXycag8
Support on Ko-fi:           https://ko-fi.com/wuzzy450


YOU NEED YOUR OWN COPY OF THE GAME
----------------------------------
This project contains no game files. Nothing from the game is uploaded
anywhere: your files are read and installed inside your own browser.


HOW TO PLAY
-----------
1. Open the "Play now" link above (Chrome or Edge recommended).
2. Drop in your game files. Any of these work, in any mix:
     - the two disc images (.iso, or .cue/.bin)
     - ZIP archives of the discs
     - an already-installed game folder
     - optional: the official 1.1 patch and CD music files

   RECOMMENDED: the two .zip (CUE/BIN) rips of Disc 1 and Disc 2, plus
   the 1.1 patch (khg_v11.exe, or the zip it came in). That way all the
   music works: the Disc 2 zip carries the game's CD-audio music, which
   an .iso cannot hold. The Disc 1 .iso already includes the 1.1 patch,
   but the Disc 1 .zip does not, so add the patch with the zips.
3. Wait for the one-time install. It unpacks the discs, applies the 1.1
   patch (from the Disc 1 .iso, or the patch file you added), converts
   the cutscenes and saves everything in browser storage.
4. Play. Next time, the game starts straight away.

Controls: mouse + keyboard, or a controller (Xbox, PlayStation or
Nintendo pad, wired or Bluetooth).
  F1   settings (resolution, anti-aliasing, texture filtering, controls)
  F11  fullscreen (also Alt+Enter)
  F12  screenshot
  Esc  menu; also releases the mouse

Menus work with the mouse: point at an option and click it.

Controller: left stick moves, right stick looks, right trigger fires,
left trigger alt-fires, bumpers switch weapons, A jumps, Start opens the
menu. Text fields (player name, save names) get an on-screen keyboard.
Button layout, sensitivity, deadzone, invert Y and rumble are in
F1 > Controller.

Saves and settings are kept in your browser.


WHAT YOU GET
------------
- The real game: the original 1998 game code running on a modern
  WebAssembly build of Unreal Engine 1.
- Patch 1.1 applied automatically (from the Disc 1 .iso, or the patch file you add).
- KHG Restored included: brings back cut content such as the Chalnoth
  beast and the cut rocket types.
- All 35 cutscenes, and the CD music from a Disc 2 zip or CUE/BIN rip
  (or music files you add).
- Up to 1080p+, anti-aliasing (4x MSAA where the browser allows) and
  16x anisotropic filtering by default.


KNOWN ISSUES
------------
None known right now. Please report anything you find on the Discord.


BUILDING IT YOURSELF
--------------------
You need emsdk (in ~/emsdk, or set EMSDK_ROOT), CMake, Ninja, Python, Git
and Node.js. In Git Bash or any Unix shell:

    git clone --recursive https://github.com/wuzzy450/OpenHonorGuard
    cd OpenHonorGuard
    ./web/build.sh
    node web/dev-server.mjs 8099

Then open http://127.0.0.1:8099/

Every push to main publishes web/app to GitHub Pages automatically.


CREDITS AND LEGAL
-----------------
- Wuzzy450: web port.
- Unreal Engine 1 source: fgsfdsfgs/UE1 (included as a git submodule).
- KHG Restored by MarkRitchie, https://www.moddb.com/mods/khg-restored
  (redistributed with credit, as its licence allows).
- ffmpeg.wasm for cutscene conversion.

Klingon Honor Guard is copyright its rights holders. Star Trek and related
marks belong to their owners. This is an unofficial fan project, not
affiliated with or endorsed by them. It ships engine code only; you must
own the game.
