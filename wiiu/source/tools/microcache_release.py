"""Create exact 16 MiB optional buffer-cache variant from the pinned compact build.
Same three audited Latte_ThreadEntry constants as lowcache_release.py / tinycache_release.py.
"""
from pathlib import Path
import hashlib
site = Path(__file__).resolve().parents[2]
data = bytearray((site / "build/cemu_web-compact.wasm").read_bytes())
assert hashlib.sha256(data).hexdigest() == "f7daea096a2d5edc2faed58515772f6d5a8647dc774e67dd34f6a8ef01e0df5b"
for offset in (0x2f7d61, 0x2f7da8, 0x2f7e05):
    assert data[offset:offset + 6] == bytes.fromhex("41 80 80 80 c0 00"), hex(offset)
    data[offset:offset + 6] = bytes.fromhex("41 80 80 80 88 00")
out = site / "build/cemu_web-compact-microcache.wasm"
out.write_bytes(data)
print("Verified 16 MiB microcache variant, sha256:", hashlib.sha256(data).hexdigest())
