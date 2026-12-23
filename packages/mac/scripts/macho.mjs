// Reads just enough of a Mach-O program to know its architecture and check its signature without a Mac.
import { createHash } from "node:crypto";
import { closeSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import path from "node:path";

const MAGIC_64 = 0xfeedfacf;
const FAT = 0xcafebabe;
const CPU = { 0x0100000c: "arm64", 0x01000007: "x64" };

export function isMachO(file) {
  const head = Buffer.alloc(4);
  const handle = openSync(file, "r");
  const read = readSync(handle, head, 0, 4, 0);
  closeSync(handle);
  return read === 4 && (head.readUInt32LE(0) === MAGIC_64 || head.readUInt32BE(0) === FAT);
}

/** Every file, folder and link under `root`, links not followed. */
export function walk(root) {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const at = path.join(root, entry.name);
    return entry.isDirectory() ? [{ at, entry }, ...walk(at)] : [{ at, entry }];
  });
}

export const machOFiles = (root) => walk(root).filter(({ at, entry }) => entry.isFile() && isMachO(at)).map(({ at }) => at);

/** `{ arch, minimum, signature }` of a program built for one architecture. */
export function readMachO(file) {
  const data = readFileSync(file);
  if (data.readUInt32LE(0) !== MAGIC_64) throw new Error("is not a program for a single 64-bit architecture");
  const program = { data, arch: CPU[data.readUInt32LE(4)] ?? "unknown", minimum: null, signature: null };
  for (let index = 0, at = 32; index < data.readUInt32LE(16); index += 1, at += data.readUInt32LE(at + 4)) {
    const command = data.readUInt32LE(at);
    const version = (value) => `${value >>> 16}.${(value >>> 8) & 255}`;
    if (command === 0x32) program.minimum = version(data.readUInt32LE(at + 12));
    if (command === 0x24) program.minimum = version(data.readUInt32LE(at + 8));
    if (command === 0x1d) program.signature = data.subarray(data.readUInt32LE(at + 8), data.readUInt32LE(at + 8) + data.readUInt32LE(at + 12));
  }
  return program;
}

const HASHES = { 1: "sha1", 2: "sha256", 3: "sha256" };

function blobs(signature) {
  if (signature.readUInt32BE(0) !== 0xfade0cc0) throw new Error("has a damaged signature");
  return Array.from({ length: signature.readUInt32BE(8) }, (_, index) => {
    const at = signature.readUInt32BE(16 + index * 8);
    return { slot: signature.readUInt32BE(12 + index * 8), data: signature.subarray(at, at + signature.readUInt32BE(at + 4)) };
  });
}

/**
 * Says what is wrong with the ad-hoc signature, if anything, and the hashes a bundle holding the program records for it.
 * `sealed` is the Info.plist and CodeResources of the bundle this program is the main one of.
 */
export function checkSignature({ data, signature }, sealed = {}) {
  if (!signature) return { wrong: ["is not signed"], cdhashes: [] };
  const all = blobs(signature);
  const directories = all.filter(({ slot }) => slot === 0 || (slot >= 0x1000 && slot < 0x1005));
  const wrong = [];
  if (all.some(({ slot, data: blob }) => slot === 0x10000 && blob.length > 8)) wrong.push("is signed with a certificate, not ad-hoc");
  if (!directories.length) wrong.push("has no code directory");
  const cdhashes = directories.map(({ data: directory }) => {
    const hash = HASHES[directory.readUInt8(37)];
    const size = directory.readUInt8(36);
    const digest = (bytes) => createHash(hash).update(bytes).digest().subarray(0, size);
    const slots = directory.readUInt32BE(16);
    const special = directory.readUInt32BE(24);
    const pages = directory.readUInt32BE(28);
    const limit = directory.readUInt32BE(32);
    const page = 2 ** directory.readUInt8(39);
    const recorded = (slot) => directory.subarray(slots + slot * size, slots + (slot + 1) * size);
    if (!(directory.readUInt32BE(12) & 0x2)) wrong.push("is not marked ad-hoc");
    if (pages !== Math.ceil(limit / page)) wrong.push("does not cover the whole program");
    for (let index = 0; index < pages; index += 1) {
      if (digest(data.subarray(index * page, Math.min((index + 1) * page, limit))).equals(recorded(index))) continue;
      wrong.push("was changed after it was signed");
      break;
    }
    const expected = { 1: sealed.info, 2: all.find(({ slot }) => slot === 2)?.data, 3: sealed.resources };
    for (const [slot, bytes] of Object.entries(expected)) {
      const held = Number(slot) <= special && recorded(-Number(slot)).some((byte) => byte !== 0);
      if (bytes ? !held || !digest(bytes).equals(recorded(-Number(slot))) : held) wrong.push(`does not match ${{ 1: "its Info.plist", 2: "its requirements", 3: "its resources" }[slot]}`);
    }
    return createHash(hash).update(directory).digest().subarray(0, 20).toString("base64");
  });
  return { wrong: [...new Set(wrong)], cdhashes };
}
