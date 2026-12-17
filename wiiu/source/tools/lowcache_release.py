"""Reproduce low-cache variant of exact PocketConsole compact Cemu release.
The three constants are the inlined VHeap constructor size, initial free block
size, and renderer bufferCache_init argument in Latte_ThreadEntry (func 4594).
Do not patch any other 128MiB constants.
"""
from pathlib import Path
import hashlib
site=Path(__file__).resolve().parents[2]
src=site/'build/cemu_web-compact.wasm'
data=bytearray(src.read_bytes())
assert hashlib.sha256(data).hexdigest()=='f7daea096a2d5edc2faed58515772f6d5a8647dc774e67dd34f6a8ef01e0df5b'
old=bytes.fromhex('41 80 80 80 c0 00')
# Same length signed LEB128 (64MiB with a redundant sign-extension byte).
new=bytes.fromhex('41 80 80 80 a0 00')
for offset in (0x2f7d61,0x2f7da8,0x2f7e05):
 assert data[offset:offset+len(old)]==old,hex(offset)
 data[offset:offset+len(old)]=new
out=site/'build/cemu_web-compact-lowcache.wasm'
out.write_bytes(data)
print('64 MiB cache candidate',hashlib.sha256(data).hexdigest())
