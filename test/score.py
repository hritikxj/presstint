"""Score JS output vs originals (Ghostscript proof through the coated profile) in CIEDE2000; Python reference as baseline."""
import glob, numpy as np, sys
from PIL import Image, ImageFilter
d = 'test/out/v/'
def lab(a):
    c = a / 255.0; c = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    M = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]]); X = c @ M.T / np.array([0.95047, 1, 1.08883])
    f = np.where(X > 0.008856, np.cbrt(X), 7.787 * X + 16 / 116); return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)
def de2000(l1, l2):
    L1, a1, b1 = np.moveaxis(l1, -1, 0); L2, a2, b2 = np.moveaxis(l2, -1, 0)
    C1, C2 = np.hypot(a1, b1), np.hypot(a2, b2); Cb = (C1 + C2) / 2; G = 0.5 * (1 - np.sqrt(Cb ** 7 / (Cb ** 7 + 25 ** 7)))
    a1p, a2p = (1 + G) * a1, (1 + G) * a2; C1p, C2p = np.hypot(a1p, b1), np.hypot(a2p, b2)
    h1 = np.arctan2(b1, a1p) % (2 * np.pi); h2 = np.arctan2(b2, a2p) % (2 * np.pi)
    dL = L2 - L1; dC = C2p - C1p; dh = h2 - h1; dh = np.where(dh > np.pi, dh - 2 * np.pi, np.where(dh < -np.pi, dh + 2 * np.pi, dh)); dh = np.where(C1p * C2p == 0, 0, dh)
    dH = 2 * np.sqrt(C1p * C2p) * np.sin(dh / 2); Lb = (L1 + L2) / 2; Cbp = (C1p + C2p) / 2
    hb = h1 + h2; hb = np.where(C1p * C2p == 0, hb, np.where(np.abs(h1 - h2) > np.pi, np.where(hb < 2 * np.pi, hb + 2 * np.pi, hb - 2 * np.pi), hb) / 2)
    T = 1 - 0.17 * np.cos(hb - np.pi / 6) + 0.24 * np.cos(2 * hb) + 0.32 * np.cos(3 * hb + np.pi / 30) - 0.20 * np.cos(4 * hb - 63 * np.pi / 180)
    Sl = 1 + 0.015 * (Lb - 50) ** 2 / np.sqrt(20 + (Lb - 50) ** 2); Sc = 1 + 0.045 * Cbp; Sh = 1 + 0.015 * Cbp * T
    Rt = -2 * np.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7)) * np.sin(np.pi / 3 * np.exp(-((hb * 180 / np.pi - 275) / 25) ** 2))
    return np.sqrt((dL / Sl) ** 2 + (dC / Sc) ** 2 + (dH / Sh) ** 2 + Rt * (dC / Sc) * (dH / Sh))
def struct(a, b):
    A = np.asarray(a.convert('L')).astype(float); B = np.asarray(b.convert('L').resize(a.size)).astype(float)
    o = np.argsort(B.ravel()); Bm = np.empty_like(B.ravel()); Bm[o] = np.sort(A.ravel()); dd = np.abs(A - Bm.reshape(B.shape))
    return 100 * (np.asarray(Image.fromarray(np.clip(dd, 0, 255).astype(np.uint8)).filter(ImageFilter.BoxBlur(3))) > 50).mean()
print('file | mean dE2000: JS / ref | JS area >10 dE | ref area >10 dE | Mac structure'); tot = []
for k in range(1, 28):
    k = f'{k:02d}'; r = {'conv': [], 'ref': []}; big = {'conv': 0, 'ref': 0}; st = 0
    for o in sorted(glob.glob(d + f'{k}o[0-9]*.png')):
        A = lab(np.asarray(Image.open(o).convert('RGB')).astype(float))
        for t in r:
            dE = de2000(A, lab(np.asarray(Image.open(o.replace(k + 'o', k + t)).convert('RGB')).astype(float))); r[t].append(dE.mean()); big[t] = max(big[t], 100 * (dE > 10).mean())
    for mo in sorted(glob.glob(d + f'{k}mo[0-9]*.png')): st = max(st, struct(Image.open(mo), Image.open(mo.replace(k + 'mo', k + 'mc'))))
    j, f = np.mean(r['conv']), np.mean(r['ref']); tot.append((j, f))
    print(f'{k} | {j:5.2f} / {f:5.2f} | {big["conv"]:5.2f}% | {big["ref"]:5.2f}% | {st:.2f}%' + ('  <-- CHECK' if st > 0.05 or j > f + 0.3 or big['conv'] > big['ref'] + 0.3 else ''))
print('average mean dE2000: JS %.2f vs Python reference %.2f' % tuple(np.mean(tot, 0)))
