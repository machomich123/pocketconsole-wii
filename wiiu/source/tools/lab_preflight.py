"""Local read-only diagnostic. Does not pair devices, read user logs, or start the emulator."""
import importlib.util, json, platform, shutil, statistics, time
from pathlib import Path

def main():
    root=Path(__file__).resolve().parents[2]
    t=[]
    for _ in range(3):
        start=time.perf_counter()
        total=sum(range(5000000))
        if total!=12499997500000:raise RuntimeError("invalid timing run")
        t.append(round(time.perf_counter()-start,4))
    js=(root/'build/cemu_web-mobile.js').read_text(encoding='utf8')
    print(json.dumps(dict(os=platform.system(),python=platform.python_version(),
        modules={k:bool(importlib.util.find_spec(k)) for k in ['playwright','pymobiledevice3']},
        commands={k:bool(shutil.which(k)) for k in ['node','idevicesyslog','idevicecrashreport']},
        transfer_hook='kind:"transferStep"' in js, capture_chunks='final:false,ops:batch' in js,
        timing_seconds=t,median_seconds=statistics.median(t)),indent=2))

if __name__=='__main__':main()
