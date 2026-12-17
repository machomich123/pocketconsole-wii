// SPDX-License-Identifier: GPL-2.0-or-later
//
// PlayAgain 0117: a GameCube or Wii disc that plays while it downloads (F84/F85, 2026-12-12).
//
// The fork's main worker (upstream-discio-worker.js) starts this worker for a disc that streams. Dolphin's
// threads read the disc through File::IOFile, which the core patch sends, for a path under /pa-stream/,
// to a channel in the wasm memory every thread shares (Common/IOFile.cpp, PaDiscStream): the reading thread
// writes its request, wakes this worker and waits on the channel word alone. This worker serves it from
// PlayAgain's lazy disc (/cores/pcsx-rearmed/lazy-disc.js, the PlayStation's, PSP's and PS2's): the bytes
// from this device's disk when they are there, else from Google Drive with a synchronous Range request,
// while the rest of the file comes down in order behind the game into the ROM cache. The main worker, which
// draws every frame, never waits on the network.
//
// Channel (Int32 words at `channel`, little-endian, see IOFile.cpp):
//   0 state   0 idle, 1 a request is waiting, 2 answered
//   1 result  bytes copied into the staging area, or -1 for a failed read
//   2 length  bytes asked (at most the staging area's size)
//   3 staging the staging area's address
//   4 offLo   5 offHi  the file offset
//   6 serial  bumped by the core for every request; an answer carries the one it served
//   7 answered the serial of the last answer
// Events go to the PlayAgain adapter on BroadcastChannel `pa-disc-stream:<nonce>`; a fresh run grant and a
// close come back the same way.
"use strict";

const ST = 0, RESULT = 1, LENGTH = 2, STAGING = 3, OFF_LO = 4, OFF_HI = 5, SERIAL = 6, ANSWERED = 7;
/** A disc this device cannot keep is read in place: the 96 MB read last stay in memory. */
const MEMORY_CHUNKS = 96;
/** lazy-disc.js's MISS_RUN: a read that misses fetches this many chunks at most in one request. */
const MISS_RUN = 4;

let words = null;
let memory = null;
let channel = 0;
let disc = null;
let store = null;
let net = null;
let reader = null;
let events = null;
let closed = false;
let fill = null;
let chunkBytes = 0;
let discSize = 0;
/**
 * Which chunks are on this device, mirrored from the store's marks (null where the store keeps none: a
 * device that cannot keep the disc), so a read that misses is known before lazy-disc's own read runs.
 */
let held = null;
/** Bytes fetched ahead of lazy-disc's synchronous read, by the range it will ask (`from-to`). */
const prefetched = new Map();
/** A miss being fetched here: lazy-disc's own waits inside it are not told again. */
let missing = false;
const stats = { reads: 0, bytes: 0, misses: 0, waitMs: 0, maxWaitMs: 0 };

/**
 * The background fill's request, paused while a read of the game's waits on the network: one link,
 * and the game's read is the one the picture waits for (20.8 Mbit/s, Mario Kart: Double Dash: a 4 MB
 * read took ~2.9 s beside the fill). The fill's stream stops (its request aborted) and goes on from the
 * byte it had got to once the read is served; lazy-disc's own fill never sees the break.
 */
/** What the worker did, for a test page listening on the stream's channel (a few events a minute). */
function trace(what) {
  post({ type: "trace", what, at: Math.round(performance.now()) });
}

function pausableStream(fetchStream) {
  let inner = null;
  let paused = false;
  let resumed = Promise.resolve();
  let wake = () => {};
  function pause() {
    if (paused) return;
    paused = true;
    resumed = new Promise((resolve) => (wake = resolve));
    if (inner) {
      // Marked: the request ends because of a pause, not because it failed (the fill may resume before it notices).
      inner.byPause = true;
      inner.abort();
    }
  }
  function resume() {
    if (!paused) return;
    paused = false;
    wake();
  }
  async function* stream(from, to, signal) {
    let at = from;
    while (at < to) {
      if (signal?.aborted) return;
      if (paused) await resumed;
      const controller = new AbortController();
      inner = controller;
      trace(`fill request ${at}-${to}`);
      const onOuter = () => controller.abort();
      signal?.addEventListener("abort", onOuter, { once: true });
      try {
        for await (const piece of fetchStream(at, to, controller.signal)) {
          at += piece.length;
          yield piece;
        }
        if (!controller.byPause || signal?.aborted) return;
      } catch (error) {
        trace(`fill request ended at ${at}: ${(error && error.message) || error}${controller.byPause ? " (paused)" : ""}`);
        // Paused (not the fill's own stop): go on from `at` once the game's read is served.
        if (!controller.byPause || signal?.aborted) throw error;
      } finally {
        signal?.removeEventListener("abort", onOuter);
        if (inner === controller) inner = null;
      }
    }
  }
  return { stream, pause, resume };
}

function post(event) {
  try {
    events?.postMessage(event);
  } catch {
    // the page has gone
  }
}

async function open(msg) {
  const stream = msg.stream;
  importScripts(new URL("/cores/pcsx-rearmed/lazy-disc.js", self.location.href).href);
  const lazy = self.PlayAgainLazyDisc;
  events = new BroadcastChannel(`pa-disc-stream:${msg.nonce}`);
  events.onmessage = (event) => {
    const m = event.data || {};
    if (m.type === "source-grant" && typeof m.grant === "string" && m.grant && typeof net?.setGrant === "function") net.setGrant(m.grant);
    if (m.type === "close") {
      close();
      post({ type: "closed" });
    }
    // Quit to Home (B's DownloadParkCapable): the download stops here and its marks are written, before the
    // leave's save; the game's reads are still served (the core runs on for that save).
    if (m.type === "stream-park") {
      try {
        disc?.stop();
      } catch {}
      trace("parked");
      post({ type: "parked" });
    }
    // The scripts' own reads (pa-disc-stream.js paStreamBlob: the region cache's disc key, the disc plan).
    if (m.type === "read" && typeof m.id === "string") {
      try {
        if (!disc || closed) throw new Error("the disc is not open");
        const bytes = readRange(Number(m.at), Number(m.length));
        post({ type: "read-reply", id: m.id, bytes: bytes.buffer });
      } catch (error) {
        post({ type: "read-reply", id: m.id, error: (error && error.message) || String(error) });
      }
    }
  };
  memory = msg.buffer;
  channel = msg.channel >>> 0;
  words = new Int32Array(memory, channel, 8);
  reader = new FileReaderSync();
  const name = await lazy.storeName(stream.storeKey);
  // Already down (a play that finished the download before): the cached file, no network.
  const finished = stream.keep !== false ? await lazy.finishedFile(name, stream.size) : null;
  if (finished) {
    disc = { slice: (a, b) => finished.slice(a, b), complete: true, stop() {}, size: stream.size };
    post({ type: "stream-complete" });
    return;
  }
  if (stream.keep !== false) {
    try {
      // Its chunk map kept: a play stopped half way picks up where it was, when the page says the copy is this file.
      store = await lazy.openOpfsStore(name, stream.size, { resume: stream.resume === true });
    } catch {
      store = null;
    }
  }
  const kept = store !== null;
  if (!store) store = lazy.memoryStore(lazy.CHUNK_BYTES);
  chunkBytes = lazy.CHUNK_BYTES;
  discSize = stream.size;
  const count = Math.ceil(stream.size / chunkBytes);
  if (kept && typeof store.mark === "function" && store.have && store.have.length === count) {
    held = Uint8Array.from(store.have);
    const mark = store.mark;
    store.mark = (i) => {
      held[i] = 1;
      mark(i);
    };
  }
  net = lazy.rangeFetcher({ url: stream.url, token: stream.token, sourceUrl: stream.sourceUrl, sourceGrant: stream.sourceGrant });
  fill = pausableStream(net.fetchStream);
  disc = lazy.createLazyDisc({
    size: stream.size,
    // A miss this worker fetched already (asynchronously, the fill stopped): lazy-disc takes those bytes.
    fetchSync: (from, to) => {
      const key = `${from}-${to}`;
      const ahead = prefetched.get(key);
      if (ahead) {
        prefetched.delete(key);
        return ahead;
      }
      return net.fetchSync(from, to);
    },
    fetchAsync: net.fetchAsync,
    fetchStream: fill.stream,
    store,
    have: store.have,
    capacityChunks: kept ? undefined : MEMORY_CHUNKS,
    readBlobSync: (blob) => reader.readAsArrayBuffer(blob),
    overlay: null,
    onProgress: (loaded, total) => post({ type: "stream-progress", loaded, total }),
    onComplete: () => post({ type: "stream-complete" }),
    onStall: (error) => trace(`fill stalled: ${(error && error.message) || error}`),
    onWait: (done, needed) => {
      if (missing) return;
      if (done === null) fill.resume();
      else fill.pause();
      post({ type: "disc-wait", done, needed });
    },
  });
  if (stream.head) disc.seed(new Uint8Array(stream.head));
  trace(`fill starts (resumed map: ${held ? held.reduce((n, b) => n + b, 0) : "none"} chunks)`);
  disc.fill().then(
    () => trace("fill ended"),
    (error) => post({ type: "stream-error", message: (error && error.message) || String(error) }),
  );
}

/** The bytes [at, at + n) of the disc, as the lazy disc has them (fetched first when they are missing). */
function readRange(at, n) {
  return new Uint8Array(reader.readAsArrayBuffer(disc.slice(at, at + n)));
}

/**
 * The requests lazy-disc's read of [start, end) would make for the chunks this device lacks (its
 * `ensure`: runs of missing chunks, MISS_RUN at most each); none when all are here or it cannot be told.
 */
function missingRuns(start, end) {
  if (!held || disc?.complete || end <= start) return [];
  const runs = [];
  const last = Math.floor((end - 1) / chunkBytes);
  let i = Math.floor(start / chunkBytes);
  while (i <= last) {
    if (held[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < held.length && !held[j] && j - i < MISS_RUN) j++;
    runs.push([i * chunkBytes, Math.min(discSize, j * chunkBytes)]);
    i = j;
  }
  return runs;
}

/**
 * A read of the game's that misses, fetched here before lazy-disc reads it: asynchronously, so the fill's
 * request really stops (an abort only takes effect once this worker's thread is free) and the read has the
 * link to itself. A synchronous Range read in lazy-disc, the fill aborted a moment before, shared the link
 * with it all the same: 4 MB took ~2.9 s at 20.8 Mbit/s instead of ~1.6 s.
 */
async function fetchAhead(at, length) {
  const runs = missingRuns(at, at + length);
  if (!runs.length) return false;
  const needed = runs.reduce((sum, [from, to]) => sum + to - from, 0);
  missing = true;
  trace(`miss ${at}+${length}: ${runs.map(([a, b]) => `${a}-${b}`).join(" ")}`);
  fill.pause();
  post({ type: "disc-wait", done: 0, needed });
  try {
    let done = 0;
    for (const [from, to] of runs) {
      const bytes = await net.fetchAsync(from, to);
      if (bytes.length === to - from) prefetched.set(`${from}-${to}`, bytes);
      done += to - from;
    }
  } catch {
    // lazy-disc's own read tries again, synchronously, and fails the read if Drive still says no.
  }
  return true;
}

/** One request from a Dolphin thread: served, copied into the staging area, answered. */
async function serve() {
  const serial = Atomics.load(words, SERIAL);
  const length = Atomics.load(words, LENGTH) >>> 0;
  const at = (Atomics.load(words, OFF_HI) >>> 0) * 0x100000000 + (Atomics.load(words, OFF_LO) >>> 0);
  const staging = Atomics.load(words, STAGING) >>> 0;
  let result = -1;
  const started = performance.now();
  try {
    if (!closed && disc) {
      // The wait the page is told lasts until lazy-disc has the bytes (its own check of them is not a second wait).
      const waited = await fetchAhead(at, length);
      let bytes;
      try {
        if (closed) throw new Error("the disc was closed");
        bytes = readRange(at, length);
      } finally {
        prefetched.clear();
        if (waited) {
          missing = false;
          post({ type: "disc-wait", done: null });
        }
        fill?.resume();
      }
      new Uint8Array(memory, staging, bytes.length).set(bytes);
      result = bytes.length;
      stats.reads += 1;
      stats.bytes += bytes.length;
    }
  } catch (error) {
    post({ type: "stream-error", message: (error && error.message) || String(error) });
  }
  const ms = performance.now() - started;
  if (ms > 50) {
    stats.misses += 1;
    stats.waitMs += ms;
    stats.maxWaitMs = Math.max(stats.maxWaitMs, ms);
  }
  // An answer for a request the core gave up on (its 60 s) is dropped: the core asks again.
  if (Atomics.load(words, SERIAL) !== serial || Atomics.load(words, ST) !== 1) return;
  Atomics.store(words, RESULT, result);
  Atomics.store(words, ANSWERED, serial);
  Atomics.store(words, ST, 2);
  Atomics.notify(words, ST);
}

async function loop() {
  for (;;) {
    const state = Atomics.load(words, ST);
    if (state === 1) {
      // The fill's next piece and the page's messages get their turn while the core consumes the answer
      // (the wait below resolves as a task, never a microtask).
      await serve();
      continue;
    }
    const wait = Atomics.waitAsync(words, ST, state);
    if (wait.async) await wait.value;
  }
}

function close() {
  if (closed) return;
  closed = true;
  try {
    disc?.stop();
  } catch {}
  try {
    if (store && !disc?.complete && store.close) store.close();
  } catch {}
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === "open") {
      await open(msg);
      self.postMessage({ type: "ready" });
      loop();
    } else if (msg.type === "stats") {
      self.postMessage({ type: "stats", id: msg.id, stats: { ...stats, loaded: disc?.loaded ?? 0, complete: !!disc?.complete } });
    } else if (msg.type === "close") {
      close();
      self.postMessage({ type: "closed" });
    }
  } catch (error) {
    self.postMessage({ type: msg.type === "open" ? "failed" : "error", id: msg.id, message: (error && error.message) || String(error) });
  }
};
