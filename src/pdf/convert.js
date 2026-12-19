/* RGB -> CMYK PDF conversion, in place: only colour values, image pixels and colour-space declarations
 * change; layout, text, fonts, vectors, transparency and structure stay exactly as they were.
 * Depends on: pdf-lib (globalThis.PDFLib), CMYK.color, CMYK.content, CMYK.streams, CMYK.jpeg (decoder/encoder).
 */
var CMYK = globalThis.CMYK || (globalThis.CMYK = {});
(function (C) {
  'use strict';
  function L() { return globalThis.PDFLib; }
  var N = function (s) { return L().PDFName.of(s); };

  /* ------------------------------------------------------------------ colour spaces */
  // classify a colour-space object (name or array) -> {kind, n, base?}
  function classify(doc, cs) {
    var lib = L();
    cs = doc.context.lookup(cs);
    if (!cs) return { kind: 'unknown', n: 0 };
    if (cs instanceof lib.PDFName) {
      var s = cs.asString();
      if (s === '/DeviceRGB' || s === '/RGB') return { kind: 'rgb', n: 3 };
      if (s === '/DeviceCMYK' || s === '/CMYK') return { kind: 'cmyk', n: 4 };
      if (s === '/DeviceGray' || s === '/G') return { kind: 'gray', n: 1 };
      if (s === '/Pattern') return { kind: 'pattern', n: 0 };
      return { kind: 'unknown', n: 0 };
    }
    if (cs instanceof lib.PDFArray) {
      var fam = doc.context.lookup(cs.get(0)).asString();
      if (fam === '/ICCBased') {
        var st = doc.context.lookup(cs.get(1)), nn = st.dict.get(N('N'));
        var n = nn ? nn.asNumber() : 3;
        if (n !== 3) return n === 4 ? { kind: 'cmyk', n: 4 } : { kind: 'gray', n: 1 };
        return { kind: 'rgb', n: 3, icc: true, src: sourceProfile(doc, cs.get(1)) };
      }
      if (fam === '/CalRGB') return { kind: 'rgb', n: 3, src: calRgb(doc, cs.get(1)) };
      if (fam === '/CalGray') return { kind: 'gray', n: 1 };
      if (fam === '/Lab') return { kind: 'lab', n: 3, range: rangeOf(doc, cs) };
      if (fam === '/Indexed' || fam === '/I') return { kind: 'indexed', n: 1, base: classify(doc, cs.get(1)), arr: cs };
      if (fam === '/Pattern') return { kind: 'pattern', n: 0, base: cs.size() > 1 ? classify(doc, cs.get(1)) : null, arr: cs };
      if (fam === '/Separation') return { kind: 'spot', n: 1, alt: classify(doc, cs.get(2)), arr: cs };
      if (fam === '/DeviceN') return { kind: 'spot', n: doc.context.lookup(cs.get(1)).size(), alt: classify(doc, cs.get(2)), arr: cs };
    }
    return { kind: 'unknown', n: 0 };
  }
  // parsed embedded RGB profile, or null when it is sRGB (or unreadable: then a warning is recorded)
  var profCache = new WeakMap();
  function sourceProfile(doc, ref) {
    var st = doc.context.lookup(ref); if (!st) return null;
    if (profCache.has(st)) return profCache.get(st);
    var info = C.parseRgbProfile(C.streams.decode(st)), res = null;
    if (!info.supported) { if (C._warn) C._warn('The colour profile "' + (info.name || 'unknown') + '" could not be read, so its colours were treated as sRGB.', 'unknownProfile'); }
    else if (!info.isSrgb) { res = info; if (C._warn) C._warn('Colours in "' + info.name.trim() + '" (not sRGB) were converted from that colour space.'); }
    profCache.set(st, res);
    return res;
  }
  /* CalRGB: gamma + matrix to XYZ under its own white, adapted to D50 (Bradford), with the same toSrgb/toLab
   * interface as an embedded ICC profile. Plain sRGB-like CalRGB still converts correctly through this path. */
  var BR = [[0.8951, 0.2664, -0.1614], [-0.7502, 1.7135, 0.0367], [0.0389, -0.0685, 1.0296]];
  var BRI = [[0.9869929, -0.1470543, 0.1599627], [0.4323053, 0.5183603, 0.0492912], [-0.0085287, 0.0400428, 0.9684867]];
  var D50W = [0.9642, 1, 0.8249], XYZ2SRGB = [[3.1338561, -1.6168667, -0.4906146], [-0.9787684, 1.9161415, 0.0334540], [0.0719453, -0.2289914, 1.4052427]];
  function mv(m, v) { return [m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2], m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2], m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2]]; }
  function calRgb(doc, ref) {
    var d = doc.context.lookup(ref), num = function (k, def) { var v = d && d.get(N(k)); return v ? doc.context.lookup(v).asArray().map(function (x) { return x.asNumber(); }) : def; };
    var wp = num('WhitePoint', [0.9505, 1, 1.089]), g = num('Gamma', [1, 1, 1]), m = num('Matrix', [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    var sw = mv(BR, wp), dw = mv(BR, D50W), adapt = function (X) { var c = mv(BR, X); return mv(BRI, [c[0] * dw[0] / sw[0], c[1] * dw[1] / sw[1], c[2] * dw[2] / sw[2]]); };
    var xyz = function (R, G, B) { var a = Math.pow(R / 255, g[0]), b = Math.pow(G / 255, g[1]), c = Math.pow(B / 255, g[2]);
      return adapt([m[0] * a + m[3] * b + m[6] * c, m[1] * a + m[4] * b + m[7] * c, m[2] * a + m[5] * b + m[8] * c]); };
    var f = function (t) { return t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116; };
    return {
      name: 'CalRGB', supported: true, isSrgb: false,
      toSrgb: function (R, G, B, out) { var X = xyz(R, G, B); out = out || [0, 0, 0];
        for (var k = 0; k < 3; k++) { var v = mv(XYZ2SRGB, X)[k]; v = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(Math.max(v, 0), 1 / 2.4) - 0.055; out[k] = Math.max(0, Math.min(255, v * 255)); }
        return out; },
      toLab: function (R, G, B) { var X = xyz(R, G, B), fx = f(X[0] / D50W[0]), fy = f(X[1]), fz = f(X[2] / D50W[2]); return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]; }
    };
  }

  /* PDF functions (types 0, 2, 3, 4), any number of inputs, as JS: f(inputs) -> outputs */
  function psProgram(text) {
    var toks = text.replace(/%[^\n\r]*/g, ' ').match(/[{}]|[^\s{}]+/g) || [], at = 0;
    function block() { var out = []; while (at < toks.length) { var t = toks[at++]; if (t === '{') out.push(block()); else if (t === '}') return out; else out.push(isNaN(+t) ? t : +t); } return out; }
    var b = block(); return b.length === 1 && Array.isArray(b[0]) ? b[0] : b;
  }
  function psRun(code, stack) {
    for (var i = 0; i < code.length; i++) {
      var t = code[i];
      if (typeof t === 'number' || Array.isArray(t)) { stack.push(t); continue; }
      var a, b, c;
      switch (t) {
        case 'true': stack.push(true); break; case 'false': stack.push(false); break;
        case 'add': b = stack.pop(); a = stack.pop(); stack.push(a + b); break;
        case 'sub': b = stack.pop(); a = stack.pop(); stack.push(a - b); break;
        case 'mul': b = stack.pop(); a = stack.pop(); stack.push(a * b); break;
        case 'div': b = stack.pop(); a = stack.pop(); stack.push(b === 0 ? 0 : a / b); break;
        case 'idiv': b = stack.pop(); a = stack.pop(); stack.push(b === 0 ? 0 : Math.trunc(a / b)); break;
        case 'mod': b = stack.pop(); a = stack.pop(); stack.push(b === 0 ? 0 : a % b); break;
        case 'neg': stack.push(-stack.pop()); break; case 'abs': stack.push(Math.abs(stack.pop())); break;
        case 'ceiling': stack.push(Math.ceil(stack.pop())); break; case 'floor': stack.push(Math.floor(stack.pop())); break;
        case 'round': stack.push(Math.floor(stack.pop() + 0.5)); break; case 'truncate': stack.push(Math.trunc(stack.pop())); break;
        case 'sqrt': stack.push(Math.sqrt(Math.max(0, stack.pop()))); break;
        case 'sin': stack.push(Math.sin(stack.pop() * Math.PI / 180)); break; case 'cos': stack.push(Math.cos(stack.pop() * Math.PI / 180)); break;
        case 'atan': b = stack.pop(); a = stack.pop(); c = Math.atan2(a, b) * 180 / Math.PI; stack.push(c < 0 ? c + 360 : c); break;
        case 'exp': b = stack.pop(); a = stack.pop(); stack.push(Math.pow(a, b)); break;
        case 'ln': stack.push(Math.log(stack.pop())); break; case 'log': stack.push(Math.log10(stack.pop())); break;
        case 'cvi': stack.push(Math.trunc(stack.pop())); break; case 'cvr': break;
        case 'eq': b = stack.pop(); a = stack.pop(); stack.push(a === b); break; case 'ne': b = stack.pop(); a = stack.pop(); stack.push(a !== b); break;
        case 'gt': b = stack.pop(); a = stack.pop(); stack.push(a > b); break; case 'ge': b = stack.pop(); a = stack.pop(); stack.push(a >= b); break;
        case 'lt': b = stack.pop(); a = stack.pop(); stack.push(a < b); break; case 'le': b = stack.pop(); a = stack.pop(); stack.push(a <= b); break;
        case 'and': b = stack.pop(); a = stack.pop(); stack.push(typeof a === 'boolean' ? a && b : a & b); break;
        case 'or': b = stack.pop(); a = stack.pop(); stack.push(typeof a === 'boolean' ? a || b : a | b); break;
        case 'xor': b = stack.pop(); a = stack.pop(); stack.push(typeof a === 'boolean' ? a !== b : a ^ b); break;
        case 'not': a = stack.pop(); stack.push(typeof a === 'boolean' ? !a : ~a); break;
        case 'bitshift': b = stack.pop(); a = stack.pop(); stack.push(b >= 0 ? a << b : a >> -b); break;
        case 'dup': stack.push(stack[stack.length - 1]); break; case 'pop': stack.pop(); break;
        case 'exch': b = stack.pop(); a = stack.pop(); stack.push(b, a); break;
        case 'copy': a = stack.pop(); if (a > 0) stack.push.apply(stack, stack.slice(-a)); break;
        case 'index': a = stack.pop(); stack.push(stack[stack.length - 1 - a]); break;
        case 'roll': b = stack.pop(); a = stack.pop(); if (a > 0) { var part = stack.splice(stack.length - a, a); b = ((b % a) + a) % a; stack.push.apply(stack, part.slice(a - b).concat(part.slice(0, a - b))); } break;
        case 'if': b = stack.pop(); a = stack.pop(); if (a) psRun(b, stack); break;
        case 'ifelse': c = stack.pop(); b = stack.pop(); a = stack.pop(); psRun(a ? b : c, stack); break;
        default: throw new Error('PostScript operator ' + t);
      }
    }
    return stack;
  }
  function pdfFunction(doc, fn) {
    var f = doc.context.lookup(fn); if (!f) return null;
    if (f instanceof L().PDFArray) {          // one function per output
      var parts = f.asArray().map(function (x) { return pdfFunction(doc, x); });
      if (parts.some(function (x) { return !x; })) return null;
      return { nIn: parts[0].nIn, nOut: parts.length, domain: parts[0].domain, eval: function (x) { return parts.map(function (q) { return q.eval(x)[0]; }); } };
    }
    var fd = f.dict || f, num = function (k, d) { var v = fd.get(N(k)); return v === undefined ? d : doc.context.lookup(v); };
    var arr = function (k, d) { var v = num(k); return v ? v.asArray().map(function (x) { return x.asNumber(); }) : d; };
    var type = num('FunctionType').asNumber(), domain = arr('Domain', [0, 1]), range = arr('Range', null), nIn = domain.length / 2;
    var clip = function (x) { return x.map(function (v, k) { return Math.max(domain[2 * k], Math.min(domain[2 * k + 1], v)); }); };
    var clipOut = function (y) { return range ? y.map(function (v, k) { return Math.max(range[2 * k], Math.min(range[2 * k + 1], v)); }) : y; };
    if (type === 2) {
      var c0 = arr('C0', [0]), c1 = arr('C1', [1]), ex = num('N').asNumber();
      return { nIn: 1, nOut: c0.length, domain: domain, eval: function (x) { var t = Math.pow(Math.max(0, clip(x)[0]), ex); return clipOut(c0.map(function (_, k) { return c0[k] + t * (c1[k] - c0[k]); })); } };
    }
    if (type === 3) {
      var fns = num('Functions').asArray().map(function (x) { return pdfFunction(doc, x); }), bounds = arr('Bounds', []), enc = arr('Encode', null);
      if (fns.some(function (x) { return !x; })) return null;
      return { nIn: 1, nOut: fns[0].nOut, domain: domain, eval: function (x) {
        var t = clip(x)[0], k = 0; while (k < bounds.length && t >= bounds[k]) k++;
        var lo = k ? bounds[k - 1] : domain[0], hi = k < bounds.length ? bounds[k] : domain[1], e0 = enc ? enc[2 * k] : 0, e1 = enc ? enc[2 * k + 1] : 1;
        return clipOut(fns[k].eval([hi > lo ? e0 + (t - lo) * (e1 - e0) / (hi - lo) : e0])); } };
    }
    if (type === 0) {
      var size = arr('Size'), bps = num('BitsPerSample').asNumber(), nOut = range.length / 2, encode = arr('Encode', null), decode = arr('Decode', range);
      var data = C.streams.decode(f), max = Math.pow(2, bps) - 1, total = size.reduce(function (a, b) { return a * b; }, 1);
      if ([1, 2, 4, 8, 12, 16, 24, 32].indexOf(bps) < 0 || data.length * 8 < total * nOut * bps) return null;
      var sample = function (i) { var bit = i * bps, v = 0; for (var q = 0; q < bps; q++) { var p = bit + q; v = v * 2 + ((data[p >> 3] >> (7 - (p & 7))) & 1); } return v; };
      return { nIn: nIn, nOut: nOut, domain: domain, eval: function (x) {
        x = clip(x);
        var e = x.map(function (v, k) { var e0 = encode ? encode[2 * k] : 0, e1 = encode ? encode[2 * k + 1] : size[k] - 1;
          return Math.max(0, Math.min(size[k] - 1, e0 + (v - domain[2 * k]) * (e1 - e0) / ((domain[2 * k + 1] - domain[2 * k]) || 1))); });
        var out = new Array(nOut).fill(0);
        for (var corner = 0; corner < (1 << nIn); corner++) {          // multilinear interpolation
          var w = 1, idx = 0, stride = 1;
          for (var k = 0; k < nIn; k++) {
            var i0 = Math.min(Math.floor(e[k]), size[k] - 1), fr = e[k] - i0, hiBit = (corner >> k) & 1, ik = Math.min(size[k] - 1, i0 + hiBit);
            w *= hiBit ? fr : 1 - fr; idx += ik * stride; stride *= size[k];
          }
          if (w) for (var o = 0; o < nOut; o++) out[o] += w * sample(idx * nOut + o);
        }
        return clipOut(out.map(function (v, o) { return decode[2 * o] + v / max * (decode[2 * o + 1] - decode[2 * o]); })); } };
    }
    if (type === 4) {
      var code; try { code = psProgram(String.fromCharCode.apply(null, Array.from(C.streams.decode(f)))); } catch (e) { return null; }
      var nOut4 = range.length / 2;
      return { nIn: nIn, nOut: nOut4, domain: domain, eval: function (x) {
        try { var st = psRun(code, clip(x).slice()); return clipOut(st.slice(-nOut4).map(Number)); } catch (e) { return new Array(nOut4).fill(0); } } };
    }
    return null;
  }

  function rangeOf(doc, cs) {
    var d = doc.context.lookup(cs.get(1)), r = d && d.get(N('Range'));
    return r ? doc.context.lookup(r).asArray().map(function (x) { return x.asNumber(); }) : [-100, 100, -100, 100];
  }
  function lookupRes(doc, res, cat, name) {
    if (!res) return null;
    var d = doc.context.lookup(res.get(N(cat)));
    return d ? d.get(N(name.replace(/^\//, ''))) : null;
  }

  /* ------------------------------------------------------------------ main */
  C.outputIntent = function(doc,p) {
    const lib = L();
    var oi = doc.context.obj({ Type: 'OutputIntent', S: 'GTS_PDFX', OutputConditionIdentifier: lib.PDFString.of(p.condition),
      OutputCondition: lib.PDFString.of(p.info), RegistryName: lib.PDFString.of('http://www.color.org'), Info: lib.PDFString.of(p.info) });
    if (p.icc) oi.set(N('DestOutputProfile'), doc.context.register(doc.context.flateStream(p.icc, { N: 4 })));
    if (p.id === 'custom') oi.delete(N('RegistryName'));
    doc.catalog.set(N('OutputIntents'), doc.context.obj([oi]));

  };
  C.convertPdf = async function (bytes, profileId, opts) {
    opts = opts || {};
    var lib = L(), p = C.profile(profileId), progress = opts.onProgress || function () {};
    var rep = { pages: 0, colours: 0, nearest: [], images: 0, greyImages: 0, jpegImages: 0, masksToClips: 0,
                lumMasksKept: 0, groups: 0, shadings: 0, inlineImages: 0, spotsKept: 0, other: 0, warnings: [], unsupported: [] };   // other: conversions with no counter of their own
    var warn = function (m, issue) { if (issue) rep[issue] = true; if (rep.warnings.indexOf(m) < 0) rep.warnings.push(m); };
    var unsup = function (m) { if (rep.unsupported.indexOf(m) < 0) rep.unsupported.push(m); };
    C._warn = warn;

    var doc;
    try { doc = await lib.PDFDocument.load(bytes, { updateMetadata: false }); }
    catch (e) {
      if (/encrypt/i.test(String(e))) throw new Error('This PDF is password-protected or encrypted. Export it again without protection.');
      throw new Error('Could not read this PDF (' + (e && e.message || e) + ').');
    }
    if (doc.isEncrypted) throw new Error('This PDF is encrypted. Export it again without protection.');
    C.streams.repairLengths(doc, bytes);
    rep.pages = doc.getPageCount();
    rep.embedded = !!p.icc;
    rep.ink = 0;
    rep.checks = C.checkPdf(doc);
    if (opts.raster) return C.flatPdf(doc,p,rep,opts);

    /* -- collect content streams with their resources and inherited colour spaces -- */
    var maskGroups = new Set(), jobs = [], formState = new Map(), seenForms = new Set();
    function pageResources(page) {
      var node = page.node, res;
      while (node) { res = node.get(N('Resources')); if (res) return doc.context.lookup(res); var par = node.get(N('Parent')); node = par ? doc.context.lookup(par) : null; }
      return null;
    }
    doc.getPages().forEach(function (page, pi) {
      var res = pageResources(page), c = page.node.get(N('Contents'));
      var refs = c ? (doc.context.lookup(c) instanceof lib.PDFArray ? doc.context.lookup(c).asArray() : [c]) : [];
      jobs.push({ kind: 'page', page: pi, refs: refs, res: res });
      var grp = doc.context.lookup(page.node.get(N('Group')));
      if (grp) fixGroup(grp);
    });
    doc.context.enumerateIndirectObjects().forEach(function (pair) {
      var o = pair[1];
      if (!(o && o.dict)) return;
      var st = o.dict.get(N('Subtype')), t = o.dict.get(N('Type'));
      if (st && st.asString() === '/Form') { /* queued when reached via Do, or below if unreferenced */ }
      // ExtGState soft masks
      if (o instanceof lib.PDFDict || o.dict) {}
    });
    // soft-mask groups (never converted: they define transparency, not printed colour)
    doc.context.enumerateIndirectObjects().forEach(function (pair) {
      var o = pair[1], d = o instanceof lib.PDFDict ? o : null;
      if (!d) return;
      scanGs(d);
    });
    function scanGs(dict) {
      var egs = dict.get && dict.get(N('ExtGState'));
      if (!egs) return;
      egs = doc.context.lookup(egs);
      egs.entries().forEach(function (kv) {
        var g = doc.context.lookup(kv[1]); if (!g || !g.get) return;
        var sm = doc.context.lookup(g.get(N('SMask')));
        if (sm instanceof lib.PDFDict) { var G = sm.get(N('G')); if (G) maskGroups.add(G.toString()); }
      });
    }
    doc.context.enumerateIndirectObjects().forEach(function (pair) {
      var o = pair[1];
      if (o && o.dict && o.dict.get(N('Resources'))) scanGs(doc.context.lookup(o.dict.get(N('Resources'))));
    });

    function fixGroup(grp) {
      var cs = grp.get(N('CS'));
      if (cs) { var k = classify(doc, cs); if (k.kind === 'rgb' || k.kind === 'lab') { grp.set(N('CS'), N('DeviceCMYK')); rep.groups++; } }
    }

    /* -- content stream conversion -- */
    var usageCache = {};
    function convertMask(ref, res) {          // luminosity = 0.30 R + 0.59 G + 0.11 B for an RGB mask group (PDF 11.5.3)
      var obj = doc.context.lookup(ref); if (!obj || !obj.dict) return;
      var data = C.streams.decode(obj), ops = C.content.tokenize(data), edits = [], fill = false, stroke = false;
      var lum = function (a) { return C.content.fmt(0.3 * a[0].v + 0.59 * a[1].v + 0.11 * a[2].v); };
      ops.forEach(function (o) {
        var a = o.args, nums = a.filter(function (t) { return t.t === 'num'; });
        if ((o.op === 'rg' || o.op === 'RG') && nums.length === 3) edits.push({ start: o.start, end: o.end, text: lum(nums) + (o.op === 'rg' ? ' g' : ' G') });
        else if ((o.op === 'cs' || o.op === 'CS') && a[0]) {
          var k = /^Device(RGB|CMYK|Gray)$|^Pattern$/.test(a[0].v) ? classify(doc, N(a[0].v)) : classify(doc, lookupRes(doc, res, 'ColorSpace', a[0].v) || N(a[0].v));
          var rgb = k.kind === 'rgb'; if (o.op === 'cs') fill = rgb; else stroke = rgb;
          if (rgb) edits.push({ start: o.start, end: o.end, text: '/DeviceGray ' + o.op });
        } else if (/^(sc|scn|SC|SCN)$/.test(o.op) && nums.length === 3 && (/^s/.test(o.op) ? fill : stroke) && a.length === 3) edits.push({ start: o.start, end: o.end, text: lum(nums) + ' ' + o.op });
        else if (o.op === 'Do' || o.op === 'sh' || o.op === 'BI') { var xo = o.op === 'Do' && doc.context.lookup(lookupRes(doc, res, 'XObject', a[0].v)); if (o.op !== 'Do' || (xo && xo.dict && xo.dict.get(N('Subtype')).asString() === '/Form')) rep.maskComplex = true; }
      });
      if (edits.length) C.streams.replace(doc, ref, obj, C.content.splice(data, edits));
    }
    function convertContent(ref, res, initFill, initStroke) {
      var obj = doc.context.lookup(ref);
      if (!obj || !obj.dict) return;
      var data = C.streams.decode(obj), ops = C.content.tokenize(data), edits = [];
      var fillCs = initFill || { kind: 'gray', n: 1 }, strokeCs = initStroke || { kind: 'gray', n: 1 };
      var stack = [], ctm = [[1, 0, 0, 1, 0, 0]], changed = false;
      var nums = function (args) { return args.map(function (a) { return a.v; }); };
      var fmt = C.content.fmt;
      for (var i = 0; i < ops.length; i++) {
        var o = ops[i], op = o.op, a = o.args;
        switch (op) {
          case 'q': stack.push([fillCs, strokeCs]); ctm.push(ctm[ctm.length - 1].slice()); break;
          case 'Q': if (stack.length) { var s = stack.pop(); fillCs = s[0]; strokeCs = s[1]; } if (ctm.length > 1) ctm.pop(); break;
          case 'cm': if (a.length === 6) ctm[ctm.length - 1] = mul(nums(a), ctm[ctm.length - 1]); break;
          case 'cs': case 'CS': {
            var nm = a[0] && a[0].v, cs = (nm === 'DeviceRGB' || nm === 'DeviceCMYK' || nm === 'DeviceGray' || nm === 'Pattern')
              ? classify(doc, N(nm)) : classify(doc, lookupRes(doc, res, 'ColorSpace', nm) || N(nm));
            if (cs.kind === 'indexed') convertIndexed(cs);
            if (cs.kind === 'spot') { rep.spotsKept++; warn('Spot colours (Pantone etc.) were kept as spot colours.'); convertSpotAlternate(cs); }
            if (cs.kind === 'pattern' && cs.base && (cs.base.kind === 'rgb' || cs.base.kind === 'lab') && cs.arr) {
              cs = Object.assign({}, cs, { uncolouredFrom: cs.base }); cs.arr.set(1, N('DeviceCMYK')); rep.other++;   // colours given with scn become CMYK below
            }
            if (cs.kind === 'unknown') unsup('Unknown colour space "' + nm + '"');
            if (cs.kind === 'rgb' || cs.kind === 'lab') { edits.push({ start: o.start, end: o.end, text: '/DeviceCMYK ' + op }); changed = true; cs = Object.assign({ was: cs.kind }, cs, { kind: cs.kind }); }
            if (op === 'cs') fillCs = cs; else strokeCs = cs;
            break;
          }
          case 'k': case 'K':
            if (a.length === 4) rep.ink = Math.max(rep.ink, Math.round(100 * nums(a).reduce((sum,x) => sum+x, 0)));
            if (op === 'k') fillCs = {kind:'cmyk',n:4}; else strokeCs = {kind:'cmyk',n:4};
            break;
          case 'rg': case 'RG': {
            var useR = op === 'rg' ? fillUse(ops, i, ctm[ctm.length - 1]) : 'text';
            var fc = C.flatColour(p, a[0].v * 255, a[1].v * 255, a[2].v * 255, useR); note(fc, a[0].v, a[1].v, a[2].v);
            edits.push({ start: o.start, end: o.end, text: fc.cmyk.map(fmt).join(' ') + (op === 'rg' ? ' k' : ' K') }); changed = true;
            if (op === 'rg') fillCs = { kind: 'cmyk', n: 4 }; else strokeCs = { kind: 'cmyk', n: 4 };
            break;
          }
          case 'sc': case 'scn': case 'SC': case 'SCN': {
            var cur = (op === 'sc' || op === 'scn') ? fillCs : strokeCs;
            var numArgs = a.filter(function (t) { return t.t === 'num'; });
            // inherited state unknown (forms): Figma relies on 3 operands meaning RGB
            var kind = cur.kind;
            if (kind==='cmyk' && numArgs.length===4) rep.ink=Math.max(rep.ink,Math.round(100*nums(numArgs).reduce((sum,x)=>sum+x,0)));
            if (numArgs.length === 3 && (kind === 'rgb' || kind === 'gray' && cur.inherited)) kind = 'rgb';
            if ((kind === 'rgb' || kind === 'lab') && numArgs.length === 3) {
              var useS = (op === 'sc' || op === 'scn') ? fillUse(ops, i, ctm[ctm.length - 1]) : 'text', r;
              if (kind === 'lab') r = labFlat(cur, numArgs.map(function (t) { return t.v; }), useS);
              else if (cur.src) { r = C.flatColourProfiled(p, cur.src, numArgs[0].v * 255, numArgs[1].v * 255, numArgs[2].v * 255, useS); note(r, numArgs[0].v, numArgs[1].v, numArgs[2].v); }
              else { r = C.flatColour(p, numArgs[0].v * 255, numArgs[1].v * 255, numArgs[2].v * 255, useS); note(r, numArgs[0].v, numArgs[1].v, numArgs[2].v); }
              rep.ink=Math.max(rep.ink,Math.round(100*r.cmyk.reduce((sum,x)=>sum+x,0)));
              edits.push({ start: o.start, end: o.end, text: r.cmyk.map(fmt).join(' ') + ' ' + op }); changed = true;
            } else if (kind === 'pattern' && a.length && a[a.length - 1].t === 'name') {
              convertPattern(lookupRes(doc, res, 'Pattern', a[a.length - 1].v), res);
              if (numArgs.length === 3 && cur.uncolouredFrom) {          // uncoloured tiling pattern painted in RGB / Lab
                var pv = numArgs.map(function (t) { return t.v; }), pr;
                if (cur.uncolouredFrom.kind === 'lab') pr = labFlat(cur.uncolouredFrom, pv, 'area');
                else if (cur.uncolouredFrom.src) pr = C.flatColourProfiled(p, cur.uncolouredFrom.src, pv[0] * 255, pv[1] * 255, pv[2] * 255, 'area');
                else pr = C.flatColour(p, pv[0] * 255, pv[1] * 255, pv[2] * 255, 'area');
                edits.push({ start: o.start, end: o.end, text: pr.cmyk.map(fmt).join(' ') + ' /' + a[a.length - 1].v + ' ' + op }); changed = true;
              } else if (numArgs.length === 3 && cur.base && cur.base.kind === 'rgb') unsup('Uncoloured patterns with RGB colours');
            }
            break;
          }
          case 'sh': { convertShading(lookupRes(doc, res, 'Shading', a[0].v)); break; }
          case 'gs': {
            var g = doc.context.lookup(lookupRes(doc, res, 'ExtGState', a[0].v));
            var sm = g && doc.context.lookup(g.get(N('SMask')));
            if (sm instanceof lib.PDFDict) {
              var clip = maskToClip(g, sm);
              if (clip) { edits.push({ start: o.start, end: o.end, text: clip }); changed = true; rep.masksToClips++; }
              else if (sm.get(N('S')) && sm.get(N('S')).asString() === '/Luminosity') rep.lumMasksKept++;
            }
            break;
          }
          case 'Do': {
            var xo = lookupRes(doc, res, 'XObject', a[0].v), x = xo && doc.context.lookup(xo);
            if (x && x.dict && x.dict.get(N('Subtype')).asString() === '/Form') {
              var key = xo.toString ? xo.toString() : String(a[0].v);
              if (!formState.has(key)) formState.set(key, { ref: xo, fill: fillCs, stroke: strokeCs, parentRes: res });
            }
            break;
          }
          case 'BI': { if (convertInline(o, data, edits, res)) changed = true; break; }
        }
      }
      if (changed) C.streams.replace(doc, ref, obj, C.content.splice(data, edits));
    }
    function note(fc, r, g, b) {
      rep.ink = Math.max(rep.ink, Math.round(100 * fc.cmyk.reduce((sum,x) => sum+x, 0)));
      rep.colours++;
      if ((fc.how === 'nearest' || (fc.how === 'profile' && fc.dE > 2)) && rep.nearest.length < 200) {
        var hex = '#' + [r, g, b].map(function (v) { return ('0' + Math.round(v * 255).toString(16)).slice(-2); }).join('');
        if (!rep.nearest.some(function (n) { return n.hex === hex; })) rep.nearest.push({ hex: hex, cmyk: fc.cmyk, dE: fc.dE });
      }
    }
    /* one colour in a source colour space -> CMYK bytes (0..255), the way images and gradients are converted */
    function toCmykBytes(cs, v, out) {
      out = out || [0, 0, 0, 0];
      if (cs.kind === 'lab') {
        var t = C.bpcTarget(p, v), rgb0 = C.labToSrgb(t[0], t[1], t[2]);
        var nr = C.nearestPrintable(p, t, C.rgbToCmyk(p, rgb0[0], rgb0[1], rgb0[2]));
        for (var k = 0; k < 4; k++) out[k] = Math.round(nr[k]); return out;
      }
      var rgb = [v[0] * 255, v[1] * 255, v[2] * 255].map(function (x) { return Math.max(0, Math.min(255, x)); });
      if (cs.src) rgb = cs.src.toSrgb(rgb[0], rgb[1], rgb[2]);
      if (C.isNeutral(rgb[0], rgb[1], rgb[2])) { var g = Math.round((rgb[0] + rgb[1] + rgb[2]) / 3) * 4; for (var q = 0; q < 4; q++) out[q] = p.grey[g + q]; return out; }
      C.rgbToCmyk(p, rgb[0], rgb[1], rgb[2], out); for (var z = 0; z < 4; z++) out[z] = Math.round(out[z]); return out;
    }
    /* a function whose outputs are colours in `cs` -> an equivalent sampled function (type 0) giving CMYK */
    function cmykFunction(fn, cs) {
      var f = pdfFunction(doc, fn);
      if (!f || f.nOut !== cs.n || f.nIn < 1 || f.nIn > 4) return null;
      var S = [64, 33, 17, 9][f.nIn - 1], total = Math.pow(S, f.nIn), samples = new Uint8Array(total * 4), o = [0, 0, 0, 0];
      for (var i = 0; i < total; i++) {
        var x = [], rem = i;
        for (var k = 0; k < f.nIn; k++) { var j = rem % S; rem = (rem - j) / S; x.push(f.domain[2 * k] + (f.domain[2 * k + 1] - f.domain[2 * k]) * j / (S - 1)); }
        toCmykBytes(cs, f.eval(x), o); samples.set(o, i * 4);
      }
      rep.ink = Math.max(rep.ink, C.peakInk(samples));
      return doc.context.register(doc.context.flateStream(samples, { FunctionType: 0, Domain: f.domain, Range: [0, 1, 0, 1, 0, 1, 0, 1],
        Size: new Array(f.nIn).fill(S), BitsPerSample: 8 }));
    }
    /* spot colours (Separation / DeviceN) keep their inks; only an RGB or Lab fallback becomes CMYK */
    var doneSpot = new Set();
    function convertSpotAlternate(cs) {
      if (!cs.arr || !cs.alt || (cs.alt.kind !== 'rgb' && cs.alt.kind !== 'lab')) return;
      var key = cs.arr.toString(); if (doneSpot.has(key)) return; doneSpot.add(key);
      var nf = cmykFunction(cs.arr.get(3), cs.alt);
      if (!nf) { unsup('Spot colour with an RGB fallback that could not be converted'); return; }
      cs.arr.set(2, N('DeviceCMYK')); cs.arr.set(3, nf); rep.other++;
    }
    function labFlat(cs, v, use) {
      var lab = C.bpcTarget(p, [v[0], v[1], v[2]]), cm = [0, 0, 0, 0];
      // Lab -> nearest printable, starting from the sRGB route
      var rgb = C.labToSrgb(lab[0], lab[1], lab[2]);
      var start = C.rgbToCmyk(p, rgb[0], rgb[1], rgb[2]);
      cm = C.nearestPrintable(p, lab, start);
      rep.colours++;
      return { cmyk: cm.map(function (x) { return Math.round(x) / 255; }) };
    }
    function mul(m, n) { return [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]]; }

    /* fill usage: 'area' only for simple solid shapes (<=3 subpaths, >=8 pt across); else 'text' */
    var FILL = { f: 1, F: 1, 'f*': 1, B: 1, 'B*': 1, b: 1, 'b*': 1 };
    function fillUse(ops, i, m0) {
      var m = m0.slice(), st = [], pts = [], sub = 0;
      for (var j = i + 1; j < ops.length; j++) {
        var o = ops[j], op = o.op, a = o.args;
        if (op === 'q') st.push(m.slice());
        else if (op === 'Q') { if (!st.length) return 'text'; m = st.pop(); }
        else if (op === 'cm' && a.length === 6) m = mul(a.map(function (t) { return t.v; }), m);
        else if (op === 'm' || op === 'l') { pts.push([a[0].v, a[1].v]); if (op === 'm') sub++; }
        else if (op === 'c' || op === 'v' || op === 'y') pts.push([a[a.length - 2].v, a[a.length - 1].v]);
        else if (op === 're') { pts.push([a[0].v, a[1].v], [a[0].v + a[2].v, a[1].v + a[3].v]); sub++; }
        else if (FILL[op]) {
          if (!pts.length || sub > 3) return 'text';
          var xs = [], ys = [];
          pts.forEach(function (q) { xs.push(m[0] * q[0] + m[2] * q[1] + m[4]); ys.push(m[1] * q[0] + m[3] * q[1] + m[5]); });
          return Math.min(Math.max.apply(null, xs) - Math.min.apply(null, xs), Math.max.apply(null, ys) - Math.min.apply(null, ys)) >= 8 ? 'area' : 'text';
        }
        else if (op === 'n' || op === 'S' || op === 's') { pts = []; sub = 0; }
        else if (op === 'Tj' || op === 'TJ' || op === "'" || op === '"' || op === 'Do' || op === 'sh' || op === 'scn' || op === 'sc' || op === 'rg' || op === 'k' || op === 'g' || op === 'cs' || op === 'BI') return 'text';
      }
      return 'text';
    }

    /* Figma-style simple soft mask (alpha of one opaque filled path) -> identical clipping path */
    function maskToClip(g, sm) {
      if (g.keys().some(function (k) { var s = k.asString(); return s !== '/Type' && s !== '/SMask'; })) return null;
      var S = sm.get(N('S')); if (!S || S.asString() !== '/Alpha' || sm.get(N('TR'))) return null;
      var G = doc.context.lookup(sm.get(N('G'))); if (!G || !G.dict) return null;
      var gres = doc.context.lookup(G.dict.get(N('Resources')));
      if (gres && (gres.get(N('ExtGState')) || gres.get(N('XObject')) || gres.get(N('Shading')) || gres.get(N('Pattern')))) return null;
      var m = G.dict.get(N('Matrix')) ? doc.context.lookup(G.dict.get(N('Matrix'))).asArray().map(function (x) { return x.asNumber(); }) : [1, 0, 0, 1, 0, 0];
      var ops = C.content.tokenize(C.streams.decode(G)), ct = [[1, 0, 0, 1, 0, 0]], out = [], fills = 0, rule = 'W';
      var tp = function (x, y) { var t = ct[ct.length - 1], X = t[0] * x + t[2] * y + t[4], Y = t[1] * x + t[3] * y + t[5]; return [m[0] * X + m[2] * Y + m[4], m[1] * X + m[3] * Y + m[5]]; };
      var f = function (v) { return C.content.fmt(v); };
      for (var i = 0; i < ops.length; i++) {
        var o = ops[i], op = o.op, a = o.args.map(function (t) { return t.v; });
        if (op === 'q') ct.push(ct[ct.length - 1].slice());
        else if (op === 'Q') ct.pop();
        else if (op === 'cm') ct[ct.length - 1] = mul(a, ct[ct.length - 1]);
        else if (op === 'm' || op === 'l') { var q = tp(a[0], a[1]); out.push(f(q[0]) + ' ' + f(q[1]) + ' ' + op); }
        else if (op === 'c') { var q1 = tp(a[0], a[1]), q2 = tp(a[2], a[3]), q3 = tp(a[4], a[5]); out.push([q1, q2, q3].map(function (q) { return f(q[0]) + ' ' + f(q[1]); }).join(' ') + ' c'); }
        else if (op === 're') { [[a[0], a[1]], [a[0] + a[2], a[1]], [a[0] + a[2], a[1] + a[3]], [a[0], a[1] + a[3]]].forEach(function (pt, k) { var q = tp(pt[0], pt[1]); out.push(f(q[0]) + ' ' + f(q[1]) + (k ? ' l' : ' m')); }); out.push('h'); }
        else if (op === 'h') out.push('h');
        else if (op === 'f' || op === 'f*') { fills++; rule = op === 'f' ? 'W' : 'W*'; }
        else if (['n', 'scn', 'sc', 'cs', 'CS', 'g', 'rg', 'k'].indexOf(op) >= 0) { }
        else return null;
      }
      if (fills !== 1 || !out.length) return null;
      var bb = doc.context.lookup(G.dict.get(N('BBox'))).asArray().map(function (x) { return x.asNumber(); });
      var box = [[bb[0], bb[1]], [bb[2], bb[1]], [bb[2], bb[3]], [bb[0], bb[3]]].map(function (pt, k) {
        var X = m[0] * pt[0] + m[2] * pt[1] + m[4], Y = m[1] * pt[0] + m[3] * pt[1] + m[5]; return f(X) + ' ' + f(Y) + (k ? ' l' : ' m'); });
      return box.join(' ') + ' h W n ' + out.join(' ') + ' ' + rule + ' n';
    }

    /* Indexed (palette) colour spaces with an RGB base: convert the palette */
    var doneIndexed = new Set();
    function convertIndexed(cs) {
      if (!cs.base || (cs.base.kind !== 'rgb')) return;
      var arr = cs.arr, key = arr.toString();
      if (doneIndexed.has(key)) return; doneIndexed.add(key); rep.other++;
      var lut = doc.context.lookup(arr.get(3)), pal;
      if (lut instanceof lib.PDFString || lut instanceof lib.PDFHexString) pal = lut.asBytes();
      else if (lut && lut.dict) pal = C.streams.decode(lut);
      else return;
      var n = Math.floor(pal.length / 3), out = new Uint8Array(n * 4), o = [0, 0, 0, 0];
      var srcP = cs.base && cs.base.src, tmp3 = [0, 0, 0];
      for (var i = 0; i < n; i++) {
        var r = pal[3 * i], g = pal[3 * i + 1], b = pal[3 * i + 2];
        if (srcP) { srcP.toSrgb(r, g, b, tmp3); r = tmp3[0]; g = tmp3[1]; b = tmp3[2]; }
        if (C.isNeutral(r, g, b)) { var v = Math.round((r + g + b) / 3) * 4; out.set(p.grey.subarray(v, v + 4), 4 * i); }
        else { C.rgbToCmyk(p, r, g, b, o); out[4 * i] = o[0] + .5; out[4 * i + 1] = o[1] + .5; out[4 * i + 2] = o[2] + .5; out[4 * i + 3] = o[3] + .5; }
      }
      rep.ink=Math.max(rep.ink,C.peakInk(out));
      arr.set(1, N('DeviceCMYK'));
      arr.set(3, doc.context.register(doc.context.flateStream(out)));
    }

    /* Shadings (gradients): function-based, axial, radial and all mesh types, in RGB, ICC RGB, CalRGB or Lab */
    var doneSh = new Set();
    function convertShading(ref) {
      var sh = doc.context.lookup(ref); if (!sh) return;
      if (doneSh.has(sh)) return; doneSh.add(sh);
      var d = sh.dict || sh, cs = classify(doc, d.get(N('ColorSpace')));
      if (cs.kind === 'spot') { convertSpotAlternate(cs); return; }
      if (cs.kind === 'indexed') { convertIndexed(cs); return; }
      if (cs.kind !== 'rgb' && cs.kind !== 'lab') return;
      var type = d.get(N('ShadingType')).asNumber(), fn = d.get(N('Function'));
      if (type <= 3 || fn) {
        if (!fn) { unsup('Gradient without function'); return; }
        var nf = cmykFunction(fn, cs);
        if (!nf) { unsup('Gradient function that could not be read'); return; }
        d.set(N('Function'), nf);
      } else {
        if (!convertMesh(ref, sh, d, cs, type)) unsup('Mesh gradient (shading type ' + type + ') that could not be read');
        else rep.shadings++;
        return;
      }
      d.set(N('ColorSpace'), N('DeviceCMYK'));
      if (d.get(N('Background'))) d.delete(N('Background'));
      rep.shadings++;
    }
    /* mesh gradients (types 4-7) keep their geometry; each vertex colour is converted */
    function convertMesh(ref, sh, d, cs, type) {
      if (!sh.dict || !(ref instanceof lib.PDFRef)) return false;
      var gi = function (k) { var v = d.get(N(k)); return v ? v.asNumber() : 0; };
      var bc = gi('BitsPerCoordinate'), bk = gi('BitsPerComponent'), bf = type === 5 ? 0 : gi('BitsPerFlag');
      var dec = doc.context.lookup(d.get(N('Decode'))).asArray().map(function (x) { return x.asNumber(); }), n = cs.n;
      if (!bc || !bk || dec.length !== 4 + 2 * n) return false;
      var data = C.streams.decode(sh), pos = 0, bits = data.length * 8;
      var read = function (nb) { var v = 0; for (var q = 0; q < nb; q++, pos++) v = v * 2 + ((data[pos >> 3] >> (7 - (pos & 7))) & 1); return v; };
      var outBits = [], put = function (v, nb) { for (var q = nb - 1; q >= 0; q--) outBits.push(Math.floor(v / Math.pow(2, q)) % 2); };
      var align = function () { pos = Math.ceil(pos / 8) * 8; while (outBits.length % 8) outBits.push(0); };
      var maxK = Math.pow(2, bk) - 1, o = [0, 0, 0, 0];
      var colour = function () {
        var v = []; for (var k = 0; k < n; k++) v.push(dec[4 + 2 * k] + read(bk) / maxK * (dec[5 + 2 * k] - dec[4 + 2 * k]));
        toCmykBytes(cs, v, o); for (var c = 0; c < 4; c++) put(Math.round(o[c] / 255 * maxK), bk);
        rep.ink = Math.max(rep.ink, Math.round((o[0] + o[1] + o[2] + o[3]) / 2.55));
      };
      var point = function () { put(read(bc), bc); put(read(bc), bc); };
      while (pos + (bf + 2 * bc + n * bk) <= bits) {
        if (type === 4 || type === 5) { if (bf) put(read(bf), bf); point(); colour(); }
        else {
          var flag = read(bf); put(flag, bf);
          var pts = type === 6 ? (flag ? 8 : 12) : (flag ? 12 : 16), cols = flag ? 2 : 4;
          if (pos + pts * 2 * bc + cols * n * bk > bits) break;
          for (var q = 0; q < pts; q++) point();
          for (var c2 = 0; c2 < cols; c2++) colour();
        }
        align();
      }
      var bytes = new Uint8Array(outBits.length / 8);
      for (var b = 0; b < bytes.length; b++) { var v = 0; for (var q2 = 0; q2 < 8; q2++) v = v * 2 + outBits[b * 8 + q2]; bytes[b] = v; }
      C.streams.replace(doc, ref, sh, bytes, { Decode: doc.context.obj(dec.slice(0, 4).concat([0, 1, 0, 1, 0, 1, 0, 1])), ColorSpace: N('DeviceCMYK'), Background: null });
      return true;
    }
    var donePat = new Set();
    function convertPattern(ref, res) {
      if (!ref) return; var key = ref.toString(); if (donePat.has(key)) return; donePat.add(key);
      var pt = doc.context.lookup(ref), d = pt.dict || pt, type = d.get(N('PatternType')).asNumber();
      if (type === 2) { convertShading(d.get(N('Shading'))); return; }
      if (type === 1) {                                         // tiling pattern: its own content stream
        var pres = doc.context.lookup(d.get(N('Resources'))) || res;
        var paint = d.get(N('PaintType')).asNumber();
        if (paint === 1) convertContent(ref, pres);
      }
    }

    /* Inline images (BI ... ID ... EI): RGB 8-bit, uncompressed or Flate */
    function convertInline(o, data, edits, res) {
      rep.inlineImages++;
      var dict = {}; for (var i = 0; i + 1 < o.dict.length; i += 2) dict[o.dict[i].replace(/^\//, '')] = o.dict[i + 1];
      var cs = dict.CS || dict.ColorSpace, f = dict.F || dict.Filter, bpc = +(dict.BPC || dict.BitsPerComponent || 8), src = null;
      if (cs && /^\//.test(cs) && !/^\/(RGB|DeviceRGB|G|DeviceGray|CMYK|DeviceCMYK|I|Indexed)$/.test(cs)) {   // a name from the page's colour spaces
        var named = lookupRes(doc, res, 'ColorSpace', cs.slice(1)), k = named ? classify(doc, named) : { kind: 'unknown' };
        if (k.kind === 'gray' || k.kind === 'cmyk') return false;
        if (k.kind === 'indexed') { convertIndexed(k); return false; }
        if (k.kind === 'spot') { convertSpotAlternate(k); return false; }
        if (k.kind !== 'rgb') { unsup('Inline images in colour space ' + cs); return false; }
        src = k.src || null; cs = '/RGB';
      }
      if (!cs || !/^\/(RGB|DeviceRGB)$/.test(cs)) { if (cs && !/^\/(G|DeviceGray|CMYK|DeviceCMYK)$/.test(cs)) unsup('Inline images in colour space ' + cs); return false; }
      var FULL = { AHx: 'ASCIIHexDecode', A85: 'ASCII85Decode', LZW: 'LZWDecode', Fl: 'FlateDecode', RL: 'RunLengthDecode' };
      var chain = f ? (f.charAt(0) === '[' ? f.replace(/[\[\]]/g, ' ').trim().split(/\s+/) : [f]).map(function (x) { x = x.replace(/^\//, ''); return FULL[x] || x; }) : [];
      var known = ['ASCIIHexDecode', 'ASCII85Decode', 'LZWDecode', 'FlateDecode', 'RunLengthDecode'];
      if (bpc !== 8 || chain.some(function (x) { return known.indexOf(x) < 0; }) || dict.DP || dict.DecodeParms) { unsup('Compressed inline RGB images'); return false; }
      var raw = data.subarray(o.dataStart, o.dataEnd);
      if (chain.length) raw = lib.decodePDFRawStream(lib.PDFRawStream.of(doc.context.obj({ Filter: chain.map(function (x) { return N(x); }) }), raw)).decode();
      if (raw.length < (+(dict.W || dict.Width)) * (+(dict.H || dict.Height)) * 3) { unsup('Inline image with missing data'); return false; }
      if (src) raw = toSrgbPixels(src, raw);
      var conv = C.convertPixels(p, raw, 3).data;
      rep.ink = Math.max(rep.ink, C.peakInk(conv));
      var parts = o.dict.slice(), out = [];
      for (var k = 0; k + 1 < parts.length; k += 2) {
        var key = parts[k];
        if (key === '/CS' || key === '/ColorSpace') out.push(key, '/CMYK');
        else if (key === '/F' || key === '/Filter') continue;
        else out.push(key, parts[k + 1]);
      }
      var hex = Array.prototype.map.call(conv, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      edits.push({ start: o.start, end: o.end, text: 'BI ' + out.join(' ') + ' /F /AHx ID ' + hex + '> EI' }); rep.other++;
      return true;
    }

    /* ---- run: pages first (records the colour space each form inherits), then forms, type3 glyphs ---- */
    jobs.forEach(function (j, k) { j.refs.forEach(function (r) { convertContent(r, j.res); }); progress('pages', k + 1, jobs.length); });
    var guard = 0;
    while (formState.size && guard++ < 10000) {
      var it = formState.entries().next().value, key = it[0], st = it[1]; formState.delete(key);
      if (seenForms.has(key)) continue; seenForms.add(key);
      var fo = doc.context.lookup(st.ref);
      if (!fo || maskGroups.has(key)) continue;
      var fres = doc.context.lookup(fo.dict.get(N('Resources'))) || st.parentRes;
      var grp = doc.context.lookup(fo.dict.get(N('Group'))); if (grp) fixGroup(grp);
      convertContent(st.ref, fres, Object.assign({ inherited: true }, st.fill), Object.assign({ inherited: true }, st.stroke));
    }
    // forms never reached by Do from pages (annotation appearances, patterns' forms): convert with gray initial state
    doc.context.enumerateIndirectObjects().forEach(function (pair) {
      var ref = pair[0], o = pair[1], key = ref.toString();
      if (!(o && o.dict) || seenForms.has(key) || maskGroups.has(key)) return;
      var st = o.dict.get(N('Subtype'));
      if (st && st.asString() === '/Form') {
        seenForms.add(key);
        var g2 = doc.context.lookup(o.dict.get(N('Group'))); if (g2) fixGroup(g2);
        convertContent(ref, doc.context.lookup(o.dict.get(N('Resources'))), { kind: 'gray', n: 1, inherited: true }, { kind: 'gray', n: 1, inherited: true });
      }
      var fontCp = o instanceof lib.PDFDict && o.get(N('CharProcs'));
      if (fontCp) {
        var fres2 = doc.context.lookup(o.get(N('Resources')));
        doc.context.lookup(fontCp).entries().forEach(function (kv) { convertContent(kv[1], fres2, { kind: 'gray', n: 1, inherited: true }, { kind: 'gray', n: 1, inherited: true }); });
      }
    });

    // soft-mask groups: an RGB luminosity group becomes the equivalent grey group (alpha masks need no colour at all)
    doc.context.enumerateIndirectObjects().forEach(function (pair) {
      var o = pair[1]; if (!(o && o.dict) || !maskGroups.has(pair[0].toString())) return;
      var grp = doc.context.lookup(o.dict.get(N('Group'))), k = grp && grp.get(N('CS')) ? classify(doc, grp.get(N('CS'))) : null;
      convertMask(pair[0], doc.context.lookup(o.dict.get(N('Resources'))));
      if (k && k.kind === 'rgb') grp.set(N('CS'), N('DeviceGray'));
    });
    doc.context.enumerateIndirectObjects().forEach(function (pair) {   // backdrop colours of luminosity masks follow the group
      var g = pair[1]; if (!(g instanceof lib.PDFDict)) return;
      var sm = doc.context.lookup(g.get(N('SMask'))); if (!(sm instanceof lib.PDFDict)) return;
      var bc = doc.context.lookup(sm.get(N('BC'))), G = doc.context.lookup(sm.get(N('G')));
      var gcs = G && G.dict && doc.context.lookup(G.dict.get(N('Group')));
      if (bc instanceof lib.PDFArray && bc.size() === 3 && gcs && gcs.get(N('CS')) && gcs.get(N('CS')).toString() === '/DeviceGray') {
        var b = bc.asArray().map(function (x) { return x.asNumber(); }); sm.set(N('BC'), doc.context.obj([0.3 * b[0] + 0.59 * b[1] + 0.11 * b[2]]));
      }
    });

    /* ---- images ---- */
    var imgs = [];
    doc.context.enumerateIndirectObjects().forEach(function (pair) {
      var o = pair[1];
      if (o && o.dict && o.dict.get(N('Subtype')) && o.dict.get(N('Subtype')).asString() === '/Image') imgs.push(pair);
    });
    for (var ii = 0; ii < imgs.length; ii++) {
      await convertImage(imgs[ii][0], imgs[ii][1]);
      progress('images', ii + 1, imgs.length);
      if (ii % 2 === 1) await new Promise(function (r) { setTimeout(r, 0); });
    }
    async function convertImage(ref, o) {
      var d = o.dict;
      if (d.get(N('ImageMask')) && d.get(N('ImageMask')).toString() === 'true') return;
      var csObj = d.get(N('ColorSpace')); if (!csObj) { if (String(d.get(N('Filter'))).includes('JPXDecode')) unsup('JPEG 2000 image with embedded colour'); return; }
      var cs = classify(doc, csObj);
      if (cs.kind === 'indexed') { convertIndexed(cs); return; }
      if (cs.kind === 'cmyk') {
        try {
          const width=d.lookup(N('Width')).asNumber(), height=d.lookup(N('Height')).asNumber();
          if (d.lookup(N('BitsPerComponent'))?.asNumber()!==8 || width*height>32000000) throw Error();
          let data=C.streams.decode(o);
          if (data.codec==='/DCTDecode') {
            const jpg=new globalThis.PdfjsJpegImage();
            jpg.parse(data);
            if(jpg.numComponents!==4) throw Error();
            data=jpg.getData({width,height,forceRGB:false,isSourcePDF:true});
          }
          if (data.codec || data.length!==width*height*4) throw Error();
          const decode=d.lookup(N('Decode'))?.asArray().map(n=>n.asNumber());
          if (decode) {
            if(decode.length!==8) throw Error();
            data=Uint8Array.from(data,(v,i)=>{
              const k=(i%4)*2;
              return Math.max(0,Math.min(255,Math.round((255-v)*decode[k]+v*decode[k+1])));
            });
          }
          rep.ink=Math.max(rep.ink,C.peakInk(data));
        } catch { rep.inkPartial=true; }
        return;
      }
      if (cs.kind !== 'rgb' && cs.kind !== 'lab') return;
      var w = d.get(N('Width')).asNumber(), h = d.get(N('Height')).asNumber(), bpc = d.get(N('BitsPerComponent')) ? d.get(N('BitsPerComponent')).asNumber() : 8;
      var raw = C.streams.decode(o), px, wasJpeg = false;
      if (raw.codec === '/DCTDecode') { px = C.jpeg.decode(raw, w, h); wasJpeg = true; }
      else if (raw.codec) { unsup('Images compressed as ' + raw.codec.slice(1)); return; }
      else px = unpack(raw, w, h, bpc);
      if (!px) { unsup(bpc + '-bit RGB images'); return; }
      var dec = d.get(N('Decode'));
      if (cs.kind === 'lab') {
        const ranges = dec ? doc.context.lookup(dec).asArray().map(x=>x.asNumber()) : [0,100,...cs.range];
        const component = (v,k)=>ranges[k]+v*(ranges[k+1]-ranges[k])/255;
        for (let j=0;j<px.length;j+=3) {
          const rgb = C.labToSrgb(component(px[j],0),component(px[j+1],2),component(px[j+2],4));
          for (let k=0;k<3;k++) px[j+k]=Math.max(0,Math.min(255,Math.round(rgb[k])));
        }
      } else if (dec) { var dv = doc.context.lookup(dec).asArray().map(function (x) { return x.asNumber(); }); if (dv.join() === '1,0,1,0,1,0') for (var q = 0; q < px.length; q++) px[q] = 255 - px[q]; }
      if (d.get(N('Mask')) && doc.context.lookup(d.get(N('Mask'))) instanceof lib.PDFArray) { d.delete(N('Mask')); warn('A colour-key transparency on an image was removed (it only works in RGB).', 'lostTransparency'); }
      if (cs.src) px = toSrgbPixels(cs.src, px);
      var res = C.convertPixels(p, px, 3);
      rep.ink = Math.max(rep.ink, C.peakInk(res.data));
      if (res.grey) rep.greyImages++;
      var extra = { ColorSpace: N('DeviceCMYK'), BitsPerComponent: doc.context.obj(8), Decode: null };
      if (wasJpeg && w * h > 2000000 && C.jpeg.encodeCmyk) {
        var jpg = C.jpeg.encodeCmyk(res.data, w, h, 95);
        var nd = d.clone(doc.context);
        ['Length', 'Filter', 'DecodeParms', 'Decode', 'DL'].forEach(function (k) { nd.delete(N(k)); });
        nd.set(N('ColorSpace'), N('DeviceCMYK')); nd.set(N('BitsPerComponent'), doc.context.obj(8)); nd.set(N('Filter'), N('DCTDecode'));
        doc.context.assign(ref, lib.PDFRawStream.of(nd, jpg));
        rep.jpegImages++;
      } else {
        C.streams.replace(doc, ref, o, res.data, extra);
      }
      rep.images++;
    }
    function toSrgbPixels(src, px) {          // fast: 3D table of the profile -> sRGB mapping, trilinear
      var N3 = 33, T = new Float32Array(N3 * N3 * N3 * 3), o = [0, 0, 0], q = 0;
      for (var r = 0; r < N3; r++) for (var g = 0; g < N3; g++) for (var b = 0; b < N3; b++) { src.toSrgb(r * 255 / 32, g * 255 / 32, b * 255 / 32, o); T[q++] = o[0]; T[q++] = o[1]; T[q++] = o[2]; }
      var out = new Uint8Array(px.length), s = 32 / 255;
      for (var i = 0; i < px.length; i += 3) {
        var fr = px[i] * s, fg = px[i + 1] * s, fb = px[i + 2] * s, x = Math.min(fr | 0, 31), y = Math.min(fg | 0, 31), z = Math.min(fb | 0, 31), dx = fr - x, dy = fg - y, dz = fb - z;
        for (var ch = 0; ch < 3; ch++) {
          var a = ((x * N3 + y) * N3 + z) * 3 + ch, NX = N3 * N3 * 3, NY = N3 * 3;
          var c0 = T[a] * (1 - dz) + T[a + 3] * dz, c1 = T[a + NY] * (1 - dz) + T[a + NY + 3] * dz, c2 = T[a + NX] * (1 - dz) + T[a + NX + 3] * dz, c3 = T[a + NX + NY] * (1 - dz) + T[a + NX + NY + 3] * dz;
          out[i + ch] = (c0 * (1 - dy) + c1 * dy) * (1 - dx) + (c2 * (1 - dy) + c3 * dy) * dx + 0.5;
        }
      }
      return out;
    }
    function unpack(raw, w, h, bpc) {
      var n = w * h * 3;
      if (bpc === 8) return raw.length >= n ? raw.subarray(0, n) : null;
      if (bpc === 16) { var o = new Uint8Array(n); for (var i = 0; i < n; i++) o[i] = raw[2 * i]; return o; }
      if (bpc === 1 || bpc === 2 || bpc === 4) {
        var row = Math.ceil(w * 3 * bpc / 8), out = new Uint8Array(n), max = (1 << bpc) - 1;
        for (var y = 0; y < h; y++) for (var x = 0; x < w * 3; x++) {
          var bit = x * bpc, byte = raw[y * row + (bit >> 3)], v = (byte >> (8 - bpc - (bit & 7))) & max;
          out[y * w * 3 + x] = Math.round(v * 255 / max);
        }
        return out;
      }
      return null;
    }

    /* ---- annotation colours (border, interior, widget background): RGB arrays become CMYK arrays ---- */
    doc.getPages().forEach(function (page) {
      var annots = doc.context.lookup(page.node.get(N('Annots'))); if (!(annots instanceof lib.PDFArray)) return;
      annots.asArray().forEach(function (ar) {
        var an = doc.context.lookup(ar); if (!(an instanceof lib.PDFDict)) return;
        var fix = function (dict, key) {
          var v = doc.context.lookup(dict.get(N(key)));
          if (!(v instanceof lib.PDFArray) || v.size() !== 3) return;
          var c = v.asArray().map(function (x) { return x.asNumber() * 255; }), fc = C.flatColour(p, c[0], c[1], c[2], 'text');
          dict.set(N(key), doc.context.obj(fc.cmyk)); rep.colours++;
        };
        fix(an, 'C'); fix(an, 'IC');
        var mk = doc.context.lookup(an.get(N('MK'))); if (mk instanceof lib.PDFDict) { fix(mk, 'BG'); fix(mk, 'BC'); }
      });
    });

    /* ---- output intent ---- */
    C.outputIntent(doc,p);
    progress('saving', 0, 1);
    rep.pruned = C.pruneUnused(doc);
    rep.audit = C.auditPdf(doc, maskGroups);
    var au = rep.audit;
    if (au.rgbDrawn) unsup(au.rgbDrawn + ' RGB colour setting(s) are still RGB');
    if (au.rgbSpaces) unsup(au.rgbSpaces + ' RGB colour space selection(s) are still RGB');
    if (au.rgbImages) unsup(au.rgbImages + ' image(s) are still RGB');
    if (au.rgbShadings) unsup(au.rgbShadings + ' gradient(s) are still RGB');
    if (au.rgbInline) unsup(au.rgbInline + ' small inline image(s) are still RGB');
    if (au.rgbAnnots) unsup(au.rgbAnnots + ' annotation colour(s) are still RGB');
    rep.clean = au.total === 0 && rep.unsupported.length === 0;
    C._warn = null;
    var out = await doc.save({ useObjectStreams: false, addDefaultPage: false });
    return { bytes: out, report: rep };
  };

  /* Remove graphics states nobody uses any more (e.g. soft masks replaced by clipping paths), then delete
   * every object no longer reachable from the document. Leaves no orphaned RGB objects for preflight to flag. */
  C.pruneUnused = function (doc) {
    var lib = L(), used = new Map(), usedCs = new Map();   // resources dict -> names used by streams that use it
    function note(res, name) { if (!res) return; if (!used.has(res)) used.set(res, new Set()); used.get(res).add(name); }
    function noteCs(res, name) { if (!res) return; if (!usedCs.has(res)) usedCs.set(res, new Set()); usedCs.get(res).add(name); }
    function visit(ref, res) {
      var o = doc.context.lookup(ref); if (!o || !o.dict) return;
      if (res && !used.has(res)) used.set(res, new Set());
      if (res && !usedCs.has(res)) usedCs.set(res, new Set());
      C.content.tokenize(C.streams.decode(o)).forEach(function (op) {
        if (op.op === 'gs' && op.args[0]) note(res, op.args[0].v);
        if ((op.op === 'cs' || op.op === 'CS') && op.args[0]) noteCs(res, op.args[0].v);
        if (op.op === 'BI') op.dict.forEach(function (t) { if (t.charAt(0) === '/') noteCs(res, t.slice(1)); });
      });
    }
    function pageRes(pg) { var node = pg.node; while (node) { var r = node.get(N('Resources')); if (r) return doc.context.lookup(r); var par = node.get(N('Parent')); node = par ? doc.context.lookup(par) : null; } return null; }
    doc.getPages().forEach(function (pg) { var res = pageRes(pg), c = pg.node.get(N('Contents')); if (!c) return; var cc = doc.context.lookup(c); (cc instanceof lib.PDFArray ? cc.asArray() : [c]).forEach(function (r) { visit(r, res); }); });
    doc.context.enumerateIndirectObjects().forEach(function (pair) {
      var o = pair[1]; if (!(o && o.dict)) return;
      var st = o.dict.get(N('Subtype')), pt = o.dict.get(N('PatternType'));
      if ((st && st.asString() === '/Form') || (pt && pt.asNumber() === 1)) visit(pair[0], doc.context.lookup(o.dict.get(N('Resources'))));
    });
    var removedGs = 0;
    used.forEach(function (names, res) {
      var egs = doc.context.lookup(res.get(N('ExtGState'))); if (!egs) return;
      egs.keys().forEach(function (k) {
        var g = doc.context.lookup(egs.get(k));
        if (!names.has(k.asString().slice(1)) && g && g.get && g.get(N('SMask')) instanceof lib.PDFRef || (!names.has(k.asString().slice(1)) && g && g.get && doc.context.lookup(g.get(N('SMask'))) instanceof lib.PDFDict)) { egs.delete(k); removedGs++; }
      });
    });
    // RGB / Lab colour spaces that are declared but no longer selected by any content stream
    var removedCs = 0;
    usedCs.forEach(function (names, res) {
      var csd = doc.context.lookup(res.get(N('ColorSpace'))); if (!csd) return;
      csd.keys().forEach(function (k) {
        var kind = classify(doc, csd.get(k)).kind;
        if ((kind === 'rgb' || kind === 'lab') && !names.has(k.asString().slice(1))) { csd.delete(k); removedCs++; }
      });
    });
    // garbage-collect unreachable objects
    var seen = new Set(), stack = [doc.context.trailerInfo.Root, doc.context.trailerInfo.Info, doc.context.trailerInfo.Encrypt].filter(Boolean);
    while (stack.length) {
      var x = stack.pop();
      if (x instanceof lib.PDFRef) { var key = x.toString(); if (seen.has(key)) continue; seen.add(key); x = doc.context.lookup(x); }
      if (!x) continue;
      if (x instanceof lib.PDFArray) x.asArray().forEach(function (v) { stack.push(v); });
      else if (x instanceof lib.PDFDict) x.values().forEach(function (v) { stack.push(v); });
      else if (x.dict) x.dict.values().forEach(function (v) { stack.push(v); });
    }
    var removed = 0;
    doc.context.enumerateIndirectObjects().forEach(function (pair) { if (!seen.has(pair[0].toString())) { doc.context.delete(pair[0]); removed++; } });
    return { graphicsStates: removedGs, colourSpaces: removedCs, objects: removed };
  };

  /* Audit: is anything RGB (or Lab) still drawn? Stateful: tracks the colour space selected in each content
   * stream. Mask groups are excluded (they define transparency, not ink). Returns counts per kind. */
  C.auditPdf = function (doc, maskGroups) {
    var lib = L(), a = { rgbDrawn: 0, rgbImages: 0, rgbShadings: 0, rgbInline: 0, rgbSpaces: 0 };
    var isRgb = function (k) { return k.kind === 'rgb' || k.kind === 'lab' || (k.kind === 'indexed' && k.base && (k.base.kind === 'rgb' || k.base.kind === 'lab')); };
    var spotRgb = function (k) { return k.kind === 'spot' && k.alt && (k.alt.kind === 'rgb' || k.alt.kind === 'lab'); };
    a.rgbAnnots = 0;
    // every dictionary, also ones written inline (Figma puts shadings directly inside patterns); mask groups excluded
    var seenDict = new Set(), stack = [];
    doc.context.enumerateIndirectObjects().forEach(function (pair) { if (!(maskGroups && maskGroups.has(pair[0].toString()))) stack.push(pair[1]); });
    while (stack.length) {
      var o = stack.pop(), d = o && (o.dict || (o instanceof lib.PDFDict ? o : null));
      if (o instanceof lib.PDFArray) { o.asArray().forEach(function (v) { if (!(v instanceof lib.PDFRef)) stack.push(v); }); continue; }
      if (!d || seenDict.has(d)) continue; seenDict.add(d);
      var st = d.get(N('Subtype')), csv = d.get(N('ColorSpace'));
      if (st && st.asString() === '/Image' && !d.get(N('ImageMask')) && csv) { var ik = classify(doc, csv); if (isRgb(ik) || spotRgb(ik)) a.rgbImages++; }
      if (d.get(N('ShadingType')) && csv) { var sk = classify(doc, csv); if (isRgb(sk) || spotRgb(sk)) a.rgbShadings++; }
      if (d.get(N('Type')) && d.get(N('Type')).asString() === '/Annot' || d.get(N('Rect')) && d.get(N('Subtype'))) {
        ['C', 'IC'].forEach(function (k) { var v = doc.context.lookup(d.get(N(k))); if (v instanceof lib.PDFArray && v.size() === 3) a.rgbAnnots++; });
      }
      if (st && st.asString() === '/Form' && maskGroups) continue;
      d.values().forEach(function (v) { if (!(v instanceof lib.PDFRef)) stack.push(v); });
    }
    function scan(ref, res) {
      var o = doc.context.lookup(ref); if (!o || !o.dict) return;
      var cur = { f: null, s: null }, stack = [];
      C.content.tokenize(C.streams.decode(o)).forEach(function (op) {
        var n = op.args.filter(function (t) { return t.t === 'num'; }).length;
        switch (op.op) {
          case 'q': stack.push([cur.f, cur.s]); break;
          case 'Q': if (stack.length) { var x = stack.pop(); cur.f = x[0]; cur.s = x[1]; } break;
          case 'rg': case 'RG': a.rgbDrawn++; break;
          case 'cs': case 'CS': {
            var nm = op.args[0] && op.args[0].v, k = /^Device(RGB|CMYK|Gray)$|^Pattern$/.test(nm) ? classify(doc, N(nm)) : classify(doc, lookupRes(doc, res, 'ColorSpace', nm) || N(nm));
            if (isRgb(k) || spotRgb(k)) { a.rgbSpaces++; }
            if (op.op === 'cs') cur.f = k; else cur.s = k;
            break;
          }
          case 'sc': case 'scn': case 'SC': case 'SCN': {
            var c = (op.op === 'sc' || op.op === 'scn') ? cur.f : cur.s;
            // after conversion nothing emits 3-component colours; only 3-ink spot (DeviceN) spaces are legitimate
            if (n === 3 && !(c && c.kind === 'spot')) a.rgbDrawn++;
            break;
          }
          case 'BI': {
            var dct = op.dict.join(' '), mcs = dct.match(/\/(?:CS|ColorSpace)\s*\/([^\s\/\[\]<>()]+)/);
            if (mcs && (/^(RGB|DeviceRGB)$/.test(mcs[1]) || (!/^(G|DeviceGray|CMYK|DeviceCMYK|I|Indexed)$/.test(mcs[1]) && isRgb(classify(doc, lookupRes(doc, res, 'ColorSpace', mcs[1]) || N(mcs[1])))))) a.rgbInline++;
            break;
          }
        }
      });
    }
    var pages = new Set();
    doc.getPages().forEach(function (pg) {
      var node = pg.node, res; while (node && !res) { res = node.get(N('Resources')); var par = node.get(N('Parent')); node = res ? node : (par ? doc.context.lookup(par) : null); }
      res = res ? doc.context.lookup(res) : null;
      var c = pg.node.get(N('Contents')); if (!c) return;
      var cc = doc.context.lookup(c);
      (cc instanceof lib.PDFArray ? cc.asArray() : [c]).forEach(function (r) { pages.add(r.toString()); scan(r, res); });
    });
    doc.context.enumerateIndirectObjects().forEach(function (pair) {
      var ref = pair[0], o = pair[1], key = ref.toString();
      if (!(o && o.dict) || pages.has(key) || (maskGroups && maskGroups.has(key))) return;
      var st = o.dict.get(N('Subtype')), pt = o.dict.get(N('PatternType'));
      if ((st && st.asString() === '/Form') || (pt && pt.asNumber() === 1)) scan(ref, doc.context.lookup(o.dict.get(N('Resources'))));
    });
    a.total = a.rgbDrawn + a.rgbImages + a.rgbShadings + a.rgbInline + a.rgbSpaces + a.rgbAnnots;
    return a;
  };
})(CMYK);
