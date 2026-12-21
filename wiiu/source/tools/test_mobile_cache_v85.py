"""Check both supported LEB widths, shifted offsets and ambiguous signatures."""
from pathlib import Path
from mobile_cache_release import cache_sites, patch_bytes, NEW_16M, NEW_32M

for token in (NEW_32M, bytes.fromhex("4180808010")):
    data = (b"prefix" + token + bytes.fromhex("36029c01") + bytes(61)
            + token + bytes.fromhex("360214") + bytes(84)
            + token + bytes.fromhex("2000280200"))
    patched = patch_bytes(data, NEW_16M)
    assert cache_sites(patched)[:2] == (16,len(token))
    assert patch_bytes(patched, NEW_32M) == data
    for invalid in (data+data,data[:-1]):
        try:
            patch_bytes(invalid, NEW_16M)
        except ValueError:
            continue
        raise AssertionError("Accepted ambiguous or truncated instruction sequence")

build = Path(__file__).resolve().parents[2]/"build"
base = (build/"cemu_web-1792m.wasm").read_bytes()
micro = (build/"cemu_web-1792m-microcache.wasm").read_bytes()
assert cache_sites(base)[0] == 32 and cache_sites(micro)[0] == 16
assert patch_bytes(base, NEW_16M) == micro
assert sum(a!=b for a,b in zip(base,micro)) == 3
assert b"memory\x02\x03\x80\xce\x01\x80\xce\x01" in base
assert b"CEMU_JIT_GATE" in base and b"jit gate:" in base
assert b"pages: %u" in base and b"jit budget:" in base
assert b"CEMU_JIT_MODULES" in base and b"CEMU_JIT_KB" in base
print("PASS 1648 MiB, JIT configuration, 5/6 byte constants, three exact byte changes")
