// PlayAgain (J2, first step): the compilation plan of a game whose disc the
// planner cannot read (a Wii disc: encrypted partitions, NKit), built from
// the code as it sits in the emulated RAM once the game runs. Nothing here
// trusts what it finds: every function carries the hash of its code, and the
// core translates and installs only code that still matches it.
//
// What counts as code: RAM is cut in CHUNK-byte chunks; a chunk with at least
// MIN_BLR `blr` words is code (a text section has one every few dozen
// instructions, data almost never holds 0x4e800020). Adjacent code chunks
// form one executable segment. Roots: the targets of every `bl` found in
// those segments that land in one of them (functions as the game calls
// them), walked on trial so a stray word costs nothing, then the blocks the
// local profile saw running.
import { GuestImage, RAM_MAX_EXEC_BYTES } from "./aot-image.js";
import { CONF_POINTER, CONF_PROFILE, discover } from "./aot-discovery.js";
import { buildPlan, fnv1a64Hex, planModule, regionHash, regionSha256 } from "./aot-plan.js";
import { encodeProfile, PROFILE_REAL_MODE } from "./aot-profile.js";

export const RAM_BASE = 0x80000000;
const CHUNK = 16 << 10;
const MIN_BLR = 6;
const BLR = 0x4e800020;

// ram: Uint8Array copy of MEM1 (big-endian guest bytes), at RAM_BASE.
export function codeSegmentsOfRam(ram, { chunk = CHUNK, minBlr = MIN_BLR } = {}) {
  const view = new DataView(ram.buffer, ram.byteOffset, ram.byteLength);
  const segments = [];
  let open = -1;
  const chunks = Math.floor(ram.byteLength / chunk);
  for (let c = 0; c <= chunks; c++) {
    let blr = 0;
    if (c < chunks) {
      const end = (c + 1) * chunk;
      for (let o = c * chunk; o < end; o += 4) if (view.getUint32(o, false) === BLR) blr++;
    }
    const isCode = blr >= minBlr;
    if (isCode && open < 0) open = c;
    if (!isCode && open >= 0) {
      segments.push([open * chunk, c * chunk]);
      open = -1;
    }
  }
  return segments;
}

// Keeps the segments the profile ran in first, then the largest, under the
// image's bound on executable bytes.
function boundSegments(segments, hot, max) {
  const total = segments.reduce((n, [s, e]) => n + e - s, 0);
  if (total <= max) return segments;
  const weight = (seg) => hot.reduce((n, pc) => n + (pc >= seg[0] && pc < seg[1] ? 1 : 0), 0);
  const ranked = segments.map((seg) => ({ seg, w: weight(seg) })).sort((a, b) => b.w - a.w || (b.seg[1] - b.seg[0]) - (a.seg[1] - a.seg[0]));
  const kept = [];
  let left = max;
  for (const { seg } of ranked) {
    const size = seg[1] - seg[0];
    if (size <= left) {
      kept.push(seg);
      left -= size;
    } else if (left >= CHUNK && !kept.length) {
      kept.push([seg[0], seg[0] + left]);
      left = 0;
    }
  }
  return kept.sort((a, b) => a[0] - b[0]);
}

// The word before an entry ends the flow: blr, bctr, an unconditional b (not
// bl), rfi, or padding (zero).
function endsFlow(w) {
  if (w === 0 || w === BLR || w === 0x4e800420 || w === 0x4c000064) return true;
  return (w >>> 26) === 18 && (w & 1) === 0;
}

// rfi, sc. (A mtmsr stays: the core's regions guard it, patch 0183, and go on when it changed EE alone.)
function changesMode(w) {
  const op = w >>> 26, x = (w >>> 1) & 0x3ff;
  return (op === 19 && x === 50) || op === 17;
}

export function planRam(ram, { profile = null, gameId = null, options = {}, maxExecBytes = RAM_MAX_EXEC_BYTES } = {}) {
  const view = new DataView(ram.buffer, ram.byteOffset, ram.byteLength);
  const hot = [];
  for (const b of profile?.blocks ?? []) if (!((b[3] ?? 0) & PROFILE_REAL_MODE)) hot.push((b[0] >>> 0) - RAM_BASE);
  const code = boundSegments(codeSegmentsOfRam(ram), hot, maxExecBytes);
  if (!code.length) throw new Error("ram plan: no code found in guest memory");
  // The image: code segments executable, what lies between them as data
  // (jump tables, pointers). Data past the last code segment is left out:
  // heaps hold stale words that only cost trials.
  const segments = [];
  let cursor = code[0][0];
  for (const [s, e] of code) {
    if (s > cursor) segments.push({ start: RAM_BASE + cursor, bytes: ram.subarray(cursor, s), exec: false, name: `data${segments.length}` });
    segments.push({ start: RAM_BASE + s, bytes: ram.subarray(s, e), exec: true, name: `text${segments.length}` });
    cursor = e;
  }
  const tail = Math.min(ram.byteLength, cursor + (2 << 20));
  if (tail > cursor) segments.push({ start: RAM_BASE + cursor, bytes: ram.subarray(cursor, tail), exec: false, name: "data-tail" });
  const image = new GuestImage(segments, { maxExecBytes });
  // Roots: bl targets inside the code.
  const targets = new Map();
  for (const [s, e] of code) {
    for (let o = s; o < e; o += 4) {
      const w = view.getUint32(o, false);
      if ((w >>> 26) !== 18 || (w & 3) !== 1) continue; // bl, relative
      const disp = ((w & 0x03fffffc) << 6) >> 6;
      const t = (RAM_BASE + o + disp) >>> 0;
      if (image.isExec(t)) targets.set(t, (targets.get(t) || 0) + 1);
    }
  }
  const entryPoints = [];
  for (const addr of [...targets.keys()].sort((a, b) => a - b)) entryPoints.push({ addr, source: "ram-call", confidence: CONF_POINTER, trial: true, forceEntry: true });
  const inImage = [];
  const dynamic = [];
  for (const b of profile?.blocks ?? []) {
    const [s, e, , flags = 0] = b;
    if (!(flags & PROFILE_REAL_MODE) && image.isExec(s)) {
      entryPoints.push({ addr: s, source: "profile", confidence: CONF_PROFILE, trial: true });
      inImage.push(b);
    } else {
      dynamic.push({ start: s, end: e, mode: flags & PROFILE_REAL_MODE ? "real" : "virt", source: "profile" });
    }
  }
  const result = discover(image, { ...options, entryPoints });
  const read32 = (a) => image.read32(a);
  const codeHash = fnv1a64Hex(new Uint8Array(code.flatMap(([s, e]) => [s >>> 24, (s >>> 16) & 255, (s >>> 8) & 255, s & 255, e >>> 24, (e >>> 16) & 255, (e >>> 8) & 255, e & 255])));
  const plan = buildPlan({
    disc: { gameId, dolHash: codeHash },
    modules: [planModule(result, { id: 0, kind: "dol", read32, profile: inImage })],
    dynamic
  });
  // A function whose code runs on into the next one (the _savegpr_N/_restgpr_N
  // ladders, entered at any rung, which every prologue and epilogue calls)
  // takes the words up to where the flow ends: the block that starts in it
  // runs that far, and a region that stopped at the next rung ended its slice
  // at a point no block-only run has (seen as stale stack words that differ,
  // bowling replay, 2026-11-15). Left to the JIT they cost Wii Sports 20
  // million returns to the dispatcher in 30 s; inside, CPU-thread busy fell
  // 0.745 -> 0.645 in bowling and 0.646 -> 0.562 in tennis, with equal
  // digests (2026-11-17). One still open after 64 words is left to the JIT.
  // So is a function that leaves the mode (rfi, sc: the context switch, the
  // interrupt gates): blocks and regions end around those at different
  // instructions (OSLoadContext, same replay, field 400).
  let fallInto = 0, modeChange = 0, extended = 0;
  if (options.keepFallInto !== true) {
    for (const f of plan.modules[0].functions) {
      // A function whose code runs on into the next one (a rung of a ladder) takes the words up to
      // where the flow ends, as the block that starts in it does.
      const last = f.ranges[f.ranges.length - 1];
      let end = last[1], n = 0;
      while (n < 64 && image.isExec(end) && !endsFlow(read32((end - 4) >>> 0) ?? 0)) { end += 4; n++; }
      const open = !endsFlow(read32((end - 4) >>> 0) ?? 0);
      const mode = f.ranges.some(([s, e]) => {
        for (let a = s; a < e; a += 4) if (changesMode(read32(a) ?? 0)) return true;
        return false;
      });
      if (open || mode) {
        f.hash = null;
        f.sha256 = null;
        if (open) fallInto++;
        else modeChange++;
        continue;
      }
      if (end !== last[1]) {
        last[1] = end;
        f.hash = regionHash(read32, f.ranges);
        f.sha256 = regionSha256(read32, f.ranges);
        extended++;
      }
    }
  }
  plan.identity = {
    dolHash: codeHash,
    apploaderHash: null,
    rels: [],
    profileHash: profile ? fnv1a64Hex(encodeProfile(profile)) : null,
    hintsHash: null
  };
  plan.ram = { segments: code.map(([s, e]) => [RAM_BASE + s, RAM_BASE + e]), roots: targets.size, fallInto, modeChange, extended, maxExecBytes };
  return plan;
}
