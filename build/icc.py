"""Minimal ICC v2 reader for CMYK output profiles (mft2 / lut16Type tags).

Used at build time to evaluate a profile's A2B1 table (CMYK -> Lab, relative colorimetric) at full
16-bit precision. Pillow/lcms only return 8-bit Lab, which is too coarse (about 1 deltaE of rounding)
for the nearest-printable-colour search the web tool does.
"""
import struct
import numpy as np


class Lut16:
    def __init__(self, data, off):
        typ = data[off:off + 4]
        if typ != b'mft2':
            raise ValueError(f'unsupported tag type {typ!r}')
        self.inC, self.outC, self.grid = data[off + 8], data[off + 9], data[off + 10]
        self.matrix = np.array(struct.unpack('>9i', data[off + 12:off + 48]), float).reshape(3, 3) / 65536
        ni, no = struct.unpack('>HH', data[off + 48:off + 52])
        p = off + 52
        def u16(n):
            nonlocal p
            a = np.frombuffer(data, '>u2', n, p).astype(float) / 65535
            p += 2 * n
            return a
        self.inTab = u16(ni * self.inC).reshape(self.inC, ni)
        self.clut = u16(self.grid ** self.inC * self.outC).reshape((self.grid,) * self.inC + (self.outC,))
        self.outTab = u16(no * self.outC).reshape(self.outC, no)

    @staticmethod
    def _curve(tab, x):
        n = len(tab)
        return np.interp(x * (n - 1), np.arange(n), tab)

    def eval(self, x):
        """x: (..., inC) in 0..1 -> (..., outC) in 0..1 (encoded PCS values)."""
        x = np.asarray(x, float)
        shp = x.shape[:-1]
        x = x.reshape(-1, self.inC)
        y = np.stack([self._curve(self.inTab[i], x[:, i]) for i in range(self.inC)], -1)
        # multilinear interpolation in the CLUT (exact enough at build time; grid is fine)
        g = self.grid - 1
        pos = np.clip(y * g, 0, g)
        i0 = np.minimum(np.floor(pos).astype(int), g - 1)
        fr = pos - i0
        out = np.zeros((len(x), self.outC))
        for corner in range(2 ** self.inC):
            w = np.ones(len(x)); idx = []
            for d in range(self.inC):
                bit = (corner >> d) & 1
                w *= fr[:, d] if bit else (1 - fr[:, d])
                idx.append(i0[:, d] + bit)
            out += w[:, None] * self.clut[tuple(idx)]
        z = np.stack([self._curve(self.outTab[i], out[:, i]) for i in range(self.outC)], -1)
        return z.reshape(shp + (self.outC,))


def read_tags(path):
    data = open(path, 'rb').read()
    n = struct.unpack('>I', data[128:132])[0]
    tags = {}
    for i in range(n):
        sig, off, sz = struct.unpack('>4sII', data[132 + 12 * i:144 + 12 * i])
        tags[sig.decode('latin1')] = (off, sz)
    return data, tags


def cmyk_to_lab(path, cmyk01):
    """Relative-colorimetric CMYK (0..1) -> Lab (D50) using the profile's A2B1 table."""
    data, tags = read_tags(path)
    if data[20:24] != b'Lab ':
        raise ValueError('profile PCS must be Lab')
    v = Lut16(data, tags['A2B1'][0]).eval(cmyk01)
    # ICC v2 legacy 16-bit Lab encoding: L = v*65535/65280*100 ; a,b = v*65535/256 - 128
    L = v[..., 0] * 65535 / 65280 * 100
    a = v[..., 1] * 65535 / 256 - 128
    b = v[..., 2] * 65535 / 256 - 128
    return np.stack([L, a, b], -1)
