"""Build this project's own CMYK output profiles from Fogra's press measurements.

No ECI (or other third-party) profile is read. Input is the published characterisation data only: the
printed colour of 1617 known ink mixes for each paper type. It is downloaded from fogra.org on first use,
checked against a fixed hash and kept in profiles/data/ (not committed).

  measurements -> press model (cubic RBF, CMYK -> Lab) -> 17^4 table (A2B)
  wanted colour -> ink solver (below)                 -> ink tables (B2A, and the app's sRGB table)

The solver picks the inks for a whole grid of colours at once. For each colour it minimises
  * the visible error, half CIEDE2000-style weights in Lab, half OKLab. OKLab keeps the hue looking the same
    when a screen colour is too vivid for ink, so strong blues stay blue instead of turning purple;
  * the distance to a smooth black-ink curve;
  * the difference from its neighbours, so gradients stay clean;
within 0-100% per ink and the total ink limit.

Writes src/profiles/<id>.icc (ICC v2) and build/cache/<id>.npz (read by make_luts.py).
Run:  python3 build/make_profiles.py      (numpy, scipy; about two minutes)
"""
import hashlib, io, os, re, struct, subprocess, zipfile
import numpy as np
from scipy.interpolate import RBFInterpolator

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_URL = 'https://fogra.org/fileadmin/files/7_downloads/Charakterisierungsdaten/FOGRA39_to_FOGRA60_v2.zip'
DATA_SHA = '4d20d72b4f6ffa07e7e3e3bb301c8b2d18b0ac1af06940f78b3126527cc8f0b1'
# tint: how far from neutral the deepest black may go. look: solver weights (see solve), chosen by comparing
# accuracy, vividness, hue, detail, smoothness and ink use together.
PROFILES = [
    dict(id='coated', data='FOGRA51', tac=3.0, tint=0.3, name='CMYK Converter Coated v2 (FOGRA51)',
         look=dict(chroma=1.95, swing=0.35, hue=2.4, red=0.8, blue=0.5)),
    dict(id='uncoated', data='FOGRA52', tac=2.8, tint=2.8, name='CMYK Converter Uncoated v2 (FOGRA52)',
         look=dict(chroma=1.55, swing=0.05, hue=2.45, red=0.6, blue=0.7, deep=4)),
]
COPYRIGHT = 'Copyright 2026 Hritik Jasnani. MIT License. May be used, embedded and shared freely.'
GRID, RGB_GRID, LAB_GRID = 17, 33, 33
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


D50_D65 = np.array([[0.9554734, -0.0230985, 0.0632593], [-0.0283697, 1.0099955, 0.0210414], [0.0123140, -0.0205077, 1.3303659]])
OK1 = np.array([[0.8189330101, 0.3618667424, -0.1288597137], [0.0329845436, 0.9293118715, 0.0361456387], [0.0482003018, 0.2643662691, 0.6338517070]])
OK2 = np.array([[0.2104542553, 0.7936177850, -0.0040720468], [1.9779984951, -2.4285922050, 0.4505937099], [0.0259040371, 0.7827717662, -0.8086757660]])


def oklab(lab):
    return np.cbrt(lab_to_xyz(lab) @ D50_D65.T @ OK1.T) @ OK2.T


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


def solve(T, target, tac, kp, N, iters=120, w_k=2.5, w_smooth=0.02, hue=1.6, chroma=1.0, swing=0.0, red=0.0, blue=0.0, deep=0.0):
    """Inks for a grid of wanted colours. Weights: hue and chroma keep too-vivid colours on hue and rich; swing, red and
    blue shift the chroma weight between colour families; deep favours dark over neutral in the blackest greys."""
    n, (L, a, b) = len(target), target.T
    C = np.hypot(a, b)
    def axis(u, r):
        u = u / np.maximum(r, 1e-9)[:, None]
        u[r < 1e-6] = (1, 0)
        return u
    u = axis(np.stack([a, b], -1), C)
    SL, SC, SH = 1 + .015 * (L - 50) ** 2 / np.sqrt(20 + (L - 50) ** 2), 1 + .045 * C, 1 + .015 * C
    Q = np.zeros((n, 3, 3))                                             # weights in Lab
    Q[:, 0, 0] = 1 / SL; Q[:, 1, 1:] = u / SC[:, None]; Q[:, 2, 1] = -u[:, 1] / SH; Q[:, 2, 2] = u[:, 0] / SH
    to = oklab(target); Co = np.hypot(to[:, 1], to[:, 2]); uo = axis(to[:, 1:].copy(), Co)
    R, sh = np.zeros((n, 3, 3)), hue * 250 / (1 + 4 * Co)               # weights in OKLab
    R[:, 0, 0] = 100 / SL; R[:, 1, 1:] = uo * (250 / (1 + 11 * Co))[:, None]; R[:, 2, 1] = -uo[:, 1] * sh; R[:, 2, 2] = uo[:, 0] * sh
    dark = 1 + deep * np.exp(-(C / 12) ** 2) * np.clip((interp(T, np.array([[0, 0, 0, 1.]]))[0, 0] - L) / 3, 0, 1)
    rich = chroma - swing * (uo @ [np.cos(np.radians(142)), np.sin(np.radians(142))])   # greens need the least help
    ho = np.degrees(np.arctan2(to[:, 2], to[:, 1])) % 360
    bump = lambda centre, width: np.exp(-(((ho - centre + 180) % 360 - 180) / width) ** 2)
    rich = rich + red * bump(29, 30) + blue * bump(264, 22)
    Q[:, 1] *= rich[:, None]; R[:, 1] *= rich[:, None]
    Q[:, 0] *= dark[:, None]; R[:, 0] *= dark[:, None]
    Q *= np.sqrt(.5); R *= np.sqrt(.5)
    Lk = interp(T, np.array([[0, 0, 0, 1.]]))[0, 0]                      # the deepest greys keep their full ink
    ws = w_smooth * 1e4 * (1 - .98 * np.exp(-(C / 25) ** 2) * np.clip((Lk + 8 - L) / 8, 0, 1))

    def residual(x):
        v = interp(T, x); ov = oklab(v)
        return v, np.concatenate([np.einsum('nij,nj->ni', Q, v - target), np.einsum('nij,nj->ni', R, ov - to),
                                  (w_k * (x[:, 3] - kp))[:, None], (np.maximum(0, x.sum(1) - tac) * 100)[:, None]], 1)

    def slope(x, v):
        J, h = [], 1 / 32
        for k in range(4):
            hi, lo = x.copy(), x.copy()
            hi[:, k] = np.minimum(1, hi[:, k] + h); lo[:, k] = np.maximum(0, lo[:, k] - h)
            J.append((interp(T, hi) - interp(T, lo)) / (hi[:, k] - lo[:, k])[:, None])
        J, e, o0 = np.stack(J, -1), 1e-3, oklab(v)
        dO = np.stack([(oklab(v + e * np.eye(3)[i]) - o0) / e for i in range(3)], -1)
        out = np.concatenate([Q @ J, R @ (dO @ J), np.zeros((n, 2, 4))], 1)
        out[:, 6, 3] = w_k; out[:, 7] = np.where(x.sum(1) > tac, 100., 0)[:, None]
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
    return np.clip(x * np.minimum(1, tac / np.maximum(x.sum(1), 1e-9))[:, None], 0, 1)


# ---- ICC v2 file ---------------------------------------------------------------------------------------
def s15(v):
    return struct.pack('>i', int(round(v * 65536)))


def lut16(clut, n_in, n_out, grid):
    head = b'mft2' + bytes(4) + bytes([n_in, n_out, grid, 0]) + b''.join(s15(v) for v in np.eye(3).ravel())
    ramp, size, first = np.array([0, 65535], '>u2').tobytes(), 2, b''
    if n_in == 3:                                                       # L*100 is 65280: put white exactly on the last node
        u = np.arange(256) / 255
        ramp, size = np.round(u * 65535).astype('>u2').tobytes(), 256
        first = np.round(np.minimum(1, u * 255 / 254) * 65535).astype('>u2').tobytes()
    curves = first + ramp * (n_in - (1 if first else 0))
    ramp = np.array([0, 65535], '>u2').tobytes()
    return head + struct.pack('>HH', size, 2) + curves + np.round(np.clip(clut, 0, 1) * 65535).astype('>u2').tobytes() + ramp * n_out


def encode_lab(lab):                                                    # ICC v2 16-bit Lab
    return np.stack([lab[..., 0] * 652.8, (lab[..., 1] + 128) * 256, (lab[..., 2] + 128) * 256], -1) / 65535


def lab_grid():
    h = np.linspace(0, 1, LAB_GRID)
    L, a, b = np.meshgrid(h * 100, h * 65535 / 256 - 128, h * 65535 / 256 - 128, indexing='ij')
    return np.stack([L, a, b], -1).reshape(-1, 3)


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

    lab = lab_grid()                                                    # the profile's tables, for other software
    white = np.abs(lab - (100, 0, 0)).max(1) < 0.01
    colorimetric, perceptual = inks(lab, LAB_GRID), inks(scale_black(lab, black), LAB_GRID)
    colorimetric[white] = perceptual[white] = 0
    off = np.linalg.norm(interp(T, colorimetric) - lab, axis=1) > 3
    a2b = lut16(encode_lab(T), 4, 3, GRID)
    a2b_p = lut16(encode_lab(unscale_black(T, black)), 4, 3, GRID)
    b2a = lut16(colorimetric, 3, 4, LAB_GRID)
    os.makedirs(os.path.join(ROOT, 'src', 'profiles'), exist_ok=True)
    path = os.path.join(ROOT, 'src', 'profiles', p['id'] + '.icc')
    write_icc(path, p['name'], paper, [('A2B0', a2b_p), ('B2A0', lut16(perceptual, 3, 4, LAB_GRID)), ('A2B1', a2b),
              ('B2A1', b2a), ('A2B2', a2b), ('B2A2', b2a), ('gamt', lut16(off.astype(float), 3, 1, LAB_GRID))])
    os.makedirs(os.path.join(ROOT, 'build', 'cache'), exist_ok=True)
    np.savez(os.path.join(ROOT, 'build', 'cache', p['id'] + '.npz'), rgb2cmyk=rgb2cmyk, press=T, cmyk=cmyk, lab=rel)
    print(f"{p['id']}: black {np.round(ink * 100).astype(int)} L* {black[0]:.1f}, ink limit {p['tac'] * 100:.0f}%, {os.path.getsize(path) / 1e6:.2f} MB")


if __name__ == '__main__':
    for p in PROFILES:
        build(p)
