/* PDF content-stream tokenizer.
 * Produces operations [{op, args:[token], start, end}] with byte offsets into the original stream, so the
 * converter can splice replacements into the original bytes and leave everything else byte-identical.
 * Handles strings (nested, escaped), hex strings, names, arrays, dicts, comments and inline images.
 */
var CMYK = globalThis.CMYK || (globalThis.CMYK = {});
(function (C) {
  'use strict';
  var WS = new Uint8Array(256), DELIM = new Uint8Array(256);
  [0, 9, 10, 12, 13, 32].forEach(function (c) { WS[c] = 1; });
  '()<>[]{}/%'.split('').forEach(function (ch) { DELIM[ch.charCodeAt(0)] = 1; });

  function tokenize(b) {
    var ops = [], args = [], i = 0, n = b.length, opStart = -1, stack = [];
    function push(tok) {
      if (opStart < 0) opStart = tok.start;
      if (stack.length) stack[stack.length - 1].items.push(tok); else args.push(tok);
    }
    while (i < n) {
      var c = b[i];
      if (WS[c]) { i++; continue; }
      if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; }        // % comment
      var s = i;
      if (c === 40) {                                                                    // ( string )
        var depth = 1; i++;
        while (i < n && depth) { if (b[i] === 92) i += 2; else { if (b[i] === 40) depth++; else if (b[i] === 41) depth--; i++; } }
        push({ t: 'str', start: s, end: i }); continue;
      }
      if (c === 60 && b[i + 1] === 60) { stack.push({ t: 'dict', start: s, items: [] }); i += 2; continue; }
      if (c === 62 && b[i + 1] === 62) { var d = stack.pop(); i += 2; if (d) { d.end = i; push(d); } continue; }
      if (c === 60) { while (i < n && b[i] !== 62) i++; i++; push({ t: 'hex', start: s, end: i }); continue; }
      if (c === 91) { stack.push({ t: 'arr', start: s, items: [] }); i++; continue; }
      if (c === 93) { var a = stack.pop(); i++; if (a) { a.end = i; push(a); } continue; }
      if (c === 47) {                                                                    // /Name
        i++; while (i < n && !WS[b[i]] && !DELIM[b[i]]) i++;
        push({ t: 'name', v: str(b, s + 1, i), start: s, end: i }); continue;
      }
      if (c === 123 || c === 125) { i++; continue; }                                       // { } (type 4 fns only)
      // number or operator keyword
      i++; while (i < n && !WS[b[i]] && !DELIM[b[i]]) i++;
      var w = str(b, s, i);
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) { push({ t: 'num', v: parseFloat(w), start: s, end: i }); continue; }
      if (stack.length) { push({ t: 'kw', v: w, start: s, end: i }); continue; }           // true/false/null inside dict
      if (w === 'true' || w === 'false' || w === 'null') { push({ t: 'kw', v: w, start: s, end: i }); continue; }
      if (w === 'BI') {                                                                   // inline image: BI dict ID data EI
        var bi = { op: 'BI', args: [], start: s, dict: [] };
        var j = i, k;
        // dictionary tokens until ID
        var sub = [];
        while (j < n) {
          while (j < n && WS[b[j]]) j++;
          if (b[j] === 73 && b[j + 1] === 68 && (WS[b[j + 2]] || j + 2 >= n)) { j += 3; break; }
          k = j;
          if (b[j] === 47) { j++; while (j < n && !WS[b[j]] && !DELIM[b[j]]) j++; }
          else if (b[j] === 40) { var dp = 1; j++; while (j < n && dp) { if (b[j] === 92) j += 2; else { if (b[j] === 40) dp++; else if (b[j] === 41) dp--; j++; } } }
          else if (b[j] === 60) { while (j < n && b[j] !== 62) j++; j++; }
          else if (b[j] === 91) { while (j < n && b[j] !== 93) j++; j++; }
          else { j++; while (j < n && !WS[b[j]] && !DELIM[b[j]]) j++; }
          sub.push(str(b, k, j));
        }
        bi.dict = sub; bi.dataStart = j;
        // unfiltered data has a known length: skip it, so bytes that happen to read " EI " inside the pixels don't end it
        var val = function (keys) { for (var q = 0; q + 1 < sub.length; q += 2) if (keys.indexOf(sub[q]) >= 0) return sub[q + 1]; return null; };
        var csv = val(['/CS', '/ColorSpace']), comps = { '/G': 1, '/DeviceGray': 1, '/RGB': 3, '/DeviceRGB': 3, '/CMYK': 4, '/DeviceCMYK': 4, '/I': 1, '/Indexed': 1 }[csv];
        if (val(['/IM', '/ImageMask']) === 'true') comps = 1;
        var bw = +val(['/W', '/Width']), bh = +val(['/H', '/Height']), bpc = val(['/IM', '/ImageMask']) === 'true' ? 1 : +(val(['/BPC', '/BitsPerComponent']) || 8);
        if (!val(['/F', '/Filter']) && comps && bw > 0 && bh > 0 && bpc > 0) {
          var len = Math.ceil(bw * comps * bpc / 8) * bh, e = j + len;
          if (e + 2 < n + 1 && e <= n) { while (e < n && WS[b[e]]) e++; if (b[e] === 69 && b[e + 1] === 73) j = j + len; }
        }
        // data ends at whitespace + EI + whitespace/end
        while (j < n && !(WS[b[j]] && b[j + 1] === 69 && b[j + 2] === 73 && (j + 3 >= n || WS[b[j + 3]] || DELIM[b[j + 3]]))) j++;
        bi.dataEnd = j; i = Math.min(n, j + 3); bi.end = i;
        ops.push(bi); args = []; opStart = -1; continue;
      }
      ops.push({ op: w, args: args, start: opStart < 0 ? s : opStart, end: i });
      args = []; opStart = -1;
    }
    return ops;
  }
  function str(b, s, e) { var r = ''; for (var i = s; i < e; i++) r += String.fromCharCode(b[i]); return r; }

  /* Rebuild a stream from the original bytes, replacing op ranges: edits = [{start, end, text}] sorted. */
  function splice(b, edits) {
    if (!edits.length) return b;
    edits.sort(function (x, y) { return x.start - y.start; });
    var parts = [], pos = 0, total = 0, enc = new TextEncoder();
    edits.forEach(function (e) {
      if (e.start < pos) throw new Error('overlapping edits');
      parts.push(b.subarray(pos, e.start)); parts.push(enc.encode(e.text)); pos = e.end;
    });
    parts.push(b.subarray(pos));
    parts.forEach(function (p) { total += p.length; });
    var out = new Uint8Array(total), o = 0;
    parts.forEach(function (p) { out.set(p, o); o += p.length; });
    return out;
  }
  function fmt(v) { var s = (Math.round(v * 10000) / 10000).toString(); return s.indexOf('e') >= 0 ? v.toFixed(6) : s; }

  C.content = { tokenize: tokenize, splice: splice, fmt: fmt, text: str };
})(CMYK);
