"""Generate small PDFs that exercise converter branches Figma exports never use.
Each fixture draws coloured patches; the test converts them and compares Ghostscript renders.
Run: python test/fixtures/make_fixtures.py <outdir>   (needs pikepdf, numpy, Pillow)
Profiles for the ICC fixtures are read from macOS system locations if present."""
import os, sys, zlib, io
import numpy as np
import pikepdf
from pikepdf import Name, Dictionary, Array, Stream

out = sys.argv[1]; os.makedirs(out, exist_ok=True)
W, H = 300, 200

def page_pdf(content, resources):
    pdf = pikepdf.new()
    pdf.add_blank_page(page_size=(W, H))
    pg = pdf.pages[0]
    pg.obj.Resources = resources(pdf)
    pg.obj.Contents = Stream(pdf, content.encode())
    return pdf

def save(pdf, name): pdf.save(os.path.join(out, name)); print('wrote', name)

COLS = [(0.9, 0.1, 0.1), (0.1, 0.7, 0.2), (0.15, 0.2, 0.85), (0.36, 0.18, 0.79), (0.5, 0.5, 0.5), (0.05, 0.08, 0.06)]
def patches(op):
    s = ''
    for i, c in enumerate(COLS):
        x = 20 + (i % 3) * 90; y = 110 - (i // 3) * 90
        s += f'{c[0]} {c[1]} {c[2]} {op} {x} {y} 80 70 re f\n'
    return s

# 1. DeviceRGB via rg (incl. text-like thin rules)
save(page_pdf(patches('rg') + '0 0 0 RG 2 w 10 10 m 290 10 l S\n', lambda pdf: Dictionary()), 'rg.pdf')

# 2. axial gradient (type 2 function) and stitched gradient (type 3)
def shading_res(pdf):
    f1 = Dictionary(FunctionType=2, Domain=[0, 1], C0=[1, 0.1, 0.1], C1=[0.1, 0.2, 0.9], N=1)
    f2 = Dictionary(FunctionType=2, Domain=[0, 1], C0=[0.1, 0.2, 0.9], C1=[0.1, 0.8, 0.3], N=1)
    st = Dictionary(FunctionType=3, Domain=[0, 1], Functions=[f1, f2], Bounds=[0.5], Encode=[0, 1, 0, 1])
    sh1 = Dictionary(ShadingType=2, ColorSpace=Name.DeviceRGB, Coords=[20, 0, 280, 0], Function=f1, Extend=[True, True])
    sh2 = Dictionary(ShadingType=2, ColorSpace=Name.DeviceRGB, Coords=[20, 0, 280, 0], Function=st, Extend=[True, True])
    pat = Dictionary(Type=Name.Pattern, PatternType=2, Shading=sh2)
    return Dictionary(Shading=Dictionary(S1=sh1), Pattern=Dictionary(P1=pat))
save(page_pdf('q 20 110 260 70 re W n /S1 sh Q\n/Pattern cs /P1 scn 20 20 260 70 re f\n', shading_res), 'shading.pdf')

# 3. indexed (palette) image + 16-bit RGB image + Flate image with PNG predictor
def img_res(pdf):
    pal = bytes(sum([[int(255 * c) for c in col] for col in COLS], []))
    idx = bytes([(x // 10) % len(COLS) for y in range(20) for x in range(60)])
    im1 = Stream(pdf, zlib.compress(idx)); im1.Type = Name.XObject; im1.Subtype = Name.Image; im1.Width = 60; im1.Height = 20
    im1.BitsPerComponent = 8; im1.ColorSpace = Array([Name.Indexed, Name.DeviceRGB, len(COLS) - 1, pikepdf.String(pal)]); im1.Filter = Name.FlateDecode
    g = np.zeros((40, 80, 3), np.uint16); g[..., 0] = np.linspace(0, 65535, 80)[None, :]; g[..., 1] = 20000; g[..., 2] = np.linspace(65535, 0, 40)[:, None]
    im2 = Stream(pdf, zlib.compress(g.astype('>u2').tobytes())); im2.Type = Name.XObject; im2.Subtype = Name.Image; im2.Width = 80; im2.Height = 40
    im2.BitsPerComponent = 16; im2.ColorSpace = Name.DeviceRGB; im2.Filter = Name.FlateDecode
    a = np.zeros((40, 80, 3), np.uint8); a[..., 0] = 230; a[..., 1] = np.linspace(0, 255, 80)[None, :].astype(np.uint8); a[..., 2] = 40
    raw = b''.join(b'\x02' + bytes(np.diff(np.vstack([np.zeros((1, 240), np.uint8), a.reshape(40, 240)]).astype(np.int16), axis=0)[y].astype(np.uint8)) for y in range(40))  # PNG 'Up' filter
    im3 = Stream(pdf, zlib.compress(raw)); im3.Type = Name.XObject; im3.Subtype = Name.Image; im3.Width = 80; im3.Height = 40
    im3.BitsPerComponent = 8; im3.ColorSpace = Name.DeviceRGB; im3.Filter = Name.FlateDecode
    im3.DecodeParms = Dictionary(Predictor=12, Colors=3, BitsPerComponent=8, Columns=80)
    return Dictionary(XObject=Dictionary(I1=im1, I2=im2, I3=im3))
save(page_pdf('q 260 0 0 80 20 110 cm /I1 Do Q q 120 0 0 70 20 20 cm /I2 Do Q q 120 0 0 70 160 20 cm /I3 Do Q\n', img_res), 'images.pdf')

# 4. inline RGB image (uncompressed)
px = np.zeros((10, 30, 3), np.uint8); px[..., 0] = np.linspace(0, 255, 30)[None, :]; px[..., 1] = 120; px[..., 2] = 200
save(page_pdf('q 260 0 0 160 20 20 cm BI /W 30 /H 10 /CS /RGB /BPC 8 ID ' + px.tobytes().decode('latin1') + ' EI Q\n', lambda pdf: Dictionary()), 'inline.pdf')

# 5. Lab colour space
def lab_res(pdf):
    return Dictionary(ColorSpace=Dictionary(L1=Array([Name.Lab, Dictionary(WhitePoint=[0.9642, 1, 0.8249], Range=[-128, 127, -128, 127])])))
s = '/L1 cs\n'
for i, (L, a, b) in enumerate([(50, 70, 50), (60, -60, 50), (35, 30, -70), (30, 40, -60), (55, 0, 0), (10, -5, 3)]):
    x = 20 + (i % 3) * 90; y = 110 - (i // 3) * 90; s += f'{L} {a} {b} scn {x} {y} 80 70 re f\n'
save(page_pdf(s, lab_res), 'lab.pdf')

# 6. non-sRGB ICC (Display P3 / Adobe RGB): flat colours and an image
for label, path in [('p3', '/System/Library/ColorSync/Profiles/Display P3.icc'), ('adobergb', '/Library/Application Support/Adobe/Color/Profiles/Recommended/AdobeRGB1998.icc')]:
    if not os.path.exists(path): print('skip', label); continue
    def icc_res(pdf, path=path):
        prof = Stream(pdf, open(path, 'rb').read()); prof.N = 3
        cs = Array([Name.ICCBased, prof])
        a = np.zeros((40, 80, 3), np.uint8); a[..., 1] = 255; a[..., 0] = np.linspace(0, 255, 80)[None, :].astype(np.uint8)
        im = Stream(pdf, zlib.compress(a.tobytes())); im.Type = Name.XObject; im.Subtype = Name.Image; im.Width = 80; im.Height = 40
        im.BitsPerComponent = 8; im.ColorSpace = cs; im.Filter = Name.FlateDecode
        return Dictionary(ColorSpace=Dictionary(C1=cs), XObject=Dictionary(I1=im))
    save(page_pdf('/C1 cs\n' + patches('scn').replace(' re f\n', ' re f\n', 4) + 'q 100 0 0 50 190 5 cm /I1 Do Q\n', icc_res), f'icc_{label}.pdf')
