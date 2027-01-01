"""Turns the flat sample forms into phone photos: tilted on a table, folded, in a shadow, a little out of focus.

The corners of the paper are written down, so that finding the page can be measured against the truth.
Run after make_forms.py: python3 bench/make_photos.py  (needs numpy and Pillow)
"""
import json, pathlib
import numpy as np
from PIL import Image, ImageFilter

ROOT = pathlib.Path(__file__).resolve().parent.parent
W, H = 1500, 2000


def coefficients(corners, w, h):
    """From photo pixels back to page pixels."""
    rows, right = [], []
    for (x, y), (u, v) in zip(corners, [(0, 0), (w, 0), (w, h), (0, h)]):
        rows += [[x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]]
        right += [u, v]
    return np.linalg.solve(np.array(rows, float), np.array(right, float))


def table(rng, colour, grain):
    y, x = np.mgrid[0:H, 0:W].astype(np.float32)
    wave = np.sin(y / 23 + 3 * np.sin(x / 310) + rng.normal(0, .15, (H, 1))) * grain + np.sin(y / 7.3 + np.sin(x / 90)) * grain * .4
    return np.array(colour, np.float32)[None, None] + wave[..., None] + rng.normal(0, 5, (H, W, 1))


def photo(name, corners, colour, grain, shadow, folds, warmth, blur, seed):
    rng = np.random.default_rng(seed)
    page = Image.open(ROOT / f'public/forms/{name}.jpg').convert('RGB')
    a = np.asarray(page, np.float32)
    h, w = a.shape[:2]
    shade = np.ones((h, w), np.float32)
    for across, where, depth in folds:  # a fold is bright on one side and dark on the other
        d = (np.arange(w if across else h) - where * (w if across else h)) / (w * .03)
        line = 1 - depth * np.exp(-np.maximum(d, 0) * 1.2) * (d >= 0) + depth * .35 * np.exp(-np.maximum(-d, 0) * 1.2) * (d < 0)
        shade *= line[None, :] if across else line[:, None]
    page = Image.fromarray((a * shade[..., None]).clip(0, 255).astype('uint8'))
    k = coefficients(corners, w, h)
    laid = np.asarray(page.transform((W, H), Image.PERSPECTIVE, k, Image.BICUBIC), np.float32)
    mask = np.asarray(Image.new('L', (w, h), 255).transform((W, H), Image.PERSPECTIVE, k, Image.BILINEAR).filter(ImageFilter.GaussianBlur(1)), np.float32)[..., None] / 255
    under = np.asarray(Image.fromarray((mask[..., 0] * 255).astype('uint8')).transform((W, H), Image.AFFINE, (1, 0, -14, 0, 1, -18)).filter(ImageFilter.GaussianBlur(16)), np.float32)[..., None] / 255
    scene = table(rng, colour, grain) * (1 - .45 * under) * (1 - mask) + laid * mask
    y, x = np.mgrid[0:H, 0:W].astype(np.float32)
    (ax, ay, c, soft, dark) = shadow  # the shadow of a hand and phone, with a soft edge
    scene *= (1 - dark / (1 + np.exp(-(ax * x / W + ay * y / H - c) / soft)))[..., None]
    scene *= np.array(warmth, np.float32)
    out = Image.fromarray(scene.clip(0, 255).astype('uint8')).filter(ImageFilter.GaussianBlur(blur))
    noisy = np.asarray(out, np.float32) + rng.normal(0, 4, (H, W, 3))
    Image.fromarray(noisy.clip(0, 255).astype('uint8')).save(ROOT / f'public/forms/{name}-photo.jpg', quality=80)
    return {'form': name, 'corners': corners}


if __name__ == '__main__':
    made = [
        photo('bank', [[210, 190], [1262, 128], [1405, 1790], [96, 1868]], (122, 84, 52), 9, (1, .8, .95, .06, .42), [(False, .5, .22)], (1, .96, .86), 1.0, 1),
        photo('pension', [[330, 150], [1395, 330], [1120, 1900], [60, 1610]], (70, 78, 92), 5, (-1, .6, -.25, .09, .38), [(False, .33, .2), (False, .66, .16)], (.97, .98, 1), .9, 2),
        photo('clinic', [[150, 300], [1330, 215], [1290, 1800], [230, 1735]], (150, 120, 96), 7, (.3, 1, .75, .05, .5), [(True, .5, .24), (False, .5, .2)], (1, .93, .8), 1.1, 3),
    ]
    (ROOT / 'public/bench-data/photos.json').write_text(json.dumps(made))
    bank = Image.open(ROOT / 'public/forms/bank-photo.jpg')
    bank.crop((0, 60, W, 60 + int(W * 1.15))).resize((320, 368)).save(ROOT / 'public/forms/bank-photo-small.jpg', quality=80)
