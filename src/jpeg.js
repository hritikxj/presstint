/* JPEG: decode via pdf.js's JpegImage (globalThis.PdfjsJpegImage), and a baseline encoder for CMYK
 * (4 components, no subsampling, Adobe APP14 marker). Browsers cannot write CMYK JPEG natively.
 * Polarity: inside PDFs, renderers (Acrobat, Ghostscript, macOS) do NOT invert Adobe CMYK JPEGs (PDF signals
 * inversion with /Decode), so PDF images are stored plain. Standalone .jpg files follow Photoshop's convention
 * (inverted values with the Adobe marker): pass {invert:true}.
 */
var CMYK = globalThis.CMYK || (globalThis.CMYK = {});
(function (C) {
  'use strict';
  /* Decode an RGB/YCbCr JPEG to RGB bytes the way libjpeg does (what Acrobat, Preview and Ghostscript show):
   * pdf.js parses the file, but its chroma upsampling is nearest-neighbour; we read the component planes and
   * apply libjpeg-style "fancy" (triangle-filter) upsampling and its YCbCr->RGB maths instead. */
  function decode(bytes, w, h) {
    var J = globalThis.PdfjsJpegImage;
    if (!J) throw new Error('JPEG decoder not loaded');
    var j = new J(); j.parse(bytes);
    if (j.numComponents !== 3) return null;
    var W = j.width, H = j.height;
    if ((w && w !== W) || (h && h !== H)) return j.getData({ width: w, height: h, forceRGB: true, isSourcePDF: true });
    var planes = j.components.map(function (c) { return plane(c, W, H); });
    var needYcc = j.adobe ? !!j.adobe.transformCode : true;
    var out = new Uint8Array(W * H * 3);
    for (var i = 0, o = 0; i < W * H; i++, o += 3) {
      var Y = planes[0][i], Cb = planes[1][i] - 128, Cr = planes[2][i] - 128;
      if (needYcc) {
        out[o] = clamp(Y + 1.402 * Cr); out[o + 1] = clamp(Y - 0.344136286 * Cb - 0.714136286 * Cr); out[o + 2] = clamp(Y + 1.772 * Cb);
      } else { out[o] = planes[0][i]; out[o + 1] = planes[1][i]; out[o + 2] = planes[2][i]; }
    }
    return out;
  }
  function clamp(v) { v = Math.round(v); return v < 0 ? 0 : v > 255 ? 255 : v; }
  // one component at full image resolution (float), with triangle-filter upsampling for 2x factors
  function plane(c, W, H) {
    var out = c.output, bps = (c.blocksPerLine + 1) << 3;
    var cw = Math.ceil(W * c.scaleX), ch = Math.ceil(H * c.scaleY);
    var at = function (x, y) {
      x = x < 0 ? 0 : x >= cw ? cw - 1 : x; y = y < 0 ? 0 : y >= ch ? ch - 1 : y;
      return out[bps * (y & ~7) + ((y & 7) << 3) + ((x & ~7) << 3) + (x & 7)];
    };
    var res = new Float32Array(W * H), fx = Math.round(1 / c.scaleX), fy = Math.round(1 / c.scaleY);
    var fancyX = fx === 2, fancyY = fy === 2;
    for (var y = 0; y < H; y++) {
      // vertical position in component space and the neighbouring row for the 3:1 filter
      var sy = fancyY ? (y >> 1) : Math.floor(y * c.scaleY), ny = fancyY ? (y & 1 ? sy + 1 : sy - 1) : sy;
      for (var x = 0; x < W; x++) {
        var sx = fancyX ? (x >> 1) : Math.floor(x * c.scaleX), nx = fancyX ? (x & 1 ? sx + 1 : sx - 1) : sx;
        var v;
        if (fancyX && fancyY) v = (9 * at(sx, sy) + 3 * at(nx, sy) + 3 * at(sx, ny) + at(nx, ny)) / 16;
        else if (fancyX) v = (3 * at(sx, sy) + at(nx, sy)) / 4;
        else if (fancyY) v = (3 * at(sx, sy) + at(sx, ny)) / 4;
        else v = at(sx, sy);
        res[y * W + x] = v;
      }
    }
    return res;
  }

  /* ---------- baseline JPEG encoder (4 channels, 4:4:4) ---------- */
  var ZZ = [0,1,8,16,9,2,3,10,17,24,32,25,18,11,4,5,12,19,26,33,40,48,41,34,27,20,13,6,7,14,21,28,35,42,49,56,57,50,43,36,29,22,15,23,30,37,44,51,58,59,52,45,38,31,39,46,53,60,61,54,47,55,62,63];
  var QL = [16,11,10,16,24,40,51,61,12,12,14,19,26,58,60,55,14,13,16,24,40,57,69,56,14,17,22,29,51,87,80,62,18,22,37,56,68,109,103,77,24,35,55,64,81,104,113,92,49,64,78,87,103,121,120,101,72,92,95,98,112,100,103,99];
  var DC_BITS = [0,1,5,1,1,1,1,1,1,0,0,0,0,0,0,0], DC_VALS = [0,1,2,3,4,5,6,7,8,9,10,11];
  var AC_BITS = [0,2,1,3,3,2,4,3,5,5,4,4,0,0,1,0x7d];
  var AC_VALS = [0x01,0x02,0x03,0x00,0x04,0x11,0x05,0x12,0x21,0x31,0x41,0x06,0x13,0x51,0x61,0x07,0x22,0x71,0x14,0x32,0x81,0x91,0xa1,0x08,0x23,0x42,0xb1,0xc1,0x15,0x52,0xd1,0xf0,0x24,0x33,0x62,0x72,0x82,0x09,0x0a,0x16,0x17,0x18,0x19,0x1a,0x25,0x26,0x27,0x28,0x29,0x2a,0x34,0x35,0x36,0x37,0x38,0x39,0x3a,0x43,0x44,0x45,0x46,0x47,0x48,0x49,0x4a,0x53,0x54,0x55,0x56,0x57,0x58,0x59,0x5a,0x63,0x64,0x65,0x66,0x67,0x68,0x69,0x6a,0x73,0x74,0x75,0x76,0x77,0x78,0x79,0x7a,0x83,0x84,0x85,0x86,0x87,0x88,0x89,0x8a,0x92,0x93,0x94,0x95,0x96,0x97,0x98,0x99,0x9a,0xa2,0xa3,0xa4,0xa5,0xa6,0xa7,0xa8,0xa9,0xaa,0xb2,0xb3,0xb4,0xb5,0xb6,0xb7,0xb8,0xb9,0xba,0xc2,0xc3,0xc4,0xc5,0xc6,0xc7,0xc8,0xc9,0xca,0xd2,0xd3,0xd4,0xd5,0xd6,0xd7,0xd8,0xd9,0xda,0xe1,0xe2,0xe3,0xe4,0xe5,0xe6,0xe7,0xe8,0xe9,0xea,0xf1,0xf2,0xf3,0xf4,0xf5,0xf6,0xf7,0xf8,0xf9,0xfa];
  function huff(bits, vals) {
    var code = 0, k = 0, t = {};
    for (var l = 1; l <= 16; l++) { for (var i = 0; i < bits[l - 1]; i++) t[vals[k++]] = [code++, l]; code <<= 1; }
    return t;
  }
  var DCT = huff(DC_BITS, DC_VALS), ACT = huff(AC_BITS, AC_VALS);
  var COS = (function () { var c = new Float64Array(64); for (var x = 0; x < 8; x++) for (var u = 0; u < 8; u++) c[x * 8 + u] = Math.cos((2 * x + 1) * u * Math.PI / 16) * (u ? 1 : Math.SQRT1_2) / 2; return c; })();

  function encodeCmyk(cmyk, w, h, quality, opts) {
    quality = quality || 95;
    var inv = opts && opts.invert ? 255 : 0, sgn = inv ? -1 : 1;
    var sc = quality < 50 ? 5000 / quality : 200 - 2 * quality, q = new Float64Array(64), qb = new Uint8Array(64);
    for (var i = 0; i < 64; i++) { var v = Math.min(255, Math.max(1, Math.floor((QL[i] * sc + 50) / 100))); qb[i] = v; }
    for (var z = 0; z < 64; z++) q[ZZ[z]] = qb[ZZ[z]];
    var out = new Uint8Array(Math.max(1 << 16, Math.ceil(w * h * 4 * 0.6))), pos = 0;
    function byte(b) { if (pos >= out.length) { var n = new Uint8Array(out.length * 2); n.set(out); out = n; } out[pos++] = b; }
    function word(v) { byte(v >> 8); byte(v & 255); }
    var bitBuf = 0, bitCnt = 0;
    function bits(code, len) { bitBuf = (bitBuf << len) | code; bitCnt += len; while (bitCnt >= 8) { var b = (bitBuf >> (bitCnt - 8)) & 255; byte(b); if (b === 255) byte(0); bitCnt -= 8; } bitBuf &= (1 << bitCnt) - 1; }
    // headers
    word(0xFFD8);
    word(0xFFEE); word(14); [65, 100, 111, 98, 101].forEach(byte); word(100); word(0); word(0); byte(0);   // Adobe APP14, transform 0
    word(0xFFDB); word(67); byte(0); for (var a = 0; a < 64; a++) byte(qb[ZZ[a]]);
    word(0xFFC0); word(8 + 3 * 4); byte(8); word(h); word(w); byte(4); for (var c = 1; c <= 4; c++) { byte(c); byte(0x11); byte(0); }
    function dht(cls, id, b, v) { word(0xFFC4); word(3 + 16 + v.length); byte((cls << 4) | id); b.forEach(byte); v.forEach(byte); }
    dht(0, 0, DC_BITS, DC_VALS); dht(1, 0, AC_BITS, AC_VALS);
    word(0xFFDA); word(6 + 2 * 4); byte(4); for (var c2 = 1; c2 <= 4; c2++) { byte(c2); byte(0); } byte(0); byte(63); byte(0);
    var pred = [0, 0, 0, 0], blk = new Float64Array(64), tmp = new Float64Array(64), coef = new Int32Array(64);
    function cat(v) { v = Math.abs(v); var n = 0; while (v) { n++; v >>= 1; } return n; }
    function valBits(v, n) { return v < 0 ? (v + (1 << n) - 1) : v; }
    for (var by = 0; by < h; by += 8) for (var bx = 0; bx < w; bx += 8) for (var ch = 0; ch < 4; ch++) {
      for (var y = 0; y < 8; y++) { var yy = Math.min(h - 1, by + y); for (var x = 0; x < 8; x++) { var xx = Math.min(w - 1, bx + x); blk[y * 8 + x] = (inv + sgn * cmyk[(yy * w + xx) * 4 + ch]) - 128; } }
      // separable DCT
      for (var r = 0; r < 8; r++) for (var u = 0; u < 8; u++) { var s = 0; for (var x2 = 0; x2 < 8; x2++) s += blk[r * 8 + x2] * COS[x2 * 8 + u]; tmp[r * 8 + u] = s; }
      for (var u2 = 0; u2 < 8; u2++) for (var v2 = 0; v2 < 8; v2++) { var s2 = 0; for (var y2 = 0; y2 < 8; y2++) s2 += tmp[y2 * 8 + u2] * COS[y2 * 8 + v2]; coef[v2 * 8 + u2] = Math.round(s2 / q[v2 * 8 + u2]); }
      var dc = coef[0] - pred[ch]; pred[ch] = coef[0];
      var n = cat(dc); bits(DCT[n][0], DCT[n][1]); if (n) bits(valBits(dc, n), n);
      var run = 0;
      for (var k2 = 1; k2 < 64; k2++) {
        var ac = coef[ZZ[k2]];
        if (!ac) { run++; continue; }
        while (run > 15) { bits(ACT[0xF0][0], ACT[0xF0][1]); run -= 16; }
        var m = cat(ac), sym = (run << 4) | m; bits(ACT[sym][0], ACT[sym][1]); bits(valBits(ac, m), m); run = 0;
      }
      if (run) bits(ACT[0][0], ACT[0][1]);
    }
    if (bitCnt) bits((1 << (8 - bitCnt)) - 1, 8 - bitCnt);
    word(0xFFD9);
    return out.slice(0, pos);
  }

  C.jpeg = { decode: decode, encodeCmyk: encodeCmyk };
})(CMYK);
