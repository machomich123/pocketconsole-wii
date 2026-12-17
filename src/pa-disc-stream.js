// SPDX-License-Identifier: GPL-2.0-or-later
//
// PlayAgain 0117: a GameCube or Wii disc that plays while it downloads (F84/F85, 2026-12-12).
//
// The page mounts a descriptor in place of a File: { paStream, nonce, name, size }, where paStream is
// PlayAgain's ImageDiscStream (src/emulator/image-stream.ts: Drive URL, token, size, cache key, the
// first 4 MiB as `head`). It crosses postMessage as plain data, like the harness's remoteDisc.
//
// - Dolphin's own disc reads (DirectIOFile on a path under /pa-stream/) never touch this worker: the core
//   patch sends them through a channel in the wasm memory to the disc-read worker
//   (pa-disc-stream-worker.js), which this module starts.
// - The WORKERFS node under /pa-stream/ only gives the disc its name and size to open() and fstat(); a
//   read through it is served from the head alone (nothing else is expected to read there).
// - The scripts' own reads (the region cache's disc key, the disc plan in its worker) are asynchronous
//   and go to the disc-read worker on the stream's BroadcastChannel, so they never wait on this worker's
//   frame loop and never block it.

export const PA_STREAM_DIR = "/pa-stream";
export const PA_DISC_WORKER_NAME = "pa-disc-stream";

export function isPaStreamDisc(x) {
  return !!x && typeof x === "object" && !!x.paStream && typeof x.paStream === "object" && typeof x.nonce === "string" &&
    !(typeof Blob === "function" && x instanceof Blob);
}

export function paChannelName(nonce) {
  return `pa-disc-stream:${nonce}`;
}

function headOf(desc) {
  const head = desc.paStream.head;
  return head ? new Uint8Array(head) : new Uint8Array(0);
}

// Blob.slice's arguments: integers, negative from the end, NaN as 0.
function clamper(size) {
  return (v, d) => {
    let n = v === undefined ? d : Math.trunc(Number(v));
    if (Number.isNaN(n)) n = 0;
    return Math.min(size, Math.max(0, n < 0 ? size + n : n));
  };
}

const readers = new Map();
function rangeReader(nonce) {
  let reader = readers.get(nonce);
  if (reader) return reader;
  const channel = new BroadcastChannel(paChannelName(nonce));
  const waiting = new Map();
  let seq = 0;
  channel.onmessage = (event) => {
    const m = event.data || {};
    if (m.type !== "read-reply" || !waiting.has(m.id)) return;
    const { resolve, reject } = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) reject(new Error(m.error));
    else resolve(new Uint8Array(m.bytes));
  };
  const prefix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  reader = (at, length) =>
    new Promise((resolve, reject) => {
      const id = `${prefix}-${++seq}`;
      waiting.set(id, { resolve, reject });
      channel.postMessage({ type: "read", id, at, length });
    });
  readers.set(nonce, reader);
  return reader;
}

// The disc as an asynchronous Blob-like (what fileReader and readDiscKeyFromFile use): slice() gives an
// object whose arrayBuffer() resolves with the bytes, from the head or from the disc-read worker.
export function paStreamBlob(desc) {
  const size = Number(desc.paStream.size);
  const head = headOf(desc);
  const clamp = clamper(size);
  const read = (start, end) => {
    if (end <= start) return Promise.resolve(new Uint8Array(0));
    if (end <= head.length) return Promise.resolve(head.slice(start, end));
    return rangeReader(desc.nonce)(start, end - start);
  };
  const buffer = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
  return {
    name: String(desc.name ?? desc.paStream.name ?? "disc.iso"),
    size,
    type: "",
    lastModified: 0,
    slice(a, b) {
      const start = clamp(a, 0);
      const end = clamp(b, size);
      return { size: Math.max(0, end - start), type: "", arrayBuffer: async () => buffer(await read(start, end)) };
    },
    arrayBuffer: async () => buffer(await read(0, size)),
  };
}

// The WORKERFS node's data: its size, and the head for any read that comes this way (a real Blob, as
// FileReaderSync needs). Past the head a read fails: Dolphin's reads go through the channel.
export function paStreamFsBlob(desc) {
  const size = Number(desc.paStream.size);
  const head = headOf(desc);
  const clamp = clamper(size);
  return {
    name: String(desc.name ?? desc.paStream.name ?? "disc.iso"),
    size,
    type: "",
    lastModified: 0,
    slice(a, b) {
      const start = clamp(a, 0);
      const end = clamp(b, size);
      if (end <= head.length) return new Blob([head.subarray(start, Math.max(start, end))]);
      throw new Error(`pa-stream: a read through the file system at ${start}-${end} (Dolphin reads the disc through its channel)`);
    },
  };
}

// The disc-read worker of the disc mounted now (one at a time).
let current = null;

export async function startPaDiscWorker(desc, module, { createWorker = null } = {}) {
  stopPaDiscWorker();
  const channel = typeof module?._pa_disc_stream_channel === "function" ? module._pa_disc_stream_channel() >>> 0 : 0;
  if (!channel) throw new Error("This core cannot read a disc while it downloads (no pa_disc_stream_channel)");
  const worker = createWorker
    ? createWorker()
    : new Worker(new URL("./pa-disc-stream-worker.js", import.meta.url), { name: PA_DISC_WORKER_NAME });
  current = worker;
  await new Promise((resolve, reject) => {
    worker.onmessage = (event) => {
      const m = event.data || {};
      if (m.type === "ready") resolve();
      else if (m.type === "failed") reject(new Error(m.message || "the disc-read worker failed"));
    };
    worker.onerror = (event) => reject(new Error(event?.message || "the disc-read worker failed to load"));
    worker.postMessage({ type: "open", stream: desc.paStream, nonce: desc.nonce, buffer: module.HEAPU8.buffer, channel });
  });
  return worker;
}

// The disc goes (another disc): the worker writes its marks and lets go of the store, then ends. Resolves
// once it has (2 s at most), so the next disc's worker can open the same store.
export function stopPaDiscWorker() {
  const worker = current;
  current = null;
  if (!worker) return Promise.resolve();
  return new Promise((resolve) => {
    const end = () => {
      clearTimeout(timer);
      try {
        worker.terminate();
      } catch {}
      resolve();
    };
    const timer = setTimeout(end, 2000);
    worker.onmessage = (event) => {
      if (event.data?.type === "closed") end();
    };
    try {
      worker.postMessage({ type: "close" });
    } catch {
      end();
    }
  });
}
