"""Build this project's own CMYK output profiles from Fogra's press measurements.

No ECI (or other third-party) profile is read. Input is the published characterisation data only: the
printed colour of 1617 known ink mixes for each paper type. It is downloaded from fogra.org on first use,
checked against a fixed hash and kept in profiles/data/ (not committed).

  measurements -> press model (cubic RBF, CMYK -> Lab) -> 17^4 table (A2B)
  wanted colour -> ink solver (below)                 -> ink tables (B2A, and the app's sRGB table)

The solver picks the inks for a whole grid of colours at once. For each colour it minimises
  * the visible error, measured with CIEDE2000 and CAM16-UCS together, with extra weight on keeping the hue, so
    strong blues stay blue, and some on staying rich;
  * the distance to a smooth black-ink curve;
  * the difference from its neighbours, so gradients stay clean;
within 0-100% per ink and the total ink limit.

Writes src/profiles/<id>.icc (ICC v2) and build/cache/<id>.npz (read by make_luts.py).
Run:  python3 build/make_profiles.py [id ...]      (numpy, scipy; about two minutes per profile)
"""
import hashlib, io, os, re, struct, subprocess, sys, zipfile
import numpy as np
from scipy.interpolate import RBFInterpolator

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_URL = 'https://fogra.org/fileadmin/files/7_downloads/Charakterisierungsdaten/FOGRA39_to_FOGRA60_v2.zip'
DATA_SHA = '4d20d72b4f6ffa07e7e3e3bb301c8b2d18b0ac1af06940f78b3126527cc8f0b1'
# tint: how far from neutral the deepest black may go. look: solver weights (see solve), chosen by comparing
# accuracy, vividness, hue, detail, smoothness and ink use together.
PROFILES = [
    dict(id='coated', data='FOGRA39', tac=3.0, tint=0.3, name='CMYK Converter Coated r3 (FOGRA39)',
         look=dict(hue=1.4, chroma=0.7)),
    dict(id='coated51', data='FOGRA51', tac=3.0, tint=0.3, name='CMYK Converter Coated r3 (FOGRA51)',
         look=dict(hue=1.4, chroma=0.7)),
    dict(id='uncoated', data='FOGRA52', tac=2.8, tint=2.8, name='CMYK Converter Uncoated r3 (FOGRA52)',
         look=dict(hue=1.4, chroma=0.6, deep=3)),
]
COPYRIGHT = 'Copyright 2026 Hritik Jasnani. MIT License. May be used, embedded and shared freely.'
GRID, RGB_GRID, LAB_GRID = 17, 33, 37
W = np.array([0.9642, 1.0, 0.8249])
EPS, KAP = 216 / 24389, 24389 / 27


# ---- colour maths --------------------------------------------------------------------------------------
def lab_to_xyz(lab):
    fy = (lab[..., 0] + 16) / 116
    f = np.stack([fy + lab[..., 1] / 500, fy, fy - lab[..., 2] / 200], -1)
    return np.where(f ** 3 > EPS, f ** 3, (116 * f - 16) / KAP) * W


def xyz_to_lab(xyz):
    t = xyz / W
    f = np.where(t > EPS, np.cbrt(t), (KAP * t + 16) / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


def srgb_to_lab(c):
    """sRGB 0..1 -> Lab D50"""
    c = np.asarray(c, float)
    c = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    M = np.array([[0.4360747, 0.3850649, 0.1430804], [0.2225045, 0.7168786, 0.0606169], [0.0139322, 0.0971045, 0.7141733]])
    return xyz_to_lab(c @ M.T)


def scale_black(lab, black):
    """Black point compensation: screen black lands on the darkest ink black."""
    B = lab_to_xyz(np.asarray(black, float))
    return xyz_to_lab(B + lab_to_xyz(lab) * (W - B) / W)


def unscale_black(lab, black):
    B = lab_to_xyz(np.asarray(black, float))
    return xyz_to_lab(np.maximum(0, (lab_to_xyz(lab) - B) * W / (W - B)))


def interp(T, x):
    """Multilinear lookup; x is (n, d) in 0..1."""
    d, N = x.shape[1], T.shape[0]
    p = np.clip(x, 0, 1) * (N - 1)
    i = np.minimum(p.astype(int), N - 2)
    f, out = p - i, 0
    for corner in range(2 ** d):
        w, idx = np.ones(len(x)), []
        for k in range(d):
            bit = corner >> k & 1
            w = w * (f[:, k] if bit else 1 - f[:, k])
            idx.append(i[:, k] + bit)
        out = out + w[:, None] * T[tuple(idx)]
    return out


# ---- press model ---------------------------------------------------------------------------------------
def measurements(name):
    path = os.path.join(ROOT, 'profiles', 'data', name + '.txt')
    if not os.path.exists(path):
        print('Downloading characterisation data from fogra.org')
        raw = subprocess.run(['curl', '-fsSL', '-m', '90', DATA_URL], check=True, capture_output=True).stdout
        if hashlib.sha256(raw).hexdigest() != DATA_SHA:
            raise SystemExit('The Fogra download changed. Check it before updating DATA_SHA.')
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            for p in PROFILES:
                with open(os.path.join(ROOT, 'profiles', 'data', p['data'] + '.txt'), 'wb') as f:
                    f.write(z.read(p['data'] + '.txt'))
    s = open(path, errors='replace').read().replace('\r', '\n')
    cols = re.search(r'(?s)BEGIN_DATA_FORMAT\s+(.*?)END_DATA_FORMAT', s)[1].split()
    rows = [r.split() for r in re.search(r'(?s)BEGIN_DATA\n(.*?)END_DATA\b', s)[1].split('\n') if r.strip()]
    pick = lambda names: np.array([[float(r[cols.index(n)]) for n in names] for r in rows])
    cmyk, lab = pick(['CMYK_C', 'CMYK_M', 'CMYK_Y', 'CMYK_K']) / 100, pick(['LAB_L', 'LAB_A', 'LAB_B'])
    paper = lab[(cmyk == 0).all(1)][0]
    rel = xyz_to_lab(lab_to_xyz(lab) / lab_to_xyz(paper) * W)          # relative to the paper
    _, first = np.unique(cmyk, axis=0, return_index=True)               # the chart repeats some patches
    return cmyk[first], rel[first], paper


def press_model(cmyk, lab):
    S = np.array([1, 1, 1, 1.4])                                        # chosen on held-out patches
    rbf = RBFInterpolator(cmyk * S, lab, kernel='cubic', degree=1)
    return lambda c: np.concatenate([rbf(q * S) for q in np.array_split(c, max(1, len(c) // 2000))])


def press_table(model):
    h = np.linspace(0, 1, GRID)
    g = np.stack(np.meshgrid(h, h, h, h, indexing='ij'), -1).reshape(-1, 4)
    T = model(g)
    T[:, 0] = np.clip(T[:, 0], 0, 100)
    T[0] = (100, 0, 0)
    return T.reshape((GRID,) * 4 + (3,))


# ---- ink solver ----------------------------------------------------------------------------------------
def black_point(T, tac, tint=0.3):
    """Darkest mix within the ink limit that stays within `tint` of neutral."""
    h, best = np.linspace(0, 1, 101), None
    c, m = (a.ravel() for a in np.meshgrid(h[30:], h[30:], indexing='ij'))
    for k in (0.9, 0.93, 0.95, 0.97, 1.0):
        for y in h:
            q = np.stack([c, m, np.full(c.size, y), np.full(c.size, k)], -1)
            q = q[q.sum(1) <= tac]
            v = interp(T, q)
            s = v[:, 0] + 3 * np.maximum(0, np.hypot(v[:, 1], v[:, 2]) - tint)
            i = s.argmin()
            if best is None or s[i] < best[0]:
                best = (s[i], q[i], v[i])
    return best[1], best[2]


def black_curve(lab, ink, black):
    """Preferred black ink: none in light colours, rising smoothly to the black point; less in vivid colours."""
    j = np.clip((lab[:, 0] - black[0]) / (100 - black[0]), 0, 1)
    return ink[3] * (1 - j) ** 2.1 * np.exp(-(np.hypot(lab[:, 1], lab[:, 2]) / 70) ** 2)


def ciede_vector(lab, target):
    """Three numbers whose length is the CIEDE2000 difference."""
    L1, a1, b1 = np.moveaxis(target, -1, 0); L2, a2, b2 = np.moveaxis(lab, -1, 0)
    Cm = (np.hypot(a1, b1) + np.hypot(a2, b2)) / 2
    G = 1.5 - .5 * np.sqrt(Cm ** 7 / (Cm ** 7 + 25. ** 7))
    a1, a2 = G * a1, G * a2
    C1, C2, h1, h2 = np.hypot(a1, b1), np.hypot(a2, b2), np.arctan2(b1, a1), np.arctan2(b2, a2)
    d = (h2 - h1 + np.pi) % (2 * np.pi) - np.pi
    h, C, L = np.degrees(h1 + d / 2) % 360, (C1 + C2) / 2, (L1 + L2) / 2
    cos = lambda x: np.cos(np.radians(x))
    t = 1 - .17 * cos(h - 30) + .24 * cos(2 * h) + .32 * cos(3 * h + 6) - .2 * cos(4 * h - 63)
    dL = (L2 - L1) / (1 + .015 * (L - 50) ** 2 / np.sqrt(20 + (L - 50) ** 2))
    dC, dH = (C2 - C1) / (1 + .045 * C), 2 * np.sqrt(C1 * C2 + 1e-12) * np.sin(d / 2) / (1 + .015 * C * t)
    rt = -2 * np.sqrt(C ** 7 / (C ** 7 + 25. ** 7)) * np.sin(np.radians(60 * np.exp(-((h - 275) / 25) ** 2)))
    return np.stack([dL, dC + rt / 2 * dH, dH * np.sqrt(1 - rt ** 2 / 4)], -1)


CAT16 = np.array([[.401288, .650173, -.051461], [-.250268, 1.204414, .045854], [-.002079, .048952, .953127]])


def cam16ucs(lab):
    """CAM16-UCS (D50, average surround, La 64): distances match perceived differences, also for vivid colours."""
    La, n = 64., .2
    rw = CAT16 @ (W * 100)
    Dg = 1 - 1 / 3.6 * np.exp((-La - 42) / 92)
    gain, k = Dg * 100 / rw + 1 - Dg, 1 / (5 * La + 1)
    Fl = .2 * k ** 4 * 5 * La + .1 * (1 - k ** 4) ** 2 * (5 * La) ** (1 / 3)
    z, Nbb = 1.48 + np.sqrt(n), .725 * n ** -.2
    def adapt(r):
        t = (Fl * np.abs(r) / 100) ** .42
        return np.sign(r) * 400 * t / (t + 27.13) + .1
    r, w = adapt((lab_to_xyz(lab) * 100 @ CAT16.T) * gain), adapt(rw * gain)
    R, G, B = np.moveaxis(r, -1, 0)
    a, b = R - 12 * G / 11 + B / 11, (R + G - 2 * B) / 9
    q = np.hypot(a, b) + 1e-12
    e = .25 * ((a * np.cos(2) - b * np.sin(2)) / q + 3.8)
    light = lambda R, G, B: (2 * R + G + B / 20 - .305) * Nbb
    J = 100 * np.maximum(light(R, G, B) / light(*w), 1e-9) ** (.69 * z)
    t = 50000 / 13 * Nbb * e * q / (R + G + 1.05 * B)
    M = np.maximum(t, 0) ** .9 * np.sqrt(J / 100) * (1.64 - .29 ** n) ** .73 * Fl ** .25
    M = np.log(1 + .0228 * M) / .0228 / q
    return np.stack([1.7 * J / (1 + .007 * J), M * a, M * b], -1)


def solve(T, target, tac, kp, N, iters=120, w_k=2.5, w_smooth=0.02, cam=0.8, hue=0.0, chroma=0.0, deep=0.0):
    """Inks for a grid of wanted colours: minimises CIEDE2000 and CAM16-UCS differences together. hue and chroma add
    weight to staying on hue and staying rich; deep favours dark over neutral in the blackest greys."""
    n, (L, a, b) = len(target), target.T
    C = np.hypot(a, b)
    Lk = interp(T, np.array([[0, 0, 0, 1.]]))[0, 0]
    dark = 1 + deep * np.exp(-(C / 12) ** 2) * np.clip((Lk - L) / 3, 0, 1)
    ct = cam16ucs(target)
    u = ct[:, 1:] / np.maximum(np.hypot(ct[:, 1], ct[:, 2]), 1e-6)[:, None]
    vivid = np.clip(np.hypot(ct[:, 1], ct[:, 2]) / 15, 0, 1)            # no hue to protect in greys
    ws = w_smooth * 1e4 * (1 - .98 * np.exp(-(C / 25) ** 2) * np.clip((Lk + 8 - L) / 8, 0, 1))   # full ink in blacks

    def visible(v):
        e, c = ciede_vector(v, target), (cam16ucs(v) - ct)
        e = np.concatenate([e[:, :1] * dark[:, None], e[:, 1:]], 1)
        along, across = (c[:, 1:] * u).sum(1) * vivid, (c[:, 2] * u[:, 0] - c[:, 1] * u[:, 1]) * vivid
        return np.concatenate([e, cam * c, (hue * across)[:, None], (chroma * along)[:, None]], 1)

    def residual(x):
        v = interp(T, x)
        return v, np.concatenate([visible(v), (w_k * (x[:, 3] - kp))[:, None],
                                  (np.maximum(0, x.sum(1) - tac) * 100)[:, None]], 1)

    def slope(x, v):
        J, h = [], 1 / 32
        for k in range(4):
            hi, lo = x.copy(), x.copy()
            hi[:, k] = np.minimum(1, hi[:, k] + h); lo[:, k] = np.maximum(0, lo[:, k] - h)
            J.append((interp(T, hi) - interp(T, lo)) / (hi[:, k] - lo[:, k])[:, None])
        J, e = np.stack(J, -1), 1e-3
        dV = np.stack([(visible(v + e * np.eye(3)[i]) - visible(v - e * np.eye(3)[i])) / (2 * e) for i in range(3)], -1)
        out = np.concatenate([dV @ J, np.zeros((n, 2, 4))], 1)
        out[:, 8, 3] = w_k; out[:, 9] = np.where(x.sum(1) > tac, 100., 0)[:, None]
        return out

    def neighbours(x):
        X = x.reshape((N, N, N, 4)); s = np.zeros_like(X); w = np.zeros((N, N, N, 1))
        for ax in range(3):
            lo, hi, mid = ([slice(None)] * 3 for _ in range(3))
            lo[ax], hi[ax], mid[ax] = slice(0, -2), slice(2, None), slice(1, -1)
            s[tuple(mid)] += X[tuple(lo)] + X[tuple(hi)]; w[tuple(mid)] += 2
        return np.where(w > 0, s / np.maximum(w, 1), X).reshape(-1, 4)

    x = np.full((n, 4), .3); x[:, 3] = kp
    lam = np.full(n, 1e-2)
    for it in range(iters):
        smooth = it >= iters // 3
        av = neighbours(x) if smooth else x
        v, r = residual(x); J = slope(x, v)
        H, g = np.einsum('nki,nkj->nij', J, J), np.einsum('nki,nk->ni', J, r)
        if smooth:
            H += np.eye(4) * ws[:, None, None]; g += ws[:, None] * (x - av)
        stuck = ((x <= 1e-9) & (g > 0)) | ((x >= 1 - 1e-9) & (g < 0))
        g = np.where(stuck, 0, g); H = H * (~stuck)[:, :, None] * (~stuck)[:, None, :]
        dg = np.einsum('nii->ni', H)
        H[:, range(4), range(4)] += np.where(stuck, 1, lam[:, None] * (dg + 1))
        y = np.clip(x + np.clip(-np.linalg.solve(H, g[..., None])[..., 0], -.25, .25), 0, 1)
        cost = lambda q, rq: (rq ** 2).sum(1) + (ws * ((q - av) ** 2).sum(1) if smooth else 0)
        ok = cost(y, residual(y)[1]) < cost(x, r)
        x = np.where(ok[:, None], y, x); lam = np.clip(np.where(ok, lam * .4, lam * 4), 1e-5, 1e6)
        if it % 20 == 19:
            lam = np.minimum(lam, 1)
        if it % 10 == 9 and it < iters - 15:                            # free any colour stuck on a poor mix: try its neighbours'
            own = (residual(x)[1] ** 2).sum(1)
            X, idx = x.reshape(N, N, N, 4), np.indices((N, N, N))
            for ax in range(3):
                for step in (-1, 1):
                    at = idx.copy(); at[ax] = np.clip(at[ax] + step, 0, N - 1)
                    y = X[tuple(at)].reshape(-1, 4)
                    c = (residual(y)[1] ** 2).sum(1)
                    better = c < own * .98 - 1e-4
                    x = np.where(better[:, None], y, x); own = np.where(better, c, own); lam = np.where(better, 1e-2, lam)
    return np.clip(x * np.minimum(1, tac / np.maximum(x.sum(1), 1e-9))[:, None], 0, 1)


# ---- ICC v2 file ---------------------------------------------------------------------------------------
def s15(v):
    return struct.pack('>i', int(round(v * 65536)))


def lut16(clut, n_in, n_out, grid, curves=None):
    head = b'mft2' + bytes(4) + bytes([n_in, n_out, grid, 0]) + b''.join(s15(v) for v in np.eye(3).ravel())
    u16 = lambda v: np.round(np.clip(v, 0, 1) * 65535).astype('>u2').tobytes()
    curves = [np.array([0, 1.])] * n_in if curves is None else curves
    return (head + struct.pack('>HH', len(curves[0]), 2) + b''.join(u16(c) for c in curves) + u16(clut)
            + u16(np.array([0, 1.])) * n_out)


def encode_lab(lab):                                                    # ICC v2 16-bit Lab
    return np.stack([lab[..., 0] * 652.8, (lab[..., 1] + 128) * 256, (lab[..., 2] + 128) * 256], -1) / 65535


def lab_grid(black):
    """Grid of Lab colours for the B2A tables, and the curves that lead to it: closer steps near grey, where the eye
    is most critical, with nodes exactly on paper white and on the deepest black."""
    n = LAB_GRID - 1
    t = np.linspace(0, 1, LAB_GRID)
    at = round(black[0] / 100 * n) / n                                  # this node holds the black
    Ls = np.interp(t, [0, at, 1], [0, black[0], 100])
    side = lambda q: .6 * q + .4 * q ** 3
    ab = np.sign(t - .5) * side(np.abs(2 * t - 1)) * 128
    v = np.linspace(0, 1, 4096)
    fine = np.linspace(-1, 1, 20001)
    curve_ab = np.interp(v * 65535 / 256 - 128, np.sign(fine) * side(np.abs(fine)) * 128, (fine + 1) / 2)
    curve_L = np.interp(v * 65535 / 652.8, [0, black[0], 100], [0, at, 1])
    L, a, b = np.meshgrid(Ls, ab, ab, indexing='ij')
    return np.stack([L, a, b], -1).reshape(-1, 3), [curve_L, curve_ab, curve_ab]


def desc(text):
    t = text.encode('ascii') + b'\0'
    return b'desc' + bytes(4) + struct.pack('>I', len(t)) + t + bytes(4 + 4 + 2 + 1 + 67)


def write_icc(path, name, paper, tables):
    tags = [('desc', desc(name)), ('cprt', b'text' + bytes(4) + COPYRIGHT.encode('ascii') + b'\0'),
            ('wtpt', b'XYZ ' + bytes(4) + b''.join(s15(v) for v in lab_to_xyz(paper)))] + tables
    body, entries, seen = b'', [], {}
    start = 128 + 4 + 12 * len(tags)
    for sig, data in tags:
        if data not in seen:
            body += bytes(-(start + len(body)) % 4)
            seen[data] = start + len(body)
            body += data
        entries.append(struct.pack('>4sII', sig.encode(), seen[data], len(data)))
    body += bytes(-len(body) % 4)
    head = struct.pack('>I4sI4s4s4s6H4s4sIIIQI', start + len(body), bytes(4), 0x02400000, b'prtr', b'CMYK', b'Lab ',
                       2026, 12, 18, 0, 0, 0, b'acsp', bytes(4), 0, 0, 0, 0, 1) + b''.join(s15(v) for v in W)
    head += bytes(128 - len(head))
    with open(path, 'wb') as f:
        f.write(head + struct.pack('>I', len(tags)) + b''.join(entries) + body)


# ---- all together --------------------------------------------------------------------------------------
def build(p):
    cmyk, rel, paper = measurements(p['data'])
    T = press_table(press_model(cmyk, rel))
    ink, black = black_point(T, p['tac'], p['tint'])
    black = np.array([black[0], 0, 0])                                  # aim for neutral darks, as other colour engines do
    inks = lambda target, N: solve(T, target, p['tac'], black_curve(target, ink, black), N, **p['look'])

    h = np.linspace(0, 1, RGB_GRID)                                     # the app's own table, solved directly
    rgb = np.stack(np.meshgrid(h, h, h, indexing='ij'), -1).reshape(-1, 3)
    rgb2cmyk = inks(scale_black(srgb_to_lab(rgb), black), RGB_GRID)
    rgb2cmyk[-1] = 0                                                    # white is bare paper

    lab, curves = lab_grid(black)                                       # the profile's tables, for other software
    white = np.abs(lab - (100, 0, 0)).max(1) < 0.01
    colorimetric = inks(lab, LAB_GRID)
    lab_p, curves_p = lab_grid(np.zeros(3) + 1e-6)                      # perceptual: black is already scaled to zero
    white_p = np.abs(lab_p - (100, 0, 0)).max(1) < 0.01
    perceptual = inks(scale_black(lab_p, black), LAB_GRID)
    colorimetric[white] = perceptual[white_p] = 0
    off = np.linalg.norm(interp(T, colorimetric) - lab, axis=1) > 3
    a2b = lut16(encode_lab(T), 4, 3, GRID)
    a2b_p = lut16(encode_lab(unscale_black(T, black)), 4, 3, GRID)
    b2a = lut16(colorimetric, 3, 4, LAB_GRID, curves)
    os.makedirs(os.path.join(ROOT, 'src', 'profiles'), exist_ok=True)
    path = os.path.join(ROOT, 'src', 'profiles', p['id'] + '.icc')
    write_icc(path, p['name'], paper, [('A2B0', a2b_p), ('B2A0', lut16(perceptual, 3, 4, LAB_GRID, curves_p)), ('A2B1', a2b),
              ('B2A1', b2a), ('A2B2', a2b), ('B2A2', b2a), ('gamt', lut16(off.astype(float)[:, None], 3, 1, LAB_GRID, curves))])
    os.makedirs(os.path.join(ROOT, 'build', 'cache'), exist_ok=True)
    np.savez(os.path.join(ROOT, 'build', 'cache', p['id'] + '.npz'), rgb2cmyk=rgb2cmyk, press=T, cmyk=cmyk, lab=rel)
    print(f"{p['id']}: black {np.round(ink * 100).astype(int)} L* {black[0]:.1f}, ink limit {p['tac'] * 100:.0f}%, {os.path.getsize(path) / 1e6:.2f} MB")


if __name__ == '__main__':
    for p in PROFILES:
        if p['id'] in sys.argv[1:] or len(sys.argv) == 1:               # all of them, or only the ids named
            build(p)
