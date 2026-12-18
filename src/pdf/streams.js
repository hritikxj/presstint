/* Stream helpers on top of pdf-lib: decode (incl. PNG/TIFF predictors), replace contents, walk objects. */
var CMYK = globalThis.CMYK || (globalThis.CMYK = {});
(function (C) {
  'use strict';
  function L() { return globalThis.PDFLib; }

  function nameOf(obj) { return obj && obj.constructor && obj.constructor.name === 'PDFName' ? obj.asString() : null; }
  function filters(dict) {
    var f = dict.lookup(L().PDFName.of('Filter'));
    if (!f) return [];
    if (f instanceof L().PDFArray) return f.asArray().map(function (x) { return dict.context.lookup(x).asString(); });
    return [f.asString()];
  }

  /* PNG / TIFF predictor removal for FlateDecode / LZWDecode data. */
  function unpredict(data, parms) {
    if (!parms) return data;
    var get = function (k, d) { var v = parms.get(L().PDFName.of(k)); return v ? v.asNumber() : d; };
    var pred = get('Predictor', 1);
    if (pred === 1) return data;
    var colors = get('Colors', 1), bpc = get('BitsPerComponent', 8), cols = get('Columns', 1);
    var bpp = Math.max(1, Math.ceil(colors * bpc / 8)), row = Math.ceil(colors * bpc * cols / 8);
    if (pred === 2) {                                  // TIFF predictor (8-bit only)
      var out2 = new Uint8Array(data);
      if (bpc !== 8) throw new Error('TIFF predictor with ' + bpc + '-bit data is not supported');
      for (var r = 0; r < out2.length; r += row) for (var x = bpp; x < row; x++) out2[r + x] = (out2[r + x] + out2[r + x - bpp]) & 255;
      return out2;
    }
    var rows = Math.floor(data.length / (row + 1)), out = new Uint8Array(rows * row), prev = new Uint8Array(row);
    for (var y = 0; y < rows; y++) {
      var t = data[y * (row + 1)], src = y * (row + 1) + 1, dst = y * row;
      for (var i = 0; i < row; i++) {
        var a = i >= bpp ? out[dst + i - bpp] : 0, bU = prev[i], c = i >= bpp ? prev[i - bpp] : 0, v = data[src + i];
        if (t === 1) v += a; else if (t === 2) v += bU; else if (t === 3) v += (a + bU) >> 1;
        else if (t === 4) { var pp = a + bU - c, pa = Math.abs(pp - a), pb = Math.abs(pp - bU), pc = Math.abs(pp - c); v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? bU : c); }
        out[dst + i] = v & 255;
      }
      prev = out.subarray(dst, dst + row);
    }
    return out;
  }

  /* Decoded bytes of a stream. Image codecs (DCT/JPX/JBIG2/CCITT) are returned raw with .codec set. */
  function decode(stream) {
    var lib = L(), fl = filters(stream.dict);
    var codec = fl.filter(function (f) { return ['/DCTDecode', '/JPXDecode', '/JBIG2Decode', '/CCITTFaxDecode'].indexOf(f) >= 0; })[0];
    if (codec) {
      if (fl.length > 1) {                                   // e.g. [/FlateDecode /DCTDecode]: strip outer filters
        var tmp = lib.PDFRawStream.of(stream.dict.clone(), stream.contents);
        var arr = lib.PDFArray.withContext(stream.dict.context);
        fl.filter(function (f) { return f !== codec; }).forEach(function (f) { arr.push(lib.PDFName.of(f.slice(1))); });
        tmp.dict.set(lib.PDFName.of('Filter'), arr); tmp.dict.delete(lib.PDFName.of('DecodeParms'));
        var r = lib.decodePDFRawStream(tmp).decode(); r.codec = codec; return r;
      }
      var raw = stream.contents.slice(); raw.codec = codec; return raw;
    }
    if (!fl.length) return stream.contents;
    var data = lib.decodePDFRawStream(stream).decode();
    var parms = stream.dict.lookup(lib.PDFName.of('DecodeParms'));
    if (parms instanceof lib.PDFArray) {               // one entry per filter: the predictor belongs to Flate or LZW
      var at = -1; fl.forEach(function (f, k) { if (f === '/FlateDecode' || f === '/Fl' || f === '/LZWDecode' || f === '/LZW') at = k; });
      parms = at >= 0 && at < parms.size() ? stream.dict.context.lookup(parms.get(at)) : null;
    }
    if (parms && parms instanceof lib.PDFDict) data = unpredict(data, parms);
    return data;
  }

  /* Replace a stream's contents (Flate-compressed), keeping its other dictionary entries. */
  function replace(doc, ref, stream, bytes, extra) {
    var lib = L(), d = stream.dict.clone(doc.context);
    ['Length', 'Filter', 'DecodeParms', 'DL'].forEach(function (k) { d.delete(lib.PDFName.of(k)); });
    if (extra) Object.keys(extra).forEach(function (k) { if (extra[k] === null) d.delete(lib.PDFName.of(k)); else d.set(lib.PDFName.of(k), extra[k]); });
    var ns = doc.context.flateStream(bytes);
    d.entries().forEach(function (kv) { ns.dict.set(kv[0], kv[1]); });
    doc.context.assign(ref, ns);
    return ns;
  }

  function walkStreams(doc) {
    var out = [];
    doc.context.enumerateIndirectObjects().forEach(function (pair) {
      var o = pair[1];
      if (o instanceof L().PDFRawStream || (o && o.dict && o.getContents)) out.push({ ref: pair[0], obj: o });
    });
    return out;
  }

  /* pdf-lib bug workaround: with an indirect /Length it locates 'endstream' and trims trailing CR/LF,
   * which cuts a real byte off compressed data that happens to end in 0x0D/0x0A. Re-read such streams
   * from the original file bytes using the declared length. Returns the number of streams repaired. */
  function repairLengths(doc, fileBytes) {
    var lib = L(), fixes = [], index = null;
    doc.context.enumerateIndirectObjects().forEach(function (pair) {
      var ref = pair[0], o = pair[1];
      if (!(o instanceof lib.PDFRawStream)) return;
      var len = o.dict.get(lib.PDFName.of('Length'));
      if (!(len instanceof lib.PDFRef)) return;
      var n = doc.context.lookup(len);
      if (!n || typeof n.asNumber !== 'function') return;
      if (n.asNumber() !== o.contents.length) fixes.push({ ref: ref, obj: o, len: n.asNumber() });
    });
    if (!fixes.length) return 0;
    index = indexObjects(fileBytes);
    var repaired = 0;
    fixes.forEach(function (f) {
      var at = index[f.ref.objectNumber + ' ' + f.ref.generationNumber];
      if (at === undefined) return;
      var s = findStreamStart(fileBytes, at);
      if (s < 0 || s + f.len > fileBytes.length) return;
      f.obj.contents = fileBytes.slice(s, s + f.len);
      repaired++;
    });
    return repaired;
  }
  function indexObjects(b) {   // "N G obj" -> byte offset (last definition wins, like incremental updates)
    var idx = {}, n = b.length;
    for (var i = 0; i < n - 3; i++) {
      if (b[i] === 111 && b[i + 1] === 98 && b[i + 2] === 106) {       // 'obj'
        var j = i - 1; while (j >= 0 && (b[j] === 32 || b[j] === 10 || b[j] === 13)) j--;
        var e2 = j; while (j >= 0 && b[j] >= 48 && b[j] <= 57) j--; var gen = e2 > j ? txt(b, j + 1, e2 + 1) : null;
        while (j >= 0 && (b[j] === 32 || b[j] === 10 || b[j] === 13)) j--;
        var e1 = j; while (j >= 0 && b[j] >= 48 && b[j] <= 57) j--; var num = e1 > j ? txt(b, j + 1, e1 + 1) : null;
        if (num !== null && gen !== null) idx[parseInt(num, 10) + ' ' + parseInt(gen, 10)] = i + 3;
      }
    }
    return idx;
  }
  function findStreamStart(b, from) {
    for (var i = from; i < b.length - 6; i++) {
      if (b[i] === 115 && b[i + 1] === 116 && b[i + 2] === 114 && b[i + 3] === 101 && b[i + 4] === 97 && b[i + 5] === 109) { // 'stream'
        var k = i + 6; if (b[k] === 13) k++; if (b[k] === 10) k++; return k;
      }
      if (b[i] === 101 && b[i + 1] === 110 && b[i + 2] === 100 && b[i + 3] === 111 && b[i + 4] === 98 && b[i + 5] === 106) return -1; // 'endobj'
    }
    return -1;
  }
  function txt(b, s, e) { var r = ''; for (var i = s; i < e; i++) r += String.fromCharCode(b[i]); return r; }

  C.streams = { repairLengths: repairLengths, decode: decode, replace: replace, walk: walkStreams, filters: filters, nameOf: nameOf, unpredict: unpredict };
})(CMYK);
