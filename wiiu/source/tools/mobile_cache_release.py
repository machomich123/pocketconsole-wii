"""Reproducibly patch the audited 3 Latte_ThreadEntry buffer-cache constants in the
zero-overlap 1,648 MiB segment-table WASM (wiiu/build/cemu_web-1792m.wasm):
  - 0x441b31: inlined VHeap constructor m_totalSize
  - 0x441b78: initial free block size
  - 0x441bd5: g_renderer->bufferCache_init(size) argument

Replaces 128 MiB (41 80 80 80 c0 00) with:
  - 32 MiB (41 80 80 80 90 00) -> wiiu/build/cemu_web-1792m.wasm (-96 MiB GPU RAM)
  - 16 MiB (41 80 80 80 88 00) -> wiiu/build/cemu_web-1792m-microcache.wasm (-112 MiB GPU RAM)
"""
from pathlib import Path
import hashlib
import subprocess
import sys

BASE_SHA256 = "258661673772"
OFFSETS = (0x441b31, 0x441b78, 0x441bd5)
OLD_128M = bytes.fromhex("41 80 80 80 c0 00")
NEW_32M = bytes.fromhex("41 80 80 80 90 00")
NEW_16M = bytes.fromhex("41 80 80 80 88 00")

def patch_bytes(src_bytes: bytes, target_const: bytes) -> bytes:
    data = bytearray(src_bytes)
    for off in OFFSETS:
        cur = bytes(data[off:off + 6])
        assert cur in (OLD_128M, NEW_32M, NEW_16M), f"Unexpected bytes at {hex(off)}: {cur.hex()}"
        data[off:off + 6] = target_const
    return bytes(data)

def validate_wasm(path: Path):
    code = f"const fs=require('fs');const ok=WebAssembly.validate(fs.readFileSync({str(path)!r}));if(!ok)process.exit(1);console.log('WebAssembly.validate OK:', {path.name!r});"
    subprocess.run(["node", "-e", code], check=True)

def main():
    wiiu = Path(__file__).resolve().parents[2]
    main_wasm = wiiu / "build" / "cemu_web-1792m.wasm"
    micro_wasm = wiiu / "build" / "cemu_web-1792m-microcache.wasm"
    raw = main_wasm.read_bytes()
    h = hashlib.sha256(raw).hexdigest()
    print(f"Input {main_wasm.name}: sha256={h[:16]} size={len(raw)}")

    b32 = patch_bytes(raw, NEW_32M)
    b16 = patch_bytes(raw, NEW_16M)
    main_wasm.write_bytes(b32)
    micro_wasm.write_bytes(b16)

    validate_wasm(main_wasm)
    validate_wasm(micro_wasm)
    print(f"32 MiB {main_wasm.name}: sha256={hashlib.sha256(b32).hexdigest()}")
    print(f"16 MiB {micro_wasm.name}: sha256={hashlib.sha256(b16).hexdigest()}")

if __name__ == "__main__":
    main()
