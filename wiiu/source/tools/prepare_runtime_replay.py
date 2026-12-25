"""Prepare and validate a rebuilt Cemu runtime for an isolated replay."""
import argparse
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

from mobile_cache_release import NEW_16M, cache_sites, patch_bytes


BUILD = Path(__file__).resolve().parents[2] / "build"
BASE_WASM = "cemu_web-1792m.wasm"
MICRO_WASM = "cemu_web-1792m-microcache.wasm"
MOBILE_JS = "cemu_web-mobile.js"
MEMORY_IMPORT = bytes.fromhex("6d656d6f7279020380ce0180ce01")
NETWORK_ASM = re.compile(
    r"var ASM_CONSTS=\{\d+:\(\)=>\{if\(window\.__cemuNetFlush\)window\.__cemuNetFlush\(\)\}\};"
)
CHECK_ABI = """
const fs = require('fs');
const [baseline, ...candidates] = process.argv.slice(1);
const expected = new WebAssembly.Module(fs.readFileSync(baseline));
for (const path of candidates) {
  const actual = new WebAssembly.Module(fs.readFileSync(path));
  for (const key of ['imports', 'exports']) {
    if (JSON.stringify(WebAssembly.Module[key](expected)) !== JSON.stringify(WebAssembly.Module[key](actual))) {
      throw new Error(`Runtime ${key} differ in ${path}`);
    }
  }
}
"""


def prepare(generated_js, generated_wasm, out):
    if out.exists():
        raise FileExistsError(out)
    binary = generated_wasm.read_bytes()
    if MEMORY_IMPORT not in binary or cache_sites(binary)[0] != 32:
        raise ValueError("Expected fixed 1648 MiB shared memory and a 32 MiB native cache")
    mobile = (BUILD / MOBILE_JS).read_text(encoding="utf8")
    generated = generated_js.read_text(encoding="utf8")
    old, new = NETWORK_ASM.findall(mobile), NETWORK_ASM.findall(generated)
    if len(old) != 1 or len(new) != 1:
        raise ValueError("Unexpected Emscripten ASM_CONSTS table. Review the mobile glue before replay.")
    glue = mobile.replace(old[0], new[0], 1)

    out.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=out.parent, prefix="runtime-") as temporary:
        staged = Path(temporary) / "staged"
        staged.mkdir()
        (staged / BASE_WASM).write_bytes(binary)
        (staged / MICRO_WASM).write_bytes(patch_bytes(binary, NEW_16M))
        (staged / MOBILE_JS).write_text(glue, encoding="utf8")
        subprocess.run(["node", "--check", str(staged / MOBILE_JS)], check=True)
        subprocess.run([
            "node", "-e", CHECK_ABI, str(BUILD / BASE_WASM),
            str(staged / BASE_WASM), str(staged / MICRO_WASM),
        ], check=True)
        staged.rename(out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("generated_js", type=Path)
    parser.add_argument("generated_wasm", type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    prepare(args.generated_js, args.generated_wasm, args.out)
    print(f"Prepared isolated runtime in {args.out}")
