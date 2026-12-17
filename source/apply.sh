#!/usr/bin/env bash
# PlayAgain's patch series on top of the fork's core (Remenby31/wasm-dolphin 50f0c362,
# Dolphin e22551ea + its 150 locked patches). Not a repository: patch files, applied in order.
#   0001  vendor/dolphin: InputCommon/ControllerInterface/PlayAgain/PlayAgainWiimote.{h,cpp}
#         (four CI devices "PlayAgain/0..3/Wii Remote", the shared block and the pa_wiimote_* C API),
#         the backend's registration (ControllerInterface.cpp), its CMake entry, and the
#         per-update connect hook (BTEmu.cpp). All under __EMSCRIPTEN__/EMSCRIPTEN.
#   0002  the fork: dolphin_web_core.cpp calls ciface::PlayAgain::InitializeWiimotes() after the
#         pads; upstream-discio-worker.js adds the block's address to its "direct-pad" message.
#   0101  the dcbx-loop invalidation rule the same with the JIT on and off (R5); -dolphin + -fork;
#         ?dcbxskip=legacy restores the old rule.
#   0102  harness only: frame-locked replay (pad and Wii Remote scripts keyed to fields since a
#         state load) and digests (validationPaReplay), guest memory peek (validationPaPeek).
#   0103  MEM2 inline (Wii): compiled blocks, region fragments and the uncompiled blocks' C++ paths;
#         stores through the cached 0x9 view only; the oracles' MEM2 states (--mem2). ?mem2inline=0.
#   0104  the direct RunWasmBlock dispatch arm, compiled in and switched at run time. ?directdispatch=0.
#   0105  rotate byte swaps in block modules, block-cache key v2. ?blockbswap=0.
#   0106  harness only: wasm blocks only for block starts in a range (validationPaJitRange,
#         replay.mjs --jitrange), for bisecting a JIT-on/JIT-off digest difference.
#   0107  J2 first step (fork scripts only): a Wii disc gets a region cache key and its compilation
#         plan from guest RAM (src/aot-ram.js) when the disc plan fails or is empty; a function that runs
#         on into the next one (the _savegpr/_restgpr ladders) takes the words up to the end of the
#         flow, and functions holding rfi/sc stay with the JIT. Needs ?aot=1.
#         Harness: src/pa-j2.json install/function filters for bisecting.
#   0108  the game's own save in and out of the user directory (a raw memory card for a GameCube
#         game, a Wii title's data files; worker messages paSaveFiles / paPutSaveFiles), and the
#         emulation speed changed while a game runs (SetEmulationSpeed, worker message paSetSpeed).
#   0109  fork scripts only: a CREATE_BIND_GROUP blob (malloc'd by the producer, never freed before)
#         is freed when its bind group is destroyed. Wii Sports lost about 8 MB a minute to them and
#         the core aborted out of memory after about 31 minutes.
#   0110  fork scripts only: a compiled module is named as the core has named it since 0105
#         (wasm-block-sha256-v2). With v1 in the scripts every compile request was refused and every
#         region missing from the module map: the CPU thread compiled everything itself on every
#         launch and no block was stored.
#   0111  the console CPU's clock (Dolphin's clock override) changed while a game runs:
#         SetCpuOverclock no longer refuses a running core, worker message paSetOverclock.
#         PlayAgain's CPU headroom is given after the boot and taken back on a slow device.
#   0112  fork scripts only: Dolphin's own GameCube fonts (Droid Sans, Apache-2.0) for every game.
#         The worker fetches sys/GC/font_western.bin and font_japanese.bin, checks their SHA-256
#         (src/system-fonts.js) and writes them into /dolphin-sys/GC before any boot. The files are
#         vendor/dolphin/Data/Sys/GC's, copied unchanged below with font-licenses.txt.
#   0113  fork scripts only (opt-in ?wgpuasyncpipe=1, on by default since 0116): a render pipeline the prewarm did not have
#         ready is compiled with createRenderPipelineAsync, its draws skipped until it is ready,
#         instead of the synchronous call the replay worker stalled behind in a first session.
#   0114  Dolphin: a region module waiting to be installed is no longer dropped by an
#         invalidation that changed nothing (its install checks its hashes), and a module refused
#         for its code at install is looked at again every 2 s, 60 times at most.
#   0115  fork scripts only: a plan from guest RAM (a Wii game) may hold 8 MiB of code (4 MiB
#         before); a RAM plan kept under the old bound is made again once.
#   0116  fork scripts only: 0113's background pipeline compile on by default; the frame's
#         address wgpuasyncpipe=0 turns it off.
#   0117  a disc that plays while it downloads (F84/F85): Dolphin's DirectIOFile reads of a path
#         under /pa-stream/ go through a channel in the wasm memory to PlayAgain's disc-read worker
#         (src/pa-disc-stream-worker.js, on lazy-disc.js), so a read waiting on the network blocks
#         only the thread that read, never the worker that draws the frames (-dolphin); the fork
#         scripts mount a stream descriptor there and start that worker (src/pa-disc-stream.js,
#         upstream-discio-worker.js, remote-disc.js, app.js's window.__paMountDisc) (-fork).
#   0118  fork scripts only: RetroAchievements reads the console's memory from the page (worker message
#         paRaMemory: the shared memory and where MEM1 and, on a Wii, MEM2 sit in it). Read only.
# Rule: a file ending in -dolphin.patch applies to vendor/dolphin, every other one to the fork.
# Usage: apply.sh [checkout]   (after build.sh steps 1-4 have synced and patched vendor/dolphin)
#        then: node tools/build-core-repro.mjs --no-sync --allow-dirty --jobs 8
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=${1:-$HOME/.cache/playagain/dolphin-web/wasm-dolphin}
for p in "$HERE"/patches/[0-9][0-9][0-9][0-9]-*.patch; do
  case "$p" in
    *-dolphin.patch) git -C "$SRC/vendor/dolphin" apply "$p" ;;
    *) git -C "$SRC" apply "$p" ;;
  esac
  echo "applied $(basename "$p")"
done
# 0112's fonts, served beside the scripts as Dolphin's tree has them.
mkdir -p "$SRC/sys/GC"
cp "$SRC/vendor/dolphin/Data/Sys/GC/font_western.bin" "$SRC/vendor/dolphin/Data/Sys/GC/font_japanese.bin" \
  "$SRC/vendor/dolphin/Data/Sys/GC/font-licenses.txt" "$SRC/sys/GC/"
echo "build with: (cd $SRC && node tools/build-core-repro.mjs --no-sync --allow-dirty --jobs 8)"
