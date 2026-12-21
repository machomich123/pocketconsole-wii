"""Locate the three Latte buffer-cache constants by instruction context and spacing.
Support padded and minimal signed LEB encodings, preserving instruction length.
"""
from pathlib import Path
import hashlib
import subprocess
import re

OLD_128M = bytes.fromhex("41 80 80 80 c0 00")
NEW_32M = bytes.fromhex("41 80 80 80 90 00")
NEW_16M = bytes.fromhex("41 80 80 80 88 00")

def cache_sites(data):
    matches = []
    for mib, token in [(128,OLD_128M),(32,NEW_32M),(16,NEW_16M),
                       (32,bytes.fromhex("4180808010")),(16,bytes.fromhex("4180808008"))]:
        n = len(token)
        for match in re.finditer(re.escape(token + bytes.fromhex("36029c01")), data):
            a = match.start()
            b = a + n + 65
            c = b + n + 87
            if (data.startswith(token + bytes.fromhex("360214"), b)
                    and data.startswith(token + bytes.fromhex("2000280200"), c)):
                matches.append((mib, n, (a,b,c)))
    if len(matches) != 1:
        raise ValueError(f"Expected one audited Latte cache triple, got {matches}")
    return matches[0]


def patch_bytes(src_bytes: bytes, target_const: bytes) -> bytes:
    _, width, sites = cache_sites(src_bytes)
    target = {NEW_16M:16, NEW_32M:32}[target_const]
    if width == 5:
        target_const = bytes.fromhex("41808080") + bytes([target//2])
    data = bytearray(src_bytes)
    for off in sites:
        data[off:off+width] = target_const
    if cache_sites(data) != (target,width,sites):
        raise ValueError("Invalid cache patch")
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
