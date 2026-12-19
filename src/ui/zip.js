// One ZIP for several converted files, built here with no library. Shared by the web app and the Figma plugin; runs
// in the same inline module (see build/build.mjs). Entries are stored, not compressed: PDFs, TIFFs and JPGs already are.
const ZIP_CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function zipCrc(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = ZIP_CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
// entries: [{ name, bytes }] -> Blob. Throws when the result would not fit a standard ZIP (4 GB, 65,535 files).
async function makeZip(entries) {
  if (entries.length > 65535) throw Error('too many files for a zip');
  const enc = new TextEncoder(), d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const parts = [], central = []; let offset = 0, dir = 0;
  for (const e of entries) {
    const bytes = e.bytes instanceof Uint8Array ? e.bytes : new Uint8Array(e.bytes);
    const n = enc.encode(e.name), size = bytes.length;
    if (offset + 30 + n.length + size + dir + 46 + n.length + 22 >= 0xFFFFFFFF) throw Error('too large for a zip');
    const crc = zipCrc(bytes);
    const head = (sig, len) => { const h = new DataView(new ArrayBuffer(len)); h.setUint32(0, sig, true); return h; };
    const lh = head(0x04034b50, 30);
    lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(10, time, true); lh.setUint16(12, date, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, size, true); lh.setUint32(22, size, true); lh.setUint16(26, n.length, true);
    const ch = head(0x02014b50, 46);
    ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(12, time, true); ch.setUint16(14, date, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, size, true); ch.setUint32(24, size, true); ch.setUint16(28, n.length, true); ch.setUint32(42, offset, true);
    parts.push(lh, n, bytes); central.push(ch, n);
    offset += 30 + n.length + size; dir += 46 + n.length;
    await new Promise((r) => setTimeout(r));   // let the page breathe between large files
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, dir, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}
