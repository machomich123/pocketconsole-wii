"""Run independent PocketConsole regression jobs in parallel on a Windows or Linux host."""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
import json
import os
from pathlib import Path
import subprocess
import sys
import time


TOOLS = Path(__file__).resolve().parent
REGRESSIONS = (
    "test_lab", "test_queue_guard", "test_boot_v94", "test_transfer_v40",
    "test_surface_v41", "test_smooth_v89", "test_lean_shaders",
    "test_serial_compile", "test_report_v18", "test_freeze_inspector",
    "test_gpu_telemetry", "test_upload_v93",
)
REPLAY_CASES = {
    "baseline": [],
    "serial": ["--set-flag", "serialcompile"],
    "no-fast-yield": ["--set-flag", "nofastyield"],
}


@dataclass(frozen=True)
class Job:
    name: str
    command: list[str]
    timeout: int


def run_job(job, out):
    logfile = out / f"{job.name}.log"
    started = time.monotonic()
    with logfile.open("w", encoding="utf-8") as log:
        try:
            job_env = {**os.environ, "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1"}
            result = subprocess.run(job.command, stdout=log, stderr=subprocess.STDOUT,
                                    env=job_env, timeout=job.timeout)
            status = "passed" if result.returncode == 0 else "failed"
        except subprocess.TimeoutExpired:
            status = "timeout"
        except OSError as error:
            log.write(f"{error}\n")
            status = "error"
    return {"name": job.name, "status": status,
            "seconds": round(time.monotonic() - started, 2), "log": logfile.name}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--workers", type=int, choices=range(1, 9), default=4)
    parser.add_argument("--browser-workers", type=int, choices=(1, 2), default=2)
    parser.add_argument("--device-checks", action="store_true", help="Run local renderer recovery and WebGPU pixel tests")
    parser.add_argument("--gpu-runs", type=int, choices=(0, 1, 2), default=0)
    parser.add_argument("--gpu-backend", choices=("software", "system"), default="system")
    parser.add_argument("--reference", type=Path)
    parser.add_argument("--report", type=Path)
    parser.add_argument("--game", type=Path)
    parser.add_argument("--race-reference", type=Path)
    parser.add_argument("--headed", action="store_true", help="Use visible Chromium for game replays")
    parser.add_argument("--case", action="append", choices=REPLAY_CASES)
    args = parser.parse_args()
    if bool(args.report) != bool(args.game) or ((args.case or args.race_reference) and not args.report):
        parser.error("Game comparisons require both --report and --game")
    for file in (args.reference, args.report, args.game, args.race_reference):
        if file is not None and not file.is_file():
            parser.error(f"File does not exist: {file}")
    if args.reference and not args.gpu_runs:
        parser.error("--reference requires --gpu-runs")
    try:
        args.out.mkdir(parents=True, exist_ok=False)
    except FileExistsError:
        parser.error("--out must be a new directory so reports from different runs stay separate")

    jobs = [Job(suite, ["node", str(TOOLS / f"{suite}.mjs")], 45) for suite in REGRESSIONS]
    for suite in ("test_replay_report", "test_frame_budget"):
        jobs.append(Job(suite, [sys.executable, str(TOOLS / f"{suite}.py")], 45))
    browsers = []
    if args.device_checks:
        for suite in ("test_renderer_recovery", "test_presenter_pixels",
                      "test_3d_copy_fix_v75", "test_mip_drop_v43"):
            browsers.append(Job(suite, [sys.executable, str(TOOLS / f"{suite}.py")], 150))
    for index in range(args.gpu_runs):
        name = f"gpu-{index+1}"
        command = [sys.executable, str(TOOLS / "host_lab.py"), "--out",
                   str(args.out / name), "--backend", args.gpu_backend]
        if args.reference:
            command.extend(["--reference", str(args.reference)])
        browsers.append(Job(name, command, 150))
    if args.report and args.game:
        for case in dict.fromkeys(args.case or REPLAY_CASES):
            command = [sys.executable, str(TOOLS / "replay_run.py"), str(args.report),
                       "--game", str(args.game), "--out", str(args.out / case),
                       "--frame-replay", "--strict-race", *REPLAY_CASES[case]]
            if args.race_reference:
                command.extend(["--race-reference", str(args.race_reference)])
            if args.headed:
                command.append("--headed")
            browsers.append(Job(case, command, 720))

    # Separate pools let host-side checks overlap with a bounded number of browsers.
    started = time.monotonic()
    results = []
    with ThreadPoolExecutor(max_workers=args.workers) as unit_pool, \
         ThreadPoolExecutor(max_workers=args.browser_workers) as browser_pool:
        futures = [unit_pool.submit(run_job, job, args.out) for job in jobs]
        futures += [browser_pool.submit(run_job, job, args.out) for job in browsers]
        for future in as_completed(futures):
            result = future.result()
            results.append(result)
            print(f"{result['status']:>7} {result['seconds']:>6.2f}s  {result['name']}", flush=True)
    elapsed = round(time.monotonic() - started, 2)
    report = {
        "scope": "Host regression results. Concurrent wall times and frame times are not iPhone performance estimates.",
        "seconds": elapsed,
        "workers": args.workers,
        "browserWorkers": args.browser_workers,
        "jobs": sorted(results, key=lambda entry: entry["name"]),
    }
    (args.out / "matrix.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"Wall time {elapsed:.2f}s · {sum(r['status']=='passed' for r in results)}/{len(results)} passed", flush=True)
    if any(r["status"] != "passed" for r in results):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
