// SPDX-License-Identifier: GPL-2.0-or-later
// PlayAgain 0112: Dolphin's own GameCube fonts, for every GameCube and Wii game.
//
// A game that draws text with the console's font (the memory card screens,
// system messages) reads it from the IPL ROM. With no ROM dump, Dolphin fills
// the ROM's two font windows from Sys/GC/font_japanese.bin and
// Sys/GC/font_western.bin (EXI_DeviceIPL.cpp, LoadFontFile); with neither, it
// leaves them zero and the text is blank. These two files are Dolphin's free
// replacements, made from Droid Sans (Apache-2.0, sys/GC/font-licenses.txt),
// served unchanged beside these scripts. The worker writes them into the
// core's system folder (File::GetSysDirectory() is "/dolphin-sys/" under
// Emscripten) before any game boots, on every session.
//
// The wasm is unchanged. A save state holds no ROM bytes (CEXIIPL::DoState),
// so a state made with the fonts loads without them and the other way round.
// The memory card is untouched: the system folder is never copied to OPFS.
//
// Never in the way of a boot: a font that cannot be fetched, or whose bytes
// are not the pinned ones, is left out and the game boots as it did before.

/** Where Dolphin looks for them: File::GetSysDirectory() + GC_SYS_DIR. */
export const SYSTEM_FONT_DIR = "/dolphin-sys/GC";

/** The served files, as Dolphin's tree has them (vendor/dolphin/Data/Sys/GC). */
export const SYSTEM_FONTS = Object.freeze([
  Object.freeze({
    name: "font_western.bin",
    size: 6478,
    sha256: "4ad991be2b0aa305f09b90a79fc50f57833b30b008890b5ef1336cc3d9d0bae0"
  }),
  Object.freeze({
    name: "font_japanese.bin",
    size: 259626,
    sha256: "38f9f59d505bc4e2d86b0196706195f33ad72b7fe9d029cf263072cde19d044f"
  })
]);

/** Same origin, beside the scripts: /cores/dolphin/sys/GC/. */
export const SYSTEM_FONT_BASE_URL = new URL("../sys/GC/", import.meta.url).href;

/** A fetch that has not answered by then is given up: the game boots without the fonts. */
export const SYSTEM_FONT_FETCH_TIMEOUT_MS = 15000;

async function sha256Hex(bytes) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

async function fetchOne(font, { fetchImpl, baseUrl, timeoutMs }) {
  const url = new URL(font.name, baseUrl).href;
  const signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;
  const response = await fetchImpl(url, signal ? { signal } : undefined);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const hash = await sha256Hex(bytes);
  if (bytes.byteLength !== font.size || hash !== font.sha256) {
    throw new Error(`${url}: ${bytes.byteLength} B, SHA-256 ${hash}, not the pinned font`);
  }
  return { name: font.name, bytes };
}

/**
 * Fetches both fonts and checks them against their pinned SHA-256. Never
 * rejects: a font that fails is left out of the answer and logged.
 * @returns {Promise<{ fonts: { name: string, bytes: Uint8Array }[], failed: string[] }>}
 */
export async function fetchSystemFonts({
  fetchImpl = globalThis.fetch,
  baseUrl = SYSTEM_FONT_BASE_URL,
  timeoutMs = SYSTEM_FONT_FETCH_TIMEOUT_MS,
  log = (message) => console.warn(message)
} = {}) {
  const settled = await Promise.allSettled(SYSTEM_FONTS.map((font) => fetchOne(font, { fetchImpl, baseUrl, timeoutMs })));
  const fonts = [];
  const failed = [];
  settled.forEach((result, index) => {
    if (result.status === "fulfilled") fonts.push(result.value);
    else {
      failed.push(SYSTEM_FONTS[index].name);
      log(`[system-fonts] ${SYSTEM_FONTS[index].name} left out, the game's system text may be blank: ${result.reason?.message || result.reason}`);
    }
  });
  return { fonts, failed };
}

/**
 * Writes the fetched fonts into the core's MEMFS at SYSTEM_FONT_DIR. Never
 * throws; returns the names written.
 * @param {{ mkdir(path: string): void, writeFile(path: string, data: Uint8Array): void }} fs
 */
export function writeSystemFonts(fs, fetched, log = (message) => console.warn(message)) {
  const written = [];
  if (!fs || !fetched?.fonts?.length) return written;
  let dir = "";
  for (const part of SYSTEM_FONT_DIR.split("/").filter(Boolean)) {
    dir += `/${part}`;
    try {
      fs.mkdir(dir);
    } catch {
      // Already there.
    }
  }
  for (const { name, bytes } of fetched.fonts) {
    try {
      fs.writeFile(`${SYSTEM_FONT_DIR}/${name}`, bytes);
      written.push(name);
    } catch (error) {
      log(`[system-fonts] ${name} could not be written: ${error?.message || error}`);
    }
  }
  return written;
}
