/* Images (PNG / JPG) -> CMYK TIFF or CMYK JPG.
 * Browser: decoded with createImageBitmap + OffscreenCanvas, which also applies any embedded colour profile
 * (e.g. Display P3 phone photos) into sRGB. Node tests: JPEG via CMYK.jpeg.decode.
 */
var CMYK = globalThis.CMYK || (globalThis.CMYK = {});
(function (C) {
  'use strict';

  function isJpeg(b) { return b[0] === 0xFF && b[1] === 0xD8; }
  function isPng(b) { return b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47; }

  // Some cameras store physical resolution only in the first EXIF directory.
  function exifDpi(b,start,len) {
    try {
      const v=new DataView(b.buffer,b.byteOffset+start,len);
      const le=v.getUint16(0)===0x4949;
      const u16=i=>v.getUint16(i,le), u32=i=>v.getUint32(i,le);
      if (u16(2)!==42) return;
      const base=u32(4), count=u16(base);
      let x,unit=2;
      for (let i=0;i<count;i++) {
        const at=base+2+i*12;
        if (u16(at)===296) unit=u16(at+8);
        if (u16(at)===282 && u16(at+2)===5) {
          const ptr=u32(at+8);
          x=u32(ptr)/u32(ptr+4);
        }
      }
      const dpi=Math.round(x*(unit===3 ? 2.54 : unit===2 ? 1 : 0));
      if (dpi>=1 && dpi<=9600) return dpi;
    } catch { /* Ignore malformed optional metadata. */ }
  }

  function readDpi(b, fallback = 300) {
    if (isJpeg(b)) {
      for (var i = 2; i < Math.min(b.length, 65536) - 16;) {
        if (b[i] !== 0xFF) break;
        var m = b[i + 1], len = (b[i + 2] << 8) | b[i + 3];
        if (m===0xE1 && String.fromCharCode(...b.subarray(i+4,i+8))==='Exif') {
          const dpi=exifDpi(b,i+10,len-8);
          if (dpi) return dpi;
        }
        if (m === 0xE0 && b[i + 4] === 0x4A && b[i + 5] === 0x46 && b[i + 6] === 0x49 && b[i + 7] === 0x46) {
          var unit = b[i + 11], x = (b[i + 12] << 8) | b[i + 13];
          if (unit === 1 && x > 1) return x; if (unit === 2 && x > 1) return Math.round(x * 2.54);
        }
        if (m === 0xDA) break; i += 2 + len;
      }
    } else if (isPng(b)) {
      for (var p = 8; p < b.length - 12;) {
        var l = ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0, t = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
        if (t === 'pHYs') { var ppx = ((b[p + 8] << 24) | (b[p + 9] << 16) | (b[p + 10] << 8) | b[p + 11]) >>> 0; if (b[p + 16] === 1 && ppx > 1) return Math.round(ppx * 0.0254); }
        if (t === 'IDAT' || t === 'IEND') break; p += 12 + l;
      }
    }
    return fallback;
  }

  /* decode to RGB (3 channels); transparent areas are flattened onto white paper */
  function jpegComponents(b) {          // number of colour components in a JPEG's frame header, or 0
    for (var i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xFF) { i++; continue; }
      var m = b[i + 1]; if (m === 0xFF) { i++; continue; }
      if (m === 0xD8 || (m >= 0xD0 && m <= 0xD7) || m === 0x01) { i += 2; continue; }
      if ((m >= 0xC0 && m <= 0xCF) && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) return b[i + 9];
      i += 2 + ((b[i + 2] << 8) | b[i + 3]);
    }
    return 0;
  }
  async function decodeToRgb(bytes, mime) {
    if (isJpeg(bytes) && jpegComponents(bytes) === 4) throw new Error('This JPG is already CMYK.');
    if (typeof createImageBitmap === 'function' && typeof OffscreenCanvas === 'function') {
      var bmp = await createImageBitmap(new Blob([bytes], { type: mime || '' }), { colorSpaceConversion: 'default', premultiplyAlpha: 'none' });
      var cv = new OffscreenCanvas(bmp.width, bmp.height), ctx = cv.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      var id = ctx.getImageData(0, 0, bmp.width, bmp.height), d = id.data, n = bmp.width * bmp.height, rgb = new Uint8Array(n * 3), alpha = false;
      for (var i = 0, j = 0; i < n; i++, j += 4) {
        var a = d[j + 3];
        if (a === 255) { rgb[i * 3] = d[j]; rgb[i * 3 + 1] = d[j + 1]; rgb[i * 3 + 2] = d[j + 2]; }
        else { alpha = true; var t = a / 255; rgb[i * 3] = d[j] * t + 255 * (1 - t) + .5; rgb[i * 3 + 1] = d[j + 1] * t + 255 * (1 - t) + .5; rgb[i * 3 + 2] = d[j + 2] * t + 255 * (1 - t) + .5; }
      }
      bmp.close && bmp.close();
      return { w: id.width, h: id.height, rgb: rgb, alpha: alpha };
    }
    if (isJpeg(bytes)) {
      var J = new globalThis.PdfjsJpegImage(); J.parse(bytes);
      if (J.numComponents === 4) throw new Error('This JPG is already CMYK.');
      return { w: J.width, h: J.height, rgb: C.jpeg.decode(bytes), alpha: false };
    }
    throw new Error('No image decoder available here.');
  }

  /* ---------- TIFF writer: 8-bit CMYK, Deflate + horizontal predictor, strips of 32 rows ---------- */
  async function deflate(u8) {
    if (typeof CompressionStream === 'function') {
      var cs = new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate'));
      return new Uint8Array(await new Response(cs).arrayBuffer());
    }
    return globalThis.pako.deflate(u8);
  }
  async function writeTiff(cmyk, w, h, dpi, icc) {
    var RPS = 32, nStrips = Math.ceil(h / RPS), strips = [], row = w * 4;
    for (var s = 0; s < nStrips; s++) {
      var y0 = s * RPS, rows = Math.min(RPS, h - y0), buf = cmyk.slice(y0 * row, (y0 + rows) * row);
      for (var y = 0; y < rows; y++) for (var x = row - 1; x >= 4; x--) buf[y * row + x] = (buf[y * row + x] - buf[y * row + x - 4]) & 255;  // predictor 2
      strips.push(await deflate(buf));
    }
    var tags = [], extra = [], NT = icc ? 18 : 17;
    var ifdSize = 2 + NT * 12 + 4, base = 8 + ifdSize, off = base;
    function alloc(bytes) { var at = off; extra.push({ at: at, bytes: bytes }); off += bytes.length + (bytes.length & 1); return at; }
    var u16 = function (a) { var b = new Uint8Array(a.length * 2); a.forEach(function (v, i) { b[2 * i] = v & 255; b[2 * i + 1] = v >> 8; }); return b; };
    var u32 = function (a) { var b = new Uint8Array(a.length * 4); a.forEach(function (v, i) { b[4 * i] = v & 255; b[4 * i + 1] = (v >> 8) & 255; b[4 * i + 2] = (v >> 16) & 255; b[4 * i + 3] = (v >>> 24) & 255; }); return b; };
    var bpsAt = alloc(u16([8, 8, 8, 8])), xresAt = alloc(u32([dpi, 1])), yresAt = alloc(u32([dpi, 1]));
    var sw = new TextEncoder().encode('Presstint\0'), swAt = alloc(sw);
    var countsAt = nStrips > 1 ? alloc(u32(strips.map(function (s) { return s.length; }))) : 0;
    var offsAt = nStrips > 1 ? alloc(new Uint8Array(nStrips * 4)) : 0;
    var profileAt = icc && alloc(icc), stripOffs = [];
    strips.forEach(function (s) { stripOffs.push(off); off += s.length; });
    var T = function (tag, type, count, value) { tags.push([tag, type, count, value]); };
    T(254, 4, 1, 0); T(256, 4, 1, w); T(257, 4, 1, h); T(258, 3, 4, bpsAt); T(259, 3, 1, 8); T(262, 3, 1, 5);
    T(273, 4, nStrips, nStrips > 1 ? offsAt : stripOffs[0]); T(277, 3, 1, 4); T(278, 4, 1, RPS);
    T(279, 4, nStrips, nStrips > 1 ? countsAt : strips[0].length); T(282, 5, 1, xresAt); T(283, 5, 1, yresAt);
    T(284, 3, 1, 1); T(296, 3, 1, 2); T(305, 2, sw.length, swAt); T(317, 3, 1, 2); T(332, 3, 1, 1);
    if (icc) T(34675, 7, icc.length, profileAt);
    var out = new Uint8Array(off), dv = new DataView(out.buffer);
    out.set([0x49, 0x49, 42, 0]); dv.setUint32(4, 8, true); dv.setUint16(8, NT, true);
    tags.forEach(function (t, i) {
      var p = 10 + i * 12; dv.setUint16(p, t[0], true); dv.setUint16(p + 2, t[1], true); dv.setUint32(p + 4, t[2], true);
      if (t[1] === 3 && t[2] === 1) dv.setUint16(p + 8, t[3], true); else dv.setUint32(p + 8, t[3], true);
    });
    dv.setUint32(10 + NT * 12, 0, true);
    extra.forEach(function (e) { out.set(e.bytes, e.at); });
    if (nStrips > 1) out.set(u32(stripOffs), offsAt);
    strips.forEach(function (s, i) { out.set(s, stripOffs[i]); });
    return out;
  }

  /* share of the image that cannot print as on screen (sampled; deltaE2000 > 5 after conversion) */
  function outOfRange(p, rgb, n) {
    var step = Math.max(1, Math.floor(n / 40000)), bad = 0, tot = 0, cm = [0, 0, 0, 0], lab = [0, 0, 0];
    for (var i = 0; i < n; i += step) {
      var r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
      C.rgbToCmyk(p, r, g, b, cm); C.cmykToLab(p, cm[0], cm[1], cm[2], cm[3], lab);
      if (C.deltaE(C.bpcTarget(p, C.srgbToLab(r, g, b)), lab) > 5) bad++;
      tot++;
    }
    return tot ? bad / tot : 0;
  }

  // Adobe CMYK JPEG uses APP1 EXIF for resolution and numbered APP2 ICC chunks.
  function tagJpeg(jpg, dpi, icc) {
    const exif = new Uint8Array(76), view = new DataView(exif.buffer);
    exif.set([255,225,0,74,69,120,105,102,0,0,77,77,0,42,0,0,0,8,0,3]);
    for (const [i, tag] of [282,283,296].entries()) {
      const at = 20 + i * 12;
      view.setUint16(at, tag); view.setUint16(at+2, i === 2 ? 3 : 5);
      view.setUint32(at+4, 1); view.setUint32(at+8, i === 2 ? 2 << 16 : 50 + i*8);
    }
    for (const at of [60,68]) { view.setUint32(at,dpi); view.setUint32(at+4,1); }
    const chunk = 65519, count = icc ? Math.ceil(icc.length / chunk) : 0;
    if (count > 255) throw Error('Profile too large for JPG. Choose TIFF.');
    const out = new Uint8Array(jpg.length + exif.length + count*18 + (icc?.length || 0));
    out.set(jpg.subarray(0,2)); out.set(exif,2);
    let pos = 2 + exif.length;
    for (let i = 0; i < count; i++) {
      const part = icc.subarray(i*chunk,(i+1)*chunk), len = part.length+16;
      out.set([255,226,len >> 8,len & 255,73,67,67,95,80,82,79,70,73,76,69,0,i+1,count],pos);
      out.set(part,pos+18); pos += 18+part.length;
    }
    out.set(jpg.subarray(2),pos);
    return out;
  }

  C.convertImage = async function (bytes, profileId, opts) {
    opts = opts || {};
    var p = C.profile(profileId), sourceDpi = readDpi(bytes, null), dpi = opts.dpi || sourceDpi || 300;
    var img = await decodeToRgb(bytes, opts.mime);
    var n = img.w * img.h, res = C.convertPixels(p, img.rgb, 3);
    var fmt = opts.format === 'jpg' ? 'jpg' : 'tif', out;
    if (fmt === 'jpg') out = tagJpeg(C.jpeg.encodeCmyk(res.data, img.w, img.h, 95, { invert: true }), dpi, p.icc);
    else out = await writeTiff(res.data, img.w, img.h, dpi, p.icc);
    return { bytes: out, ext: fmt, report: { sourceDpi, assumed: !opts.dpi && !sourceDpi, embedded: !!p.icc, ink: C.peakInk(res.data), width: img.w, height: img.h, dpi: dpi, grey: res.grey, alpha: img.alpha,
      outOfRange: outOfRange(p, img.rgb, n), mmW: img.w / dpi * 25.4, mmH: img.h / dpi * 25.4 } };
  };
  C.image = { readDpi: readDpi, writeTiff: writeTiff, decodeToRgb: decodeToRgb, isJpeg: isJpeg, isPng: isPng };
})(CMYK);
