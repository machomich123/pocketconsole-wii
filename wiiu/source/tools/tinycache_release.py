"""Create exact 32 MiB optional buffer-cache variant from the pinned compact build.
Same three audited Latte_ThreadEntry constants as lowcache_release.py.
"""
from pathlib import Path
import hashlib
site=Path(__file__).resolve().parents[2]
data=bytearray((site/'build/cemu_web-compact.wasm').read_bytes())
assert hashlib.sha256(data).hexdigest()=='f7daea096a2d5edc2faed58515772f6d5a8647dc774e67dd34f6a8ef01e0df5b'
for offset in (0x2f7d61,0x2f7da8,0x2f7e05):
 assert data[offset:offset+6]==bytes.fromhex('41 80 80 80 c0 00'),hex(offset)
 data[offset:offset+6]=bytes.fromhex('41 80 80 80 90 00')
assert hashlib.sha256(data).hexdigest()=='c5516292a05a1e34f8ed10ed7675db427d6393b91ab11de13dd69d62f398b51f'
(site/'build/cemu_web-compact-tinycache.wasm').write_bytes(data)
print('Verified 32 MiB cache variant')
