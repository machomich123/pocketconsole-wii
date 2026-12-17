# PocketConsole Wii U (experimental)

Cemu WebAssembly port, upstream source revision 3de956f8ca50251787de306c01f73d4b54b92f43: https://github.com/longurara/Cemu_WebAssembly/tree/3de956f8ca50251787de306c01f73d4b54b92f43
Runtime: upstream wasm-latest release, SHA-256 verified against GitHub release asset digests. Cemu upstream source is https://github.com/cemu-project/Cemu; web port patches and build files under source/. MPL-2.0; see LICENSE.txt.
PocketConsole changes: static subpath support, cross-origin isolation bootstrap, mobile file-picker workflow, offline mode, and virtual touch controls. No Nintendo game files, keys, or firmware included. Import your own lawful .wua files. On iOS the OPFS import creates a local copy, so adequate free storage is needed. Initial shared WASM memory: 2.3125 GiB; Safari stability is unverified. No Wii U commercial game launch has been verified on this build.

## Mobile crash diagnostic v4
The original WASM remains unchanged. A separate generated JS launcher reduces the initial iOS pthread pool to 4 (optional 2 through 16), preserving Emscripten's dynamic worker allocation path. Records local import/initialization/memory/worker/core/first-frame checkpoints in localStorage; no remote telemetry or game upload. The current fixed guest address mapping still requires 2368 MiB initial WASM memory. This change is experimental and has not been validated in a physical iOS browser.
