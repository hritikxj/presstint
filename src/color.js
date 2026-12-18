/* Colour engine: sRGB -> CMYK for print, using lookup tables generated from ICC profiles
 * (build/make_luts.py). Plain script (no modules) so the built page works from file://.
 * All channel values are 0..255 floats unless noted. Runs in the page, in workers and in Node tests.
 */
var CMYK = globalThis.CMYK || (globalThis.CMYK = {});
(function (C) {
  'use strict';
  var profiles = {};

  function b64bytes(s) {
    if (ArrayBuffer.isView(s)) return s;
    if (typeof atob === 'function') {
      var bin = atob(s), u = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      return u;
    }
    return new Uint8Array(Buffer.from(s, 'base64'));
  }

  C.registerProfile = function (meta) {
    var p = Object.assign({}, meta);
    p.rgb2cmyk = b64bytes(meta.rgb2cmyk);
    var lb = b64bytes(meta.cmyk2lab);
    p.cmyk2lab = new Int16Array(lb.buffer, lb.byteOffset, lb.byteLength / 2);
    p.grey = b64bytes(meta.grey);
    profiles[meta.id] = p;
    // destination black point (where black point compensation sends screen black): the profile's own black
    var k0 = C.rgbToCmyk(p, 0, 0, 0);
    p.blackLab = [C.cmykToLab(p, k0[0], k0[1], k0[2], k0[3])[0], 0, 0];   // neutral, as lcms does
    p.blackXYZ = labToXyz(p.blackLab);
    return p;
  };
  C.profile = function (id) { return profiles[id]; };
  C.profiles = function () { return Object.keys(profiles).map(function (k) { return profiles[k]; }); };

  /* ---- sRGB -> CMYK: tetrahedral interpolation in the 33^3 grid (same scheme as lcms) ---- */
  C.rgbToCmyk = function (p, r, g, b, out) {
    var N = p.rgbGrid, s = (N - 1) / 255, T = p.rgb2cmyk;
    var fr = r * s, fg = g * s, fb = b * s;
    var x0 = Math.min(fr | 0, N - 2), y0 = Math.min(fg | 0, N - 2), z0 = Math.min(fb | 0, N - 2);
    var dx = fr - x0, dy = fg - y0, dz = fb - z0;
    var X = N * N * 4, Y = N * 4, Z = 4;
    var base = x0 * X + y0 * Y + z0 * Z;
    var c0 = base, c1, c2, c3 = base + X + Y + Z, w0, w1, w2, w3;
    // choose tetrahedron
    if (dx >= dy) {
      if (dy >= dz) { c1 = base + X; c2 = base + X + Y; w0 = 1 - dx; w1 = dx - dy; w2 = dy - dz; w3 = dz; }
      else if (dx >= dz) { c1 = base + X; c2 = base + X + Z; w0 = 1 - dx; w1 = dx - dz; w2 = dz - dy; w3 = dy; }
      else { c1 = base + Z; c2 = base + X + Z; w0 = 1 - dz; w1 = dz - dx; w2 = dx - dy; w3 = dy; }
    } else {
      if (dz >= dy) { c1 = base + Z; c2 = base + Y + Z; w0 = 1 - dz; w1 = dz - dy; w2 = dy - dx; w3 = dx; }
      else if (dz >= dx) { c1 = base + Y; c2 = base + Y + Z; w0 = 1 - dy; w1 = dy - dz; w2 = dz - dx; w3 = dx; }
      else { c1 = base + Y; c2 = base + X + Y; w0 = 1 - dy; w1 = dy - dx; w2 = dx - dz; w3 = dz; }
    }
    out = out || [0, 0, 0, 0];
    for (var i = 0; i < 4; i++) out[i] = w0 * T[c0 + i] + w1 * T[c1 + i] + w2 * T[c2 + i] + w3 * T[c3 + i];
    return out;
  };

  /* ---- CMYK -> Lab (D50): linear in K between two tetrahedral CMY interpolations, 17^4 grid ---- */
  function tetra3(T, M, base, Sc, Sm, Sy, dc, dm, dy, out, w) {
    var c1, c2, w0, w1, w2, w3, c3 = base + Sc + Sm + Sy;
    if (dc >= dm) {
      if (dm >= dy) { c1 = base + Sc; c2 = base + Sc + Sm; w0 = 1 - dc; w1 = dc - dm; w2 = dm - dy; w3 = dy; }
      else if (dc >= dy) { c1 = base + Sc; c2 = base + Sc + Sy; w0 = 1 - dc; w1 = dc - dy; w2 = dy - dm; w3 = dm; }
      else { c1 = base + Sy; c2 = base + Sc + Sy; w0 = 1 - dy; w1 = dy - dc; w2 = dc - dm; w3 = dm; }
    } else {
      if (dy >= dm) { c1 = base + Sy; c2 = base + Sm + Sy; w0 = 1 - dy; w1 = dy - dm; w2 = dm - dc; w3 = dc; }
      else if (dy >= dc) { c1 = base + Sm; c2 = base + Sm + Sy; w0 = 1 - dm; w1 = dm - dy; w2 = dy - dc; w3 = dc; }
      else { c1 = base + Sm; c2 = base + Sc + Sm; w0 = 1 - dm; w1 = dm - dc; w2 = dc - dy; w3 = dy; }
    }
    for (var i = 0; i < 3; i++) out[i] += w * (w0 * T[base + i] + w1 * T[c1 + i] + w2 * T[c2 + i] + w3 * T[c3 + i]);
  }
  C.cmykToLab = function (p, c, m, y, k, out) {
    var M = p.cmykGrid, s = (M - 1) / 255, T = p.cmyk2lab;
    var fc = Math.max(0, Math.min(255, c)) * s, fm = Math.max(0, Math.min(255, m)) * s,
        fy = Math.max(0, Math.min(255, y)) * s, fk = Math.max(0, Math.min(255, k)) * s;
    var c0 = Math.min(fc | 0, M - 2), m0 = Math.min(fm | 0, M - 2), y0 = Math.min(fy | 0, M - 2), k0 = Math.min(fk | 0, M - 2);
    var Sk = 3, Sy = M * 3, Sm = M * M * 3, Sc = M * M * M * 3;
    out = out || [0, 0, 0]; out[0] = out[1] = out[2] = 0;
    var dk = fk - k0, base = c0 * Sc + m0 * Sm + y0 * Sy + k0 * Sk;
    tetra3(T, M, base, Sc, Sm, Sy, fc - c0, fm - m0, fy - y0, out, 1 - dk);
    tetra3(T, M, base + Sk, Sc, Sm, Sy, fc - c0, fm - m0, fy - y0, out, dk);
    out[0] /= 100; out[1] /= 100; out[2] /= 100;
    return out;
  };

  /* ---- sRGB <-> Lab D50 (Bradford-adapted sRGB, as used by ICC/lcms) ---- */
  function lin(v) { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
  function gam(v) { v = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055; return Math.max(0, Math.min(255, v * 255)); }
  var WX = 0.9642, WZ = 0.8249, E = 216 / 24389, K = 24389 / 27;
  function f(t) { return t > E ? Math.cbrt(t) : (K * t + 16) / 116; }
  function finv(t) { var t3 = t * t * t; return t3 > E ? t3 : (116 * t - 16) / K; }
  C.srgbToLab = function (r, g, b, out) {
    var R = lin(r), G = lin(g), B = lin(b);
    var X = (0.4360747 * R + 0.3850649 * G + 0.1430804 * B) / WX,
        Y = 0.2225045 * R + 0.7168786 * G + 0.0606169 * B,
        Z = (0.0139322 * R + 0.0971045 * G + 0.7141733 * B) / WZ;
    var fx = f(X), fy = f(Y), fz = f(Z);
    out = out || [0, 0, 0];
    out[0] = 116 * fy - 16; out[1] = 500 * (fx - fy); out[2] = 200 * (fy - fz);
    return out;
  };
  C.labToSrgb = function (L, a, b, out) {
    var fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
    var X = finv(fx) * WX, Y = finv(fy), Z = finv(fz) * WZ;
    var R = 3.1338561 * X - 1.6168667 * Y - 0.4906146 * Z,
        G = -0.9787684 * X + 1.9161415 * Y + 0.0334540 * Z,
        B = 0.0719453 * X - 0.2289914 * Y + 1.4052427 * Z;
    out = out || [0, 0, 0];
    out[0] = gam(R); out[1] = gam(G); out[2] = gam(B);
    return out;
  };

  /* ---- Lab <-> XYZ (D50) and black point compensation (as lcms does it: linear scaling in XYZ) ---- */
  var W50 = [0.9642, 1, 0.8249];
  function labToXyz(l) { var fy = (l[0] + 16) / 116; return [finv(fy + l[1] / 500) * W50[0], finv(fy), finv(fy - l[2] / 200) * W50[2]]; }
  function xyzToLab(x) { var fx = f(x[0] / W50[0]), fy = f(x[1]), fz = f(x[2] / W50[2]); return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]; }
  // screen colour -> the colour a black-point-compensated conversion aims for on paper
  C.bpcTarget = function (p, lab) {
    var X = labToXyz(lab), B = p.blackXYZ;
    return xyzToLab([0, 1, 2].map(function (i) { return B[i] + X[i] * (W50[i] - B[i]) / W50[i]; }));
  };
  // paper colour -> how it looks with ink black shown as screen black (conventional soft proof)
  C.bpcInverse = function (p, lab) {
    var X = labToXyz(lab), B = p.blackXYZ;
    return xyzToLab([0, 1, 2].map(function (i) { return (X[i] - B[i]) * W50[i] / (W50[i] - B[i]); }));
  };

  /* ---- CIEDE2000 ---- */
  C.deltaE = function (l1, l2) {
    var L1 = l1[0], a1 = l1[1], b1 = l1[2], L2 = l2[0], a2 = l2[1], b2 = l2[2];
    var C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cb = (C1 + C2) / 2;
    var G = 0.5 * (1 - Math.sqrt(Math.pow(Cb, 7) / (Math.pow(Cb, 7) + 6103515625)));
    var a1p = (1 + G) * a1, a2p = (1 + G) * a2;
    var C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
    var h1 = Math.atan2(b1, a1p); if (h1 < 0) h1 += 2 * Math.PI;
    var h2 = Math.atan2(b2, a2p); if (h2 < 0) h2 += 2 * Math.PI;
    var dL = L2 - L1, dC = C2p - C1p, dh = 0;
    if (C1p * C2p !== 0) { dh = h2 - h1; if (dh > Math.PI) dh -= 2 * Math.PI; else if (dh < -Math.PI) dh += 2 * Math.PI; }
    var dH = 2 * Math.sqrt(C1p * C2p) * Math.sin(dh / 2);
    var Lb = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2, hb = h1 + h2;
    if (C1p * C2p !== 0) { if (Math.abs(h1 - h2) > Math.PI) hb += (hb < 2 * Math.PI ? 2 * Math.PI : -2 * Math.PI); hb /= 2; }
    var T = 1 - 0.17 * Math.cos(hb - Math.PI / 6) + 0.24 * Math.cos(2 * hb) + 0.32 * Math.cos(3 * hb + Math.PI / 30) - 0.20 * Math.cos(4 * hb - 63 * Math.PI / 180);
    var Sl = 1 + 0.015 * (Lb - 50) * (Lb - 50) / Math.sqrt(20 + (Lb - 50) * (Lb - 50)), Sc = 1 + 0.045 * Cbp, Sh = 1 + 0.015 * Cbp * T;
    var Rt = -2 * Math.sqrt(Math.pow(Cbp, 7) / (Math.pow(Cbp, 7) + 6103515625)) * Math.sin(Math.PI / 3 * Math.exp(-Math.pow((hb * 180 / Math.PI - 275) / 25, 2)));
    return Math.sqrt(Math.pow(dL / Sl, 2) + Math.pow(dC / Sc, 2) + Math.pow(dH / Sh, 2) + Rt * (dC / Sc) * (dH / Sh));
  };

  /* ---- nearest printable colour: local search on CMYK minimising deltaE2000 within the ink limit ---- */
  C.nearestPrintable = function (p, target, start) {
    var x = start.slice(), lab = [0, 0, 0], tac = p.tac;
    function cost(v) {
      if (v[0] + v[1] + v[2] + v[3] > tac) return 1e9;
      C.cmykToLab(p, v[0], v[1], v[2], v[3], lab);
      return C.deltaE(target, lab) + 0.0005 * (v[0] + v[1] + v[2] + v[3]) / 2.55;  // tiny ink tie-breaker
    }
    var best = cost(x), step = 32, cand = x.slice();
    while (step >= 0.5) {
      var improved = true;
      while (improved) {
        improved = false;
        for (var d = 0; d < 4; d++) for (var sgn = -1; sgn <= 1; sgn += 2) {
          for (var i = 0; i < 4; i++) cand[i] = x[i];
          cand[d] = Math.max(0, Math.min(255, x[d] + sgn * step));
          var cst = cost(cand);
          if (cst < best - 1e-6) { best = cst; x = cand.slice(); improved = true; }
        }
      }
      step /= 2;
    }
    return x;
  };

  C.isNeutral = function (r, g, b) { return Math.max(r, g, b) - Math.min(r, g, b) <= 2; };

  /* Convert one flat (vector) colour. usage: 'text' (text, thin lines, outlines) or 'area' (solid shapes).
   * Returns {cmyk:[0..1 x4], how:'grey'|'profile'|'nearest', dE: proofed deltaE vs the original colour}. */
  C.flatColour = function (p, r, g, b, usage) {
    // aim for the black-point-compensated colour, consistent with photos and the profile conversion
    var target = C.bpcTarget(p, C.srgbToLab(r, g, b)), cm, how, lab = [0, 0, 0];
    if (C.isNeutral(r, g, b)) {
      var v = Math.round((r + g + b) / 3) * 4, G = p.grey;
      cm = [G[v], G[v + 1], G[v + 2], G[v + 3]];
      if (usage !== 'area') cm = [0, 0, 0, (cm[0] + cm[1] + cm[2]) > 0 ? 255 : cm[3]];  // crisp text: black ink only
      how = 'grey';
    } else {
      cm = C.rgbToCmyk(p, r, g, b);
      how = 'profile';
      C.cmykToLab(p, cm[0], cm[1], cm[2], cm[3], lab);
      var d0 = C.deltaE(target, lab);
      // This project's own tables already hold the best ink mix, weighing hue and richness too. Others get a search.
      if (d0 > 2 && !p.solved) {          // out of range or imprecise: search the closest printable colour
        var near = C.nearestPrintable(p, target, cm);
        C.cmykToLab(p, near[0], near[1], near[2], near[3], lab);
        if (C.deltaE(target, lab) < d0 - 0.5) { cm = near; how = 'nearest'; }
      }
    }
    C.cmykToLab(p, cm[0], cm[1], cm[2], cm[3], lab);
    return { cmyk: cm.map(function (v) { return Math.round(v) / 255; }), how: how, dE: C.deltaE(target, lab) };
  };

  /* Convert RGB pixels (Uint8 interleaved, 3 or 4 channels) to CMYK Uint8 (4 channels).
   * Fully neutral images (greyscale artwork) use the grey recipe so they print neutral. */
  C.convertPixels = function (p, src, channels, opts) {
    var n = src.length / channels, out = new Uint8Array(n * 4), o = [0, 0, 0, 0];
    var grey = opts && opts.grey;
    if (grey === undefined) grey = C.isGreyscaleImage(src, channels);
    if (grey) {
      var G = p.grey;
      for (var i = 0, j = 0, q = 0; i < n; i++, j += channels, q += 4) {
        var v = Math.round(0.299 * src[j] + 0.587 * src[j + 1] + 0.114 * src[j + 2]) * 4;
        out[q] = G[v]; out[q + 1] = G[v + 1]; out[q + 2] = G[v + 2]; out[q + 3] = G[v + 3];
      }
    } else {
      for (var i2 = 0, j2 = 0, q2 = 0; i2 < n; i2++, j2 += channels, q2 += 4) {
        C.rgbToCmyk(p, src[j2], src[j2 + 1], src[j2 + 2], o);
        out[q2] = o[0] + 0.5; out[q2 + 1] = o[1] + 0.5; out[q2 + 2] = o[2] + 0.5; out[q2 + 3] = o[3] + 0.5;
      }
    }
    return { data: out, grey: grey };
  };

  /* Greyscale artwork test: max channel spread <= 12 and 99th percentile <= 4 (as validated in Python). */
  C.isGreyscaleImage = function (src, channels) {
    var n = src.length / channels, hist = new Uint32Array(256), mx = 0;
    for (var i = 0, j = 0; i < n; i++, j += channels) {
      var a = src[j], b = src[j + 1], c = src[j + 2];
      var s = Math.max(a, b, c) - Math.min(a, b, c);
      if (s > mx) { mx = s; if (mx > 12) return false; }
      hist[s]++;
    }
    var lim = n * 0.99, acc = 0;
    for (var k = 0; k < 256; k++) { acc += hist[k]; if (acc >= lim) return k <= 4; }
    return true;
  };

  /* Soft proof: how an sRGB colour will look printed (sRGB -> CMYK -> Lab -> sRGB). Paper white shows as screen white;
   * the ink's darkest black shows as it really prints (grey on uncoated paper), not stretched to screen black. */
  C.proofLut = function (p) {
    if (p._proof) return p._proof;
    var N = 33, T = new Uint8Array(N * N * N * 3), cm = [0, 0, 0, 0], lab = [0, 0, 0], rgb = [0, 0, 0], idx = 0;
    for (var r = 0; r < N; r++) for (var g = 0; g < N; g++) for (var b = 0; b < N; b++) {
      var R = Math.round(r * 255 / (N - 1)), Gg = Math.round(g * 255 / (N - 1)), B = Math.round(b * 255 / (N - 1));
      if (C.isNeutral(R, Gg, B)) { var v = Math.round((R + Gg + B) / 3) * 4; cm[0] = p.grey[v]; cm[1] = p.grey[v + 1]; cm[2] = p.grey[v + 2]; cm[3] = p.grey[v + 3]; }
      else C.rgbToCmyk(p, R, Gg, B, cm);
      C.cmykToLab(p, cm[0], cm[1], cm[2], cm[3], lab);
      C.labToSrgb(lab[0], lab[1], lab[2], rgb);
      T[idx++] = rgb[0] + 0.5; T[idx++] = rgb[1] + 0.5; T[idx++] = rgb[2] + 0.5;
    }
    p._proof = { grid: N, table: T };
    return p._proof;
  };
  C.proofPixels = function (p, rgba) {   // in place on canvas ImageData (RGBA)
    var P = C.proofLut(p), N = P.grid, T = P.table, s = (N - 1) / 255;
    for (var i = 0; i < rgba.length; i += 4) {
      // trilinear is enough for a preview
      var fr = rgba[i] * s, fg = rgba[i + 1] * s, fb = rgba[i + 2] * s;
      var x = Math.min(fr | 0, N - 2), y = Math.min(fg | 0, N - 2), z = Math.min(fb | 0, N - 2);
      var dx = fr - x, dy = fg - y, dz = fb - z;
      for (var ch = 0; ch < 3; ch++) {
        var a = ((x * N + y) * N + z) * 3 + ch, NX = N * N * 3, NY = N * 3;
        var c00 = T[a] * (1 - dz) + T[a + 3] * dz, c01 = T[a + NY] * (1 - dz) + T[a + NY + 3] * dz;
        var c10 = T[a + NX] * (1 - dz) + T[a + NX + 3] * dz, c11 = T[a + NX + NY] * (1 - dz) + T[a + NX + NY + 3] * dz;
        rgba[i + ch] = (c00 * (1 - dy) + c01 * dy) * (1 - dx) + (c10 * (1 - dy) + c11 * dy) * dx + 0.5;
      }
    }
  };
})(CMYK);
if (typeof module !== 'undefined') module.exports = CMYK;

/* ---- source RGB profiles embedded in PDFs (ICCBased, N=3): matrix/TRC profiles such as Display P3 or
 * Adobe RGB are converted properly; sRGB is detected and passed straight through. ---- */
(function (C) {
  'use strict';
  function u32(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
  function s15(b, o) { var v = u32(b, o); if (v & 0x80000000) v -= 0x100000000; return v / 65536; }
  function curve(b, off) {
    var t = String.fromCharCode(b[off], b[off + 1], b[off + 2], b[off + 3]);
    if (t === 'curv') {
      var n = u32(b, off + 8);
      if (n === 0) return function (x) { return x; };
      if (n === 1) { var g = ((b[off + 12] << 8) | b[off + 13]) / 256; return function (x) { return Math.pow(x, g); }; }
      var tab = new Float64Array(n); for (var i = 0; i < n; i++) tab[i] = ((b[off + 12 + 2 * i] << 8) | b[off + 13 + 2 * i]) / 65535;
      return function (x) { var p = x * (n - 1), i0 = Math.min(n - 2, Math.floor(p)), f = p - i0; return tab[i0] * (1 - f) + tab[i0 + 1] * f; };
    }
    if (t === 'para') {
      var fn = (b[off + 8] << 8) | b[off + 9], P = []; for (var k = 0; k < 7; k++) P.push(s15(b, off + 12 + 4 * k));
      var G = P[0], A = P[1], B = P[2], Cc = P[3], D = P[4], E = P[5], F = P[6];
      if (fn === 0) return function (x) { return Math.pow(x, G); };
      if (fn === 1) return function (x) { return x >= -B / A ? Math.pow(A * x + B, G) : 0; };
      if (fn === 2) return function (x) { return x >= -B / A ? Math.pow(A * x + B, G) + Cc : Cc; };
      if (fn === 3) return function (x) { return x >= D ? Math.pow(A * x + B, G) : Cc * x; };
      if (fn === 4) return function (x) { return x >= D ? Math.pow(A * x + B, G) + E : Cc * x + F; };
    }
    return null;
  }
  var SRGB_D50 = [[0.4360747, 0.3850649, 0.1430804], [0.2225045, 0.7168786, 0.0606169], [0.0139322, 0.0971045, 0.7141733]];
  var INV = [[3.1338561, -1.6168667, -0.4906146], [-0.9787684, 1.9161415, 0.0334540], [0.0719453, -0.2289914, 1.4052427]];
  C.parseRgbProfile = function (b) {
    try {
      var n = u32(b, 128), tags = {};
      for (var i = 0; i < n; i++) { var o = 132 + 12 * i; tags[String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3])] = u32(b, o + 4); }
      var name = '';
      if (tags.desc !== undefined) {
        var d = tags.desc, t = String.fromCharCode(b[d], b[d + 1], b[d + 2], b[d + 3]);
        if (t === 'desc') { var len = u32(b, d + 8); for (var q = 0; q < len - 1 && q < 80; q++) name += String.fromCharCode(b[d + 12 + q]); }
        else if (t === 'mluc') { var ln = u32(b, d + 20), off = u32(b, d + 24); for (var q2 = 0; q2 < ln && q2 < 160; q2 += 2) name += String.fromCharCode((b[d + off + q2] << 8) | b[d + off + q2 + 1]); }
      }
      if (!(tags.rXYZ && tags.gXYZ && tags.bXYZ && tags.rTRC && tags.gTRC && tags.bTRC)) return { name: name, supported: false };
      var col = function (o) { return [s15(b, o + 8), s15(b, o + 12), s15(b, o + 16)]; };
      var r = col(tags.rXYZ), g = col(tags.gXYZ), bl = col(tags.bXYZ);
      var M = [[r[0], g[0], bl[0]], [r[1], g[1], bl[1]], [r[2], g[2], bl[2]]];
      var trc = [curve(b, tags.rTRC), curve(b, tags.gTRC), curve(b, tags.bTRC)];
      if (trc.some(function (f) { return !f; })) return { name: name, supported: false };
      // is it (close enough to) sRGB? compare primaries and the curve at a few points
      var srgbLin = function (v) { return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      var maxM = 0, maxT = 0;
      for (var a = 0; a < 3; a++) for (var c = 0; c < 3; c++) maxM = Math.max(maxM, Math.abs(M[a][c] - SRGB_D50[a][c]));
      [0.05, 0.2, 0.5, 0.8].forEach(function (x) { for (var k = 0; k < 3; k++) maxT = Math.max(maxT, Math.abs(trc[k](x) - srgbLin(x))); });
      var isSrgb = maxM < 0.01 && maxT < 0.01;
      return {
        name: name, supported: true, isSrgb: isSrgb,
        toXyz: function (R, G, B) {                       // 0..255 -> XYZ D50
          var l = [trc[0](R / 255), trc[1](G / 255), trc[2](B / 255)];
          return [M[0][0] * l[0] + M[0][1] * l[1] + M[0][2] * l[2], M[1][0] * l[0] + M[1][1] * l[1] + M[1][2] * l[2], M[2][0] * l[0] + M[2][1] * l[1] + M[2][2] * l[2]];
        },
        toSrgb: function (R, G, B, out) {                 // via XYZ, clipped to sRGB
          var X = this.toXyz(R, G, B); out = out || [0, 0, 0];
          for (var k = 0; k < 3; k++) { var v = INV[k][0] * X[0] + INV[k][1] * X[1] + INV[k][2] * X[2]; v = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(Math.max(v, 0), 1 / 2.4) - 0.055; out[k] = Math.max(0, Math.min(255, v * 255)); }
          return out;
        },
        toLab: function (R, G, B) { var X = this.toXyz(R, G, B), f = function (t) { return t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116; }; var fx = f(X[0] / 0.9642), fy = f(X[1]), fz = f(X[2] / 0.8249); return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]; }
      };
    } catch (e) { return { name: '', supported: false }; }
  };
  /* flat colour in a non-sRGB source space: aim at its true colour; start from the sRGB-clipped route */
  C.flatColourProfiled = function (p, src, r, g, b, usage) {
    var s = src.toSrgb(r, g, b);
    if (C.isNeutral(s[0], s[1], s[2])) return C.flatColour(p, s[0], s[1], s[2], usage);
    var target = C.bpcTarget(p, src.toLab(r, g, b)), start = C.rgbToCmyk(p, s[0], s[1], s[2]), lab = [0, 0, 0];
    C.cmykToLab(p, start[0], start[1], start[2], start[3], lab);
    var cm = start, how = 'profile', d0 = C.deltaE(target, lab), rich = p.solved ? Math.hypot(lab[1], lab[2]) : 0;
    if (d0 > 2) { var nr = C.nearestPrintable(p, target, start); C.cmykToLab(p, nr[0], nr[1], nr[2], nr[3], lab); if (C.deltaE(target, lab) < d0 - 0.5 && Math.hypot(lab[1], lab[2]) >= rich) { cm = nr; how = 'nearest'; } }
    C.cmykToLab(p, cm[0], cm[1], cm[2], cm[3], lab);
    return { cmyk: cm.map(function (v) { return Math.round(v) / 255; }), how: how, dE: C.deltaE(target, lab) };
  };
})(CMYK);
