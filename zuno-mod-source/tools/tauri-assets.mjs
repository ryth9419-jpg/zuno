// Read / replace brotli-compressed assets embedded in a Tauri v2 release binary.
// Usage:
//   node tauri-assets.mjs list    <binary>
//   node tauri-assets.mjs extract <binary> <outdir>
//   node tauri-assets.mjs patch   <binary> <srcdir> <outbinary> [donor-asset ...]
//     srcdir holds replacement files at their asset paths (e.g. srcdir/assets/main-x.js).
//     Data that no longer fits in place is moved into the space of the donor assets
//     (which are emptied), so pick donors the app never needs.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const [, , cmd, binPath, arg2, arg3, ...rest] = process.argv;
const buf = fs.readFileSync(binPath);

// --- ELF64 parsing -------------------------------------------------------
const u64 = (o) => Number(buf.readBigUInt64LE(o));
const shoff = u64(0x28), shentsize = buf.readUInt16LE(0x3a), shnum = buf.readUInt16LE(0x3c);
const shstrndx = buf.readUInt16LE(0x3e);
const phoff = u64(0x20), phentsize = buf.readUInt16LE(0x36), phnum = buf.readUInt16LE(0x38);
const sections = [];
for (let i = 0; i < shnum; i++) {
  const o = shoff + i * shentsize;
  sections.push({ nameOff: buf.readUInt32LE(o), type: buf.readUInt32LE(o + 4), addr: u64(o + 16), off: u64(o + 24), size: u64(o + 32), entsize: u64(o + 56) });
}
const strtab = sections[shstrndx];
for (const s of sections) {
  let e = strtab.off + s.nameOff; while (buf[e]) e++;
  s.name = buf.toString("latin1", strtab.off + s.nameOff, e);
}
const loads = [];
for (let i = 0; i < phnum; i++) {
  const o = phoff + i * phentsize;
  if (buf.readUInt32LE(o) === 1) loads.push({ off: u64(o + 8), vaddr: u64(o + 16), filesz: u64(o + 32) });
}
const v2o = (v) => { for (const l of loads) if (v >= l.vaddr && v < l.vaddr + l.filesz) return v - l.vaddr + l.off; return -1; };
const o2v = (f) => { for (const l of loads) if (f >= l.off && f < l.off + l.filesz) return f - l.off + l.vaddr; return -1; };

// RELATIVE relocations: slot vaddr -> { addend, entry file offset }
const rela = sections.find((s) => s.name === ".rela.dyn");
const relocBySlot = new Map();
for (let o = rela.off; o < rela.off + rela.size; o += 24) {
  const type = Number(buf.readBigUInt64LE(o + 8) & 0xffffffffn);
  if (type !== 8) continue;
  relocBySlot.set(u64(o), { addend: u64(o + 16), entryOff: o });
}
const addendToSlots = new Map();
for (const [slot, r] of relocBySlot) {
  if (!addendToSlots.has(r.addend)) addendToSlots.set(r.addend, []);
  addendToSlots.get(r.addend).push(slot);
}

// --- Find asset table entries -------------------------------------------
// Each entry is (&str key, &[u8] value): [keyPtr, keyLen, dataPtr, dataLen].
function findAssets() {
  const assets = [];
  for (const [slot, r] of relocBySlot) {
    const keyLenOff = v2o(slot + 8);
    if (keyLenOff < 0) continue;
    const keyLen = u64(keyLenOff);
    if (keyLen < 2 || keyLen > 200) continue;
    const ko = v2o(r.addend);
    if (ko < 0 || buf[ko] !== 0x2f) continue; // starts with "/"
    const key = buf.toString("latin1", ko, ko + keyLen);
    if (!/^\/[A-Za-z0-9_.\-\/]+$/.test(key)) continue;
    const dataReloc = relocBySlot.get(slot + 16);
    if (!dataReloc) continue;
    const dataLenOff = v2o(slot + 24);
    const dataLen = u64(dataLenOff);
    const dataOff = v2o(dataReloc.addend);
    if (dataOff < 0 || dataLen <= 0 || dataLen > 50e6) continue;
    let content;
    try { content = zlib.brotliDecompressSync(buf.subarray(dataOff, dataOff + dataLen)); } catch { continue; }
    assets.push({ key, slot, dataRelocEntry: dataReloc.entryOff, dataLenOff, dataOff, dataLen, content });
  }
  // de-dup on key+slot
  return assets.sort((a, b) => a.key.localeCompare(b.key));
}

const assets = findAssets();
if (cmd === "list") {
  for (const a of assets) console.log(a.key, a.dataLen, a.content.length);
  console.log(`${assets.length} assets`);
} else if (cmd === "extract") {
  for (const a of assets) {
    const p = path.join(arg2, a.key);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, a.content);
  }
  console.log(`extracted ${assets.length} assets`);
} else if (cmd === "patch") {
  const srcDir = arg2, outPath = arg3, donors = rest;
  const out = Buffer.from(buf);
  const free = []; // [off, len]
  for (const d of donors) {
    const a = assets.find((x) => x.key === d);
    if (!a) throw new Error(`donor not found: ${d}`);
    free.push({ off: a.dataOff, len: a.dataLen, key: d });
  }
  const changed = [];
  for (const a of assets) {
    const p = path.join(srcDir, a.key);
    if (!fs.existsSync(p)) continue;
    const content = fs.readFileSync(p);
    if (content.equals(a.content)) continue;
    const comp = zlib.brotliCompressSync(content, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: content.length } });
    changed.push({ a, comp });
  }
  // Donor assets become a valid empty brotli stream (1 byte) at their original spot.
  const empty = zlib.brotliCompressSync(Buffer.alloc(0));
  for (const f of free) {
    const a = assets.find((x) => x.key === f.key);
    empty.copy(out, a.dataOff);
    out.writeBigUInt64LE(BigInt(empty.length), a.dataLenOff);
    f.off += 16; f.len -= 16; // keep the empty stream intact
  }
  // In-place first; their leftover tails become free space for the ones that grew.
  changed.sort((x, y) => (x.comp.length <= x.a.dataLen ? 0 : 1) - (y.comp.length <= y.a.dataLen ? 0 : 1));
  for (const { a, comp } of changed) {
    let off;
    if (comp.length <= a.dataLen) {
      off = a.dataOff;
      if (a.dataLen - comp.length > 64) free.push({ off: a.dataOff + comp.length + 8, len: a.dataLen - comp.length - 8 });
    } else {
      free.sort((x, y) => x.len - y.len);
      const f = free.find((x) => x.len >= comp.length);
      if (!f) throw new Error(`no room for ${a.key}: needs ${comp.length}, had ${a.dataLen}`);
      off = f.off; f.off += comp.length; f.len -= comp.length;
      const newV = o2v(off);
      out.writeBigUInt64LE(BigInt(newV), a.dataRelocEntry + 16);
      out.writeBigUInt64LE(BigInt(newV), v2o(a.slot + 16));
    }
    comp.copy(out, off);
    out.writeBigUInt64LE(BigInt(comp.length), a.dataLenOff);
    console.log(`patched ${a.key}: ${a.dataLen} -> ${comp.length}${off === a.dataOff ? " (in place)" : " (moved)"}`);
  }
  fs.writeFileSync(outPath, out, { mode: 0o755 });
} else {
  console.error("usage: list|extract|patch");
  process.exit(1);
}
