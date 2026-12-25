"""Score one steady rendered frame window. Never include menus or track loading."""
import argparse
import json
import math
from pathlib import Path
import re
import statistics

MIN_FRAMES = 384


def guest_clock_ratio(checkpoints, start_hud, end_hud):
    def milliseconds(hud):
        match = re.fullmatch(r"(\d+):([0-5]\d)\.(\d{3})", hud)
        if not match:
            raise ValueError("Expected the Time Trials clock in M:SS.mmm format")
        minutes, seconds, ms = map(int, match.groups())
        return 60000 * minutes + 1000 * seconds + ms

    stamps = {}
    for point in checkpoints:
        label = point["label"]
        if label in ("race-gas2", "measured-race"):
            if label in stamps:
                raise ValueError(f"More than one {label} checkpoint")
            stamps[label] = point["ms"]
    if set(stamps) != {"race-gas2", "measured-race"}:
        raise ValueError("Both measured-race screenshots must be present")
    wall = stamps["measured-race"] - stamps["race-gas2"]
    guest = milliseconds(end_hud) - milliseconds(start_hud)
    if wall <= 0 or guest <= 0:
        raise ValueError("Both clocks must advance during the measurement")
    return {"wallElapsedMs": wall, "guestElapsedMs": guest,
            "estimatedGuestSpeed": round(guest / wall, 4)}


def score(samples, target=30):
    if target not in (30, 60):
        raise ValueError("Target must be 30 or 60 FPS")
    gaps = [ms for _, ms in samples]
    if any(not math.isfinite(ms) or ms < 0 for ms in gaps):
        raise ValueError("Frame intervals must be finite and nonnegative")
    if len(gaps) < MIN_FRAMES:
        return {"passed": False, "reason": "need one marked steady window", "frames": len(gaps)}
    ordered = sorted(gaps)

    def percentile(q):
        return ordered[math.ceil(q * len(ordered)) - 1]

    counts = [0] * 64
    for frame, ms in samples:
        if ms >= 100:
            counts[frame % 64] += 1
    peak = max(counts)
    budget = 1000 / target
    mean = statistics.mean(gaps)
    failures = []
    if mean <= 0 or mean > budget * 1.05:
        failures.append("mean frame rate below target")
    if percentile(.95) > budget * 1.10:
        failures.append("p95 frame interval above budget")
    if percentile(.99) > budget * 1.5:
        failures.append("p99 frame interval above budget")
    if ordered[-1] >= 100:
        failures.append("at least one visible stall")
    return {
        "passed": not failures, "failures": failures, "frames": len(gaps), "targetFps": target,
        "meanFps": round(1000 / mean, 2) if mean > 0 else None, "p95Ms": percentile(.95),
        "p99Ms": percentile(.99), "maxMs": ordered[-1], "stalls": sum(counts),
        "period64": {"phase": counts.index(peak) if peak else None, "count": peak,
                     "concentrated": peak >= 4 and peak >= .75 * sum(counts)},
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Compare the verified Time Trials HUD clock with replay wall time")
    parser.add_argument("checkpoints", type=Path)
    parser.add_argument("start_hud", help="Clock read from race-gas2.png")
    parser.add_argument("end_hud", help="Clock read from measured-race.png")
    args = parser.parse_args()
    rows = [json.loads(line) for line in args.checkpoints.read_text(encoding="utf8").splitlines() if line]
    print(json.dumps(guest_clock_ratio(rows, args.start_hud, args.end_hud), indent=2))
