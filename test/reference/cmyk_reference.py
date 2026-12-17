"""Reference converter (Python/lcms) used to check the web tool. Profile via CMYK_PROFILE env var."""
"""Convert a Figma RGB PDF to CMYK *in place*: only colour values and image pixels
change; masks, clipping, transparency groups and fonts are left exactly as Figma wrote them.
usage: python cmyk_inplace.py in.pdf out.pdf
"""
import sys, io, zlib
import pikepdf
from pikepdf import Name, Operator, PdfImage
from PIL import Image, ImageCms

# Adobe's Coated FOGRA39 (ISO 12647-2 coated paper): the standard coated-print condition.
# Maps saturated colours far better than Ghostscript's default_cmyk (reds ~40% closer).
import os
OUT_PATH = os.environ.get('CMYK_PROFILE', '/Library/Application Support/Adobe/Color/Profiles/Recommended/CoatedFOGRA39.icc')
OUT = ImageCms.getOpenProfile(OUT_PATH)
FLAGS = ImageCms.Flags.BLACKPOINTCOMPENSATION
INTENT = ImageCms.Intent.RELATIVE_COLORIMETRIC
# hand-picked richer purple for flat #5B2FC9 (auto conversion goes greyish lilac)
OVERRIDES = {}  # reference: no hand-picked colours (the web tool searches the nearest printable colour instead)

src, dst = sys.argv[1], sys.argv[2]
pdf = pikepdf.open(src)

def profile_for(cs):
    """Return an ImageCms profile for an ICCBased RGB colour space, else sRGB."""
    try:
        if isinstance(cs, pikepdf.Array) and cs[0] == Name.ICCBased:
            return ImageCms.ImageCmsProfile(io.BytesIO(cs[1].read_bytes()))
    except Exception:
        pass
    return ImageCms.createProfile('sRGB')

page_cs = pdf.pages[0].Resources.get('/ColorSpace', {}).get('/C1')
SRC = profile_for(page_cs)
T = ImageCms.buildTransform(SRC, OUT, 'RGB', 'CMYK', renderingIntent=INTENT, flags=FLAGS)
cache = {}

import numpy as np
_T_back = ImageCms.buildTransform(OUT, ImageCms.createProfile('sRGB'), 'CMYK', 'RGB', renderingIntent=INTENT)
def _L(rgb):
    c = np.asarray(rgb, float) / 255
    c = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    Y = c @ np.array([0.2126, 0.7152, 0.0722])
    return np.where(Y > 0.008856, 116 * np.cbrt(Y) - 16, 903.3 * Y)
def _lab(rgb):
    c = np.asarray(rgb, float) / 255
    c = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    M = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]])
    X = c @ M.T / np.array([0.95047, 1, 1.08883])
    f = np.where(X > 0.008856, np.cbrt(X), 7.787 * X + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)
def _proof(cmyk_list):
    im = Image.new('CMYK', (len(cmyk_list), 1)); im.putdata(cmyk_list)
    return _lab(np.asarray(ImageCms.applyTransform(im, _T_back))[0])
# Neutral greys follow the standard profile's own lightness for every grey, so they sit
# exactly in tone with converted photos. Where 100% K can reach that lightness, they print
# with black ink only (stays neutral on press). Deeper shadows use the profile's own
# neutral rich black -- the identical ink mix photo blacks get, so black panels and
# black areas in photos meet without a seam.
_k = _proof([(0, 0, 0, k) for k in range(256)])                     # K-only ramp
_gim = Image.new('RGB', (256, 1)); _gim.putdata([(v, v, v) for v in range(256)])
_icc = [tuple(px) for px in np.asarray(ImageCms.applyTransform(_gim, T))[0]]
_Licc = _proof(_icc)[:, 0]
GREY2CMYK = np.zeros((256, 4), np.uint8)
for v in range(256):
    if _Licc[v] >= _k[255, 0]:
        GREY2CMYK[v] = (0, 0, 0, round(np.interp(_Licc[v], _k[::-1, 0], np.arange(256)[::-1])))
    else:
        GREY2CMYK[v] = _icc[v]
GREY2K = GREY2CMYK  # lookup by grey value 0..255 -> (C, M, Y, K)

def is_neutral(key):
    return max(key) - min(key) <= 2

def rgb2cmyk(r, g, b, area_fill=False):
    key = tuple(round(float(v) * 255) for v in (r, g, b))
    if key in OVERRIDES:
        return OVERRIDES[key]
    if is_neutral(key):
        ink = GREY2CMYK[round(sum(key) / 3)]
        if area_fill:
            # filled shapes/panels: full grey lookup, so near-blacks get a balanced rich black
            # (plain 100% K would print as charcoal and could end up lighter than neighbours)
            return tuple(round(int(v) / 255, 4) for v in ink)
        # text and thin lines: black ink only so edges stay crisp. Tones deeper than 100% K
        # can reach (where the recipe adds colour inks) print as a full 100% K.
        k = 255 if int(ink[0]) + int(ink[1]) + int(ink[2]) > 0 else int(ink[3])
        return (0, 0, 0, round(k / 255, 4))
    if key not in cache:
        px = ImageCms.applyTransform(Image.new('RGB', (1, 1), key), T).getpixel((0, 0))
        cache[key] = tuple(round(v / 255, 4) for v in px)
    return cache[key]

def is_rgb_space(res, name):
    cs = res.get('/ColorSpace', {}).get(name) if res is not None else None
    if cs is None:
        return name in (Name.DeviceRGB,)
    if cs == Name.DeviceRGB:
        return True
    return isinstance(cs, pikepdf.Array) and cs[0] == Name.ICCBased and int(cs[1].get('/N', 0)) == 3

stats = {'colours': 0, 'images': 0}

def convert_stream(obj, res):
    out = []
    changed = False
    cmds = list(pikepdf.parse_content_stream(obj))
    FILL_OPS = {'f', 'F', 'f*', 'B', 'B*', 'b', 'b*'}
    ctm = [np.eye(3)]
    def mat(a):
        return np.array([[float(a[0]), float(a[1]), 0], [float(a[2]), float(a[3]), 0], [float(a[4]), float(a[5]), 1]])
    def next_fill_use(i):
        """'area' only if the colour set at i next fills a simple solid shape (panel, bar, block)
        at least 8 pt across; lettering (outlined or live), outlines, thin bars and line art -> 'text'."""
        m = ctm[-1].copy(); stack = []; pts = []; sub = 0
        for operands2, op2 in cmds[i + 1:]:
            o2 = str(op2)
            if o2 == 'q': stack.append(m.copy())
            elif o2 == 'Q':
                if not stack: return 'text'
                m = stack.pop()
            elif o2 == 'cm': m = mat(operands2) @ m
            elif o2 in ('m', 'l'): pts.append((float(operands2[0]), float(operands2[1]))); sub += o2 == 'm'
            elif o2 in ('c', 'v', 'y'): pts.append((float(operands2[-2]), float(operands2[-1])))
            elif o2 == 're':
                x, y, w, h = map(float, operands2); pts += [(x, y), (x + w, y + h)]; sub += 1
            elif o2 in FILL_OPS:
                if not pts or sub > 3: return 'text'
                P = np.array([[x, y, 1] for x, y in pts]) @ m
                return 'area' if min(np.ptp(P[:, 0]), np.ptp(P[:, 1])) >= 8 else 'text'
            elif o2 in ('n', 'S', 's'): pts = []; sub = 0
            elif o2 in ('Tj', 'TJ', "'", '"', 'Do', 'sh', 'scn', 'sc', 'rg', 'k', 'g', 'cs'): return 'text'
        return 'text'
    for i, (operands, op) in enumerate(cmds):
        o = str(op)
        if o == 'q': ctm.append(ctm[-1].copy())
        elif o == 'Q' and len(ctm) > 1: ctm.pop()
        elif o == 'cm': ctm[-1] = mat(operands) @ ctm[-1]
        if o in ('cs', 'CS') and len(operands) == 1 and is_rgb_space(res, operands[0]):
            out.append(([Name.DeviceCMYK], op)); changed = True; continue
        if o in ('scn', 'SCN', 'sc', 'SC') and len(operands) == 3:
            area = o in ('scn', 'sc') and next_fill_use(i) == 'area'
            out.append((list(rgb2cmyk(*operands, area_fill=area)), op)); changed = True; stats['colours'] += 1; continue
        if o in ('rg', 'RG'):
            out.append((list(rgb2cmyk(*operands)), Operator('k' if o == 'rg' else 'K'))); changed = True; stats['colours'] += 1; continue
        out.append((operands, op))
    if changed:
        obj.write(pikepdf.unparse_content_stream(out))

# soft-mask groups only define transparency: never touch them
mask_groups = set()
def scan_gs(res):
    for g in (res or {}).get('/ExtGState', {}).values():
        sm = g.get('/SMask')
        if isinstance(sm, pikepdf.Dictionary) and '/G' in sm:
            mask_groups.add(sm.G.objgen)
for pg in pdf.pages:
    scan_gs(pg.Resources)
for o in pdf.objects:
    if isinstance(o, pikepdf.Stream) and o.get('/Subtype') == '/Form':
        scan_gs(o.get('/Resources'))
print(f"{len(mask_groups)} soft masks left untouched")

for o in list(pdf.objects):
    if not isinstance(o, pikepdf.Stream):
        continue
    if o.get('/Subtype') == '/Form' and o.objgen not in mask_groups:
        convert_stream(o, o.get('/Resources'))
    elif o.get('/Subtype') == '/Image' and not o.get('/ImageMask', False):
        cs = o.get('/ColorSpace')
        ncomp = 3 if cs == Name.DeviceRGB or (isinstance(cs, pikepdf.Array) and cs[0] == Name.ICCBased and int(cs[1].get('/N', 0)) == 3) else 0
        if ncomp != 3:
            continue
        im = PdfImage(o).as_pil_image().convert('RGB')
        a = np.asarray(im).astype(np.int16)
        spread = a.max(2) - a.min(2)
        if spread.max() <= 12 and np.percentile(spread, 99) <= 4:
            # greyscale artwork: black plate only, so greys stay neutral on press
            cm = Image.fromarray(GREY2CMYK[np.asarray(im.convert('L'))], 'CMYK')
            stats['grey_images'] = stats.get('grey_images', 0) + 1
        else:
            ti = ImageCms.buildTransform(profile_for(cs), OUT, 'RGB', 'CMYK', renderingIntent=INTENT, flags=FLAGS)
            cm = ImageCms.applyTransform(im, ti)
        smask = o.get('/SMask')
        flt = o.get('/Filter')
        was_jpeg = flt == Name.DCTDecode or (isinstance(flt, pikepdf.Array) and Name.DCTDecode in list(flt))
        if was_jpeg and im.width * im.height > 8_000_000:
            # big photos that were already JPEG: max-quality CMYK JPEG (no chroma subsampling)
            # instead of lossless, which would be ~40 MB per full-page photo. Pillow writes an
            # Adobe-marker CMYK JPEG, which readers decode inverted (Photoshop convention),
            # so the ink values are stored inverted.
            buf = io.BytesIO()
            Image.fromarray(255 - np.asarray(cm), 'CMYK').save(buf, 'JPEG', quality=95, subsampling=0)
            o.write(buf.getvalue(), filter=Name.DCTDecode)
            stats['jpeg_images'] = stats.get('jpeg_images', 0) + 1
        else:
            o.write(zlib.compress(cm.tobytes(), 9), filter=Name.FlateDecode)
        o.ColorSpace = Name.DeviceCMYK
        o.BitsPerComponent = 8
        for k in ('/DecodeParms', '/Decode'):
            if k in o: del o[k]
        if smask is not None: o.SMask = smask
        stats['images'] += 1

for page in pdf.pages:
    page.contents_coalesce()
    convert_stream(page.obj.Contents, page.Resources)

# declare the print condition the CMYK values were made for (as PDF/X files do)
icc = pdf.make_stream(open(OUT_PATH, 'rb').read()); icc.N = 4; icc.Alternate = Name.DeviceCMYK
pdf.Root.OutputIntents = pikepdf.Array([pikepdf.Dictionary(
    Type=Name.OutputIntent, S=Name.GTS_PDFX, OutputConditionIdentifier=pikepdf.String(os.environ.get('CMYK_COND','FOGRA39')),
    OutputCondition=pikepdf.String('Coated FOGRA39 (ISO 12647-2:2004)'), RegistryName=pikepdf.String('http://www.color.org'),
    Info=pikepdf.String('Coated FOGRA39 (ISO 12647-2:2004)'), DestOutputProfile=icc)])
pdf.save(dst)
print(stats)
