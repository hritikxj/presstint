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
      if (fam === '/CalRGB') return { kind: 'rgb', n: 3 };
      if (fam === '/CalGray') return { kind: 'gray', n: 1 };
      if (fam === '/Lab') return { kind: 'lab', n: 3, range: rangeOf(doc, cs) };
      if (fam === '/Indexed' || fam === '/I') return { kind: 'indexed', n: 1, base: classify(doc, cs.get(1)), arr: cs };
      if (fam === '/Pattern') return { kind: 'pattern', n: 0, base: cs.size() > 1 ? classify(doc, cs.get(1)) : null };
      if (fam === '/Separation') return { kind: 'spot', n: 1, alt: classify(doc, cs.get(2)) };
      if (fam === '/DeviceN') return { kind: 'spot', n: doc.context.lookup(cs.get(1)).size(), alt: classify(doc, cs.get(2)) };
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
                lumMasksKept: 0, groups: 0, shadings: 0, inlineImages: 0, spotsKept: 0, warnings: [], unsupported: [] };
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
            if (cs.kind === 'spot') { rep.spotsKept++; warn('Spot colours (Pantone etc.) were kept as spot colours.'); }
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
              if (numArgs.length === 3 && cur.base && cur.base.kind === 'rgb') unsup('Uncoloured patterns with RGB colours');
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
          case 'BI': { if (convertInline(o, data, edits)) changed = true; break; }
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
      if (doneIndexed.has(key)) return; doneIndexed.add(key);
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

    /* Shadings (gradients): convert function outputs / colour stops to CMYK */
    var doneSh = new Set();
    function convertShading(ref) {
      var sh = doc.context.lookup(ref); if (!sh) return;
      var key = ref.toString(); if (doneSh.has(key)) return; doneSh.add(key);
      var d = sh.dict || sh, cs = classify(doc, d.get(N('ColorSpace')));
      if (cs.kind !== 'rgb') { if (cs.kind === 'lab' || cs.kind === 'indexed') unsup('Gradients in ' + cs.kind + ' colour'); return; }
      var type = d.get(N('ShadingType')).asNumber();
      if (type >= 4) { unsup('Mesh gradients (shading type ' + type + ')'); return; }
      var fn = d.get(N('Function'));
      if (!fn) { unsup('Gradient without function'); return; }
      var nf = convertFunction(fn, cs.src);
      if (!nf) { unsup('Gradient function type not supported'); return; }
      d.set(N('ColorSpace'), N('DeviceCMYK')); d.set(N('Function'), nf);
      if (d.get(N('Background'))) d.delete(N('Background'));
      rep.shadings++;
    }
    // returns a new function ref/dict producing CMYK, approximated by sampling (type 0, 64 samples)
    function convertFunction(fn, srcProf) {
      var f = doc.context.lookup(fn);
      var channels = f instanceof lib.PDFArray ? f.asArray().map(x=>doc.context.lookup(x)) : null;
      if (channels && channels.length !== 3) return null;
      var first = channels ? channels[0] : f, fd = first.dict || first;
      var dom = doc.context.lookup(fd.get(N('Domain'))).asArray().map(function (x) { return x.asNumber(); });
      if (dom.length !== 2) return null;
      var evalRgb;
      if (channels) {
        const evaluators = channels.map(fn=>makeEval(fn,1));
        if (evaluators.some(x=>!x)) return null;
        evalRgb = t=>evaluators.map(fn=>fn(t)[0]);
      } else evalRgb = makeEval(f);
      if (!evalRgb) return null;
      var S = 64, samples = new Uint8Array(S * 4), o = [0, 0, 0, 0];
      for (var i = 0; i < S; i++) {
        var t = dom[0] + (dom[1] - dom[0]) * i / (S - 1), rgb = evalRgb(t).map(function (v) { return Math.max(0, Math.min(1, v)) * 255; });
        if (srcProf) rgb = srcProf.toSrgb(rgb[0], rgb[1], rgb[2]);
        if (C.isNeutral(rgb[0], rgb[1], rgb[2])) { var v = Math.round((rgb[0] + rgb[1] + rgb[2]) / 3) * 4; samples.set(p.grey.subarray(v, v + 4), i * 4); }
        else { C.rgbToCmyk(p, rgb[0], rgb[1], rgb[2], o); for (var k = 0; k < 4; k++) samples[i * 4 + k] = o[k] + .5; }
      }
      rep.ink = Math.max(rep.ink,C.peakInk(samples));
      var st = doc.context.flateStream(samples, {
        FunctionType: 0, Domain: dom, Range: [0, 1, 0, 1, 0, 1, 0, 1], Size: [S], BitsPerSample: 8, Order: 1 });
      return doc.context.register(st);
    }
    function makeEval(f, count=3) {
      var fd = f.dict || f, type = fd.get(N('FunctionType')).asNumber();
      var arr = function (k, d) { var v = fd.get(N(k)); return v ? doc.context.lookup(v).asArray().map(function (x) { return x.asNumber(); }) : d; };
      if (type === 2) {
        var c0 = arr('C0', [0]), c1 = arr('C1', [1]), ex = fd.get(N('N')).asNumber();
        if (c0.length !== count || c1.length !== count) return null;
        return function (t) { var tt = Math.pow(Math.max(0, t), ex); return c0.map(function (_,k) { return c0[k] + tt * (c1[k] - c0[k]); }); };
      }
      if (type === 3) {
        var fnsArr = doc.context.lookup(fd.get(N('Functions'))).asArray().map(function (r) { return makeEval(doc.context.lookup(r),count); });
        if (fnsArr.some(function (x) { return !x; })) return null;
        var dom = arr('Domain'), bounds = arr('Bounds', []), enc = arr('Encode');
        return function (t) {
          var k = 0; while (k < bounds.length && t >= bounds[k]) k++;
          var lo = k ? bounds[k - 1] : dom[0], hi = k < bounds.length ? bounds[k] : dom[1];
          var e0 = enc[2 * k], e1 = enc[2 * k + 1], u = hi > lo ? e0 + (t - lo) * (e1 - e0) / (hi - lo) : e0;
          return fnsArr[k](u);
        };
      }
      if (type === 0) {
        var size = arr('Size'), bps = fd.get(N('BitsPerSample')).asNumber(), rng = arr('Range'), en = arr('Encode', [0, size[0] - 1]), dc = arr('Decode', rng);
        if (size.length !== 1 || rng.length !== count*2 || bps !== 8) return null;
        var data = C.streams.decode(f), d0 = arr('Domain');
        return function (t) {
          var e = en[0] + (t - d0[0]) * (en[1] - en[0]) / (d0[1] - d0[0]); e = Math.max(0, Math.min(size[0] - 1, e));
          var i0 = Math.floor(e), i1 = Math.min(size[0] - 1, i0 + 1), fr = e - i0;
          return Array.from({length:count},function (_,k) { var v = (data[i0 * count + k] * (1 - fr) + data[i1 * count + k] * fr) / 255; return dc[2 * k] + v * (dc[2 * k + 1] - dc[2 * k]); });
        };
      }
      return null;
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
    function convertInline(o, data, edits) {
      rep.inlineImages++;
      var dict = {}; for (var i = 0; i + 1 < o.dict.length; i += 2) dict[o.dict[i].replace(/^\//, '')] = o.dict[i + 1];
      var cs = dict.CS || dict.ColorSpace, f = dict.F || dict.Filter, bpc = +(dict.BPC || dict.BitsPerComponent || 8);
      if (!cs || !/^\/(RGB|DeviceRGB)$/.test(cs)) { if (cs && !/^\/(G|DeviceGray|CMYK|DeviceCMYK)$/.test(cs)) unsup('Inline images in colour space ' + cs); return false; }
      if (bpc !== 8 || (f && !/^\/(Fl|FlateDecode)$/.test(f)) || dict.DP || dict.DecodeParms) { unsup('Compressed inline RGB images'); return false; }
      var raw = data.subarray(o.dataStart, o.dataEnd);
      if (f) raw = globalThis.pako ? globalThis.pako.inflate(raw) : lib.decodePDFRawStream(lib.PDFRawStream.of(doc.context.obj({ Filter: 'FlateDecode' }), raw)).decode();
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
      edits.push({ start: o.start, end: o.end, text: 'BI ' + out.join(' ') + ' /F /AHx ID ' + hex + '> EI' });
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

    /* ---- output intent ---- */
    C.outputIntent(doc,p);
    progress('saving', 0, 1);
    rep.pruned = C.pruneUnused(doc);
    rep.audit = C.auditPdf(doc);
    var au = rep.audit;
    if (au.rgbDrawn) unsup(au.rgbDrawn + ' RGB colour setting(s) are still RGB');
    if (au.rgbSpaces) unsup(au.rgbSpaces + ' RGB colour space selection(s) are still RGB');
    if (au.rgbImages) unsup(au.rgbImages + ' image(s) are still RGB');
    if (au.rgbShadings) unsup(au.rgbShadings + ' gradient(s) are still RGB');
    if (au.rgbInline) unsup(au.rgbInline + ' small inline image(s) are still RGB');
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
    doc.context.enumerateIndirectObjects().forEach(function (pair) {
      var o = pair[1], d = o && (o.dict || (o instanceof lib.PDFDict ? o : null));
      if (!d) return;
      var st = d.get(N('Subtype'));
      if (st && st.asString() === '/Image' && !d.get(N('ImageMask')) && d.get(N('ColorSpace'))) { if (isRgb(classify(doc, d.get(N('ColorSpace'))))) a.rgbImages++; }
      if (d.get(N('ShadingType')) && d.get(N('ColorSpace')) && isRgb(classify(doc, d.get(N('ColorSpace'))))) a.rgbShadings++;
    });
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
            if (isRgb(k)) { a.rgbSpaces++; }
            if (op.op === 'cs') cur.f = k; else cur.s = k;
            break;
          }
          case 'sc': case 'scn': case 'SC': case 'SCN': {
            var c = (op.op === 'sc' || op.op === 'scn') ? cur.f : cur.s;
            // after conversion nothing emits 3-component colours; only 3-ink spot (DeviceN) spaces are legitimate
            if (n === 3 && !(c && c.kind === 'spot')) a.rgbDrawn++;
            break;
          }
          case 'BI': { var dct = op.dict.join(' '); if (/\/(CS|ColorSpace)\s*\/(RGB|DeviceRGB)\b/.test(dct)) a.rgbInline++; break; }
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
    a.total = a.rgbDrawn + a.rgbImages + a.rgbShadings + a.rgbInline + a.rgbSpaces;
    return a;
  };
})(CMYK);
