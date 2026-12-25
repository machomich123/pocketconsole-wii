"""Run PocketConsole's real WebGPU lab on this host without a phone or game file."""
import argparse
import functools
import http.server
import json
from pathlib import Path
import statistics
import threading

from playwright.sync_api import sync_playwright
from frame_budget import score


ROOT = Path(__file__).resolve().parents[2]
STORAGE_KEY = "pc.lab.v105"


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def summary(run):
    frames = [(batch["firstFrame"] + index, row)
              for batch in run["rows"] if batch["type"] == "frameBatch"
              for index, row in enumerate(batch["rows"])]
    gaps = sorted(row[0] for _, row in frames)
    phases = [0] * 64
    for frame, row in frames:
        if row[0] >= 100 and row[2] <= 10 and row[3] <= 30:
            phases[frame % 64] += 1
    return {
        "state": run["state"],
        "passes": [row["mode"] for row in run["rows"] if row["type"] == "pass"],
        "frames": len(frames),
        "medianMs": statistics.median(gaps) if gaps else None,
        "maxMs": max(gaps, default=None),
        "estimatedTextureMiB": max((row[4] for _, row in frames), default=None),
        "unexplainedPhaseCounts64": phases,
        "frameBudget30": score([(frame, row[0]) for frame, row in frames], target=30),
        "frameBudget60": score([(frame, row[0]) for frame, row in frames], target=60),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--reference", type=Path, help="Optional iPhone GPU lab JSON")
    parser.add_argument("--race-load", action="store_true", help="Recreate the V118 phone loading counters with synthetic GPU work")
    parser.add_argument("--backend", choices=("software", "system"), default="software")
    args = parser.parse_args()
    server = http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(Handler, directory=str(ROOT)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}/lab.html?v=105"
    try:
        with sync_playwright() as playwright:
            flags = ["--mute-audio", "--enable-unsafe-webgpu"]
            if args.backend == "software":
                flags.append("--use-angle=swiftshader")
            browser = playwright.chromium.launch(args=flags)
            try:
                context = browser.new_context(service_workers="block")
                page = context.new_page()
                page.goto(url)
                if args.race_load:
                    args.out.parent.mkdir(parents=True, exist_ok=True)
                    progress = args.out.with_suffix(".progress.jsonl")
                    progress.write_text("", encoding="utf-8")
                    def save_row(row):
                        with progress.open("a", encoding="utf-8") as stream:
                            stream.write(json.dumps(row) + "\n")
                    page.expose_function("saveRaceLoadRow", save_row)
                    run = page.evaluate("""() => new Promise((resolve, reject) => {
                      const worker = new Worker('./gpu_lab.js');
                      const rows = [];
                      const timeout = setTimeout(() => {worker.terminate();reject(Error('race-load timeout'));},30000);
                      worker.onmessage = ({data}) => {
                        rows.push(data);
                        window.saveRaceLoadRow(data).catch(() => {});
                        if (['error','lost','done'].includes(data.type)) {
                          clearTimeout(timeout); worker.terminate();
                          resolve({state:data.type,rows});
                        }
                      };
                      worker.postMessage('race-load');
                    })""")
                    args.out.write_text(json.dumps(run, indent=2), encoding="utf-8")
                    if run["state"] != "done":
                        raise RuntimeError(str(run["rows"][-1]))
                    return
                page.get_by_role("button", name="Start test").click()
                page.locator("#upload:enabled").wait_for(timeout=110_000)
                run = page.evaluate("(key)=>JSON.parse(localStorage.getItem(key))", STORAGE_KEY)
                page.close()
                restored = context.new_page()
                restored.goto(url)
                restored.locator("#upload:enabled").wait_for(timeout=10_000)
                recovered = restored.evaluate("(key)=>JSON.parse(localStorage.getItem(key))", STORAGE_KEY)
                if recovered != run:
                    raise RuntimeError("The completed report changed after opening a new tab")
            finally:
                browser.close()
    finally:
        server.shutdown()
        server.server_close()

    host = summary(run)
    report = {
        "scope": "Desktop WebGPU correctness and repeatable load only; not iOS timing or Jetsam.",
        "backend": args.backend,
        "host": host,
    }
    if args.reference:
        reference = json.loads(args.reference.read_text(encoding="utf-8-sig"))
        report["reference"] = summary(reference.get("run", reference))
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "run.json").write_text(json.dumps(run, indent=2), encoding="utf-8")
    (args.out / "summary.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))
    if host["state"] != "done" or host["frames"] != 384 or len(host["passes"]) != 6:
        raise SystemExit("Host GPU lab did not complete all expected work")


if __name__ == "__main__":
    main()
