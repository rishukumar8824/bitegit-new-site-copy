"""Makes the bright-theme versions of artwork that was drawn for a black page.

    python3 tools/make-light-art.py

Reads from public/, writes WebP files to public/images/light/. The file list here
must match LIGHT_ART in public/theme-light.js.
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

PUBLIC = Path(__file__).resolve().parent.parent / 'public'
OUT = PUBLIC / 'images' / 'light'
APP = 'cdn/c4ca4238a0b923820dcc509a6f75849b/public/app/'
SURFACE = np.array([246, 247, 249]) / 255  # card colour on the bright page
WHITE = np.array([1.0, 1.0, 1.0])


def load(rel):
    im = Image.open(PUBLIC / rel).convert('RGBA')
    a = np.asarray(im).astype(np.float64) / 255
    return a[..., :3], a[..., 3]


def save(name, rgb, alpha=None):
    OUT.mkdir(parents=True, exist_ok=True)
    data = np.clip(rgb * 255 + 0.5, 0, 255).astype(np.uint8)
    if alpha is not None:
        data = np.dstack([data, np.clip(alpha * 255 + 0.5, 0, 255).astype(np.uint8)])
    Image.fromarray(data).save(OUT / (name + '.webp'), quality=90, method=6)
    print(name, data.shape[1], 'x', data.shape[0])


def glow_on(bg, rgb):
    """Light drawn on black, repainted on a bright page: black becomes bg, colour stays."""
    v = rgb.max(axis=2, keepdims=True)
    chroma = v - rgb.min(axis=2, keepdims=True)
    hue = rgb / np.maximum(v, 1e-6)
    # coloured light keeps its strength; grey haze turns into a faint grey shadow
    sat = chroma / np.maximum(v, 1e-6)
    colour = bg * (1 - v) + hue * v
    haze = bg * (1 - 0.22 * v)
    w = np.clip((sat - 0.12) / 0.35, 0, 1)
    return haze * (1 - w) + colour * w


def objects(rgb, threshold, smallest=0.002, grow=1):
    """Soft mask of the solid objects standing on a black background."""
    v = ndimage.gaussian_filter(rgb.max(axis=2), 1)
    mask = v > threshold
    mask = ndimage.binary_closing(np.pad(mask, 12), iterations=5)[12:-12, 12:-12]
    mask = ndimage.binary_fill_holes(mask)
    mask = ndimage.binary_opening(mask, iterations=2)
    labels, count = ndimage.label(mask)
    if count:
        sizes = ndimage.sum_labels(mask, labels, range(1, count + 1))
        keep = 1 + np.flatnonzero(sizes >= smallest * mask.size)
        mask = np.isin(labels, keep)
    if grow:
        mask = ndimage.binary_dilation(mask, iterations=grow)
    return ndimage.gaussian_filter(mask.astype(np.float64), 1.2)[..., None]


def render(rel, name, threshold=0.16, bg=WHITE, fade_bottom=0.0, smallest=0.002):
    """A 3D picture on black: objects stay as drawn, everything around them turns bright."""
    rgb, a = load(rel)
    rgb = rgb * a[..., None]
    mask = objects(rgb, threshold, smallest)
    if fade_bottom:  # reflections under the objects melt into the page
        h = rgb.shape[0]
        ramp = np.clip((h - 1 - np.arange(h)) / (h * fade_bottom), 0, 1)[:, None, None]
        mask = mask * ramp
        rgb_bg = glow_on(bg, rgb * ramp)
    else:
        rgb_bg = glow_on(bg, rgb)
    save(name, rgb * mask + rgb_bg * (1 - mask))


def backdrop(rel, name, strength=0.85, top=WHITE):
    """Dark decorative backgrounds (waves, sheen): the same shapes in pale grey."""
    rgb, a = load(rel)
    out = np.clip(top - rgb * strength - 0.015, 0, 1)
    save(name, out, a if a.min() < 1 else None)


def sheen(rel, name):
    """Half-transparent dark card faces become pale card faces."""
    rgb, a = load(rel)
    lum = rgb.mean(axis=2, keepdims=True)
    out = np.clip(SURFACE - (lum - lum.min()) * 0.35, 0, 1)
    save(name, out, a)


def phone(cut, name, size, scale, offset):
    """The see-through phone cut-out placed where the dark mobile picture has it."""
    im = Image.open(PUBLIC / cut).convert('RGBA')
    im = im.resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS)
    page = Image.new('RGBA', size, (255, 255, 255, 255))
    page.paste(im, offset, im)
    save(name, np.asarray(page.convert('RGB')).astype(np.float64) / 255)


# Outlines of the coin, the two figures and the three stands on the partner banner,
# traced on the desktop picture (from its point 960,300) and on the phone picture.
STAGE = {
    'desktop': [
        [(120, 697), (270, 676), (450, 678), (583, 697), (583, 712), (560, 716), (618, 727), (618, 950), (84, 950), (84, 724), (150, 716), (120, 708)],
        [(292, 510), (407, 510), (390, 550), (421, 576), (441, 625), (431, 680), (390, 702), (300, 702), (268, 676), (258, 630), (275, 580), (307, 549)],
        [(703, 591), (850, 572), (1012, 569), (1219, 591), (1219, 614), (1140, 623), (1140, 632), (1269, 644), (1269, 666), (1200, 672), (1319, 679), (1319, 950),
         (603, 950), (603, 679), (700, 668), (650, 659), (650, 642), (780, 627), (780, 620), (703, 609)],
        [(848, 440), (870, 390), (920, 354), (980, 343), (1031, 351), (1066, 385), (1083, 430), (1071, 490), (1040, 541), (990, 573), (930, 581), (884, 561), (854, 520), (846, 480)],
        [(1305, 730), (1480, 698), (1700, 700), (1839, 728), (1839, 950), (1305, 950)],
        [(1519, 573), (1527, 545), (1546, 527), (1570, 522), (1596, 529), (1614, 548), (1620, 573), (1612, 600), (1592, 619), (1615, 628), (1650, 655), (1668, 695),
         (1668, 718), (1630, 733), (1520, 734), (1472, 720), (1476, 690), (1492, 654), (1526, 629), (1552, 619), (1529, 601)],
    ],
    'mobile': [
        [(15, 675), (110, 660), (220, 660), (318, 672), (318, 683), (298, 690), (328, 693), (328, 900), (0, 900), (0, 692), (40, 687), (15, 683)],
        [(126, 555), (203, 555), (193, 580), (212, 598), (226, 630), (218, 661), (190, 679), (134, 679), (109, 661), (104, 631), (117, 601), (139, 581)],
        [(394, 607), (500, 593), (610, 593), (728, 607), (728, 623), (675, 628), (675, 634), (762, 640), (762, 656), (720, 660), (793, 665), (793, 900),
         (327, 900), (327, 665), (390, 656), (358, 649), (358, 637), (445, 628), (445, 622), (394, 616)],
        [(486, 525), (499, 489), (530, 457), (570, 446), (606, 454), (629, 478), (641, 510), (633, 546), (605, 579), (560, 601), (519, 596), (494, 570)],
        [(781, 692), (890, 672), (1030, 674), (1125, 691), (1125, 900), (781, 900)],
        [(921, 595), (927, 574), (953, 563), (979, 573), (986, 595), (975, 620), (985, 632), (1005, 650), (1018, 675), (1018, 692), (990, 701), (920, 701),
         (891, 691), (895, 668), (910, 645), (935, 630), (933, 620)],
    ],
}


def stage(rel, name, outlines, origin, floor):
    """The partner banner: the light wall is repainted on white, the objects stay as drawn."""
    rgb, _ = load(rel)
    h, w = rgb.shape[:2]
    big = Image.new('L', (w * 2, h * 2), 0)
    draw = ImageDraw.Draw(big)
    for shape in STAGE[outlines]:
        draw.polygon([((x + origin[0]) * 2, (y + origin[1]) * 2) for x, y in shape], fill=255)
    mask = np.asarray(big.resize((w, h), Image.LANCZOS)).astype(np.float64)[..., None] / 255
    # the stands and the wall behind them sink into the page towards the bottom
    ramp = np.clip((h * floor[1] - np.arange(h)) / (h * (floor[1] - floor[0])), 0, 1)[:, None, None]
    ramp = ramp * ramp * (3 - 2 * ramp)
    wall = glow_on(WHITE, rgb * ramp)
    mask = mask * ramp
    save(name, rgb * mask + wall * (1 - mask))


# Outlines on the desktop home picture: the two logo tiles, the coins, the barrel, the bars.
HERO = [
    [(366, 224), (376, 211), (480, 184), (497, 187), (506, 195), (548, 278), (547, 292), (539, 301), (446, 337), (429, 336), (419, 328), (365, 240)],
    [(580, 405), (589, 378), (613, 348), (650, 324), (690, 313), (726, 319), (748, 343), (753, 372), (800, 373), (835, 383), (836, 464), (800, 462), (760, 461),
     (710, 466), (665, 466), (640, 473), (606, 466), (585, 437)],
    [(840, 64), (852, 49), (900, 35), (985, 30), (1070, 35), (1120, 49), (1133, 64), (1128, 82), (1128, 184), (1136, 197), (1128, 214), (1128, 340), (1137, 355),
     (1128, 370), (1127, 464), (1090, 462), (1040, 458), (990, 462), (940, 458), (890, 459), (838, 462), (838, 370), (832, 355), (840, 340), (840, 214),
     (833, 199), (841, 184), (841, 82)],
    [(1092, 432), (1096, 408), (1128, 384), (1155, 376), (1162, 346), (1204, 339), (1227, 284), (1236, 279), (1321, 278), (1343, 295), (1337, 314), (1343, 309),
     (1380, 311), (1427, 320), (1429, 330), (1450, 338), (1489, 466), (1486, 486), (1440, 478), (1392, 484), (1378, 470), (1340, 468), (1290, 470), (1240, 462),
     (1190, 460), (1140, 466), (1095, 462)],
    [(1569, 189), (1581, 187), (1658, 214), (1664, 225), (1646, 310), (1636, 320), (1620, 318), (1545, 296), (1539, 284), (1553, 199)],
]


def hero(rel, name):
    """The desktop home picture: pale pipes, bright page, objects and sign-up box as drawn."""
    rgb, _ = load(rel)
    h, w = rgb.shape[:2]
    big = Image.new('L', (w * 2, h * 2), 0)
    draw = ImageDraw.Draw(big)
    for shape in HERO:
        draw.polygon([(x * 2, y * 2) for x, y in shape], fill=255)
    for box in [(592, 582, 1374, 649), (1386, 582, 1508, 649)]:
        draw.rounded_rectangle([v * 2 for v in box], radius=20, fill=255)
    mask = np.asarray(big.resize((w, h), Image.LANCZOS)).astype(np.float64)[..., None] / 255
    lum = (rgb @ np.array([0.299, 0.587, 0.114]))[..., None]
    around = np.clip(0.995 - lum * 0.95, 0.72, 1) * np.array([0.992, 0.995, 1.0])
    # a thin frame so the white sign-up box stays visible on the bright page
    out = rgb * mask + around * (1 - mask)
    framed = Image.fromarray((np.clip(out, 0, 1) * 255 + 0.5).astype(np.uint8))
    ImageDraw.Draw(framed).rounded_rectangle((591, 581, 1375, 650), radius=11, outline=(190, 193, 200), width=2)
    save(name, np.asarray(framed).astype(np.float64) / 255)


def soft_render(rel, name, spread, low, span, fade_bottom=0.0):
    """Like render, for glowing pictures: the edges fade out instead of being cut."""
    rgb, a = load(rel)
    v = ndimage.gaussian_filter(rgb.max(axis=2), spread)
    mask = np.clip((v - low) / span, 0, 1)
    mask = mask * mask * (3 - 2 * mask)
    # where the picture is nearly black the page shows through, so no muddy halo is left
    near = np.clip((ndimage.gaussian_filter(rgb.max(axis=2), 3) - 0.02) / 0.22, 0, 1)
    mask = mask * (near + (1 - near) * np.clip(mask * 2 - 1, 0, 1))
    solid = objects(rgb, 0.34, grow=0)[..., 0]
    mask = np.maximum(mask, solid)[..., None]
    if fade_bottom:
        h = rgb.shape[0]
        ramp = np.clip((h - 1 - np.arange(h)) / (h * fade_bottom), 0, 1)[:, None, None]
        mask = mask * ramp
        around = glow_on(WHITE, rgb * ramp)
    else:
        around = glow_on(WHITE, rgb)
    save(name, rgb * mask + around * (1 - mask))


def split_column(rgb, lo=0.52, hi=0.74):
    """The emptiest column between the lettering and the artwork of a promo card."""
    ink = (rgb.max(axis=2) > 0.25).sum(axis=0).astype(np.float64)
    ink = ndimage.uniform_filter1d(ink, 7)
    a, b = int(len(ink) * lo), int(len(ink) * hi)
    quiet = np.flatnonzero(ink[a:b] <= ink[a:b].min() + 1)
    return a + int(quiet[-1])


def promo(rel, name):
    """Promo cards with lettering baked in: dark lettering on a bright card."""
    rgb, _ = load(rel)
    x = split_column(rgb)
    out = np.empty_like(rgb)

    left = rgb[:, :x]
    v = left.max(axis=2, keepdims=True)
    sat = (v - left.min(axis=2, keepdims=True)) / np.maximum(v, 1e-6)
    grey = SURFACE * (1 - np.clip(v * 1.08, 0, 1)) + 0.07 * np.clip(v * 1.08, 0, 1)
    hue = left / np.maximum(v, 1e-6)
    orange = SURFACE * (1 - v) + (hue * np.array([0.94, 0.88, 0.8])) * v
    w = np.clip((sat - 0.2) / 0.4, 0, 1)
    out[:, :x] = grey * (1 - w) + orange * w

    right = rgb[:, x:]
    mask = objects(right, 0.2, smallest=0.001)
    out[:, x:] = right * mask + glow_on(SURFACE, right) * (1 - mask)
    save(name, out)


if __name__ == '__main__':
    land = 'cdn/imgs/landing-web/affiliate/'
    stage(land + 'banner.webp', 'affiliate-banner', 'desktop', (960, 300), (0.80, 0.99))
    stage(land + 'H5-3x.webp', 'affiliate-banner-m', 'mobile', (0, 0), (0.80, 0.98))
    backdrop(land + 'BG.png', 'affiliate-bg')
    backdrop(land + 'BG-h5.png', 'affiliate-bg-m')
    sheen(land + 'light.png', 'affiliate-card')
    sheen(land + 'light-h5.png', 'affiliate-card-m')

    render('cdn/imgs/ssr-web-index/referral/referral-home.webp', 'referral-home', fade_bottom=0.3)

    app = 'cdn/imgs/ssr-web-index/app/'
    backdrop(app + 'app_bg.png', 'download-bg', strength=0.9)
    phone(app + 'app_screen_v2.png', 'download-phone-m', (1125, 1050), 1.0, (267, -30))

    hero('images/brand/hero-banner-desktop.webp', 'home-hero')

    home = 'cdn/imgs/index-web/home/'
    render(home + 'shield_mobile.jpg', 'home-shield', threshold=0.2)
    backdrop(home + 'app_bg_v2.webp', 'home-app-bg', strength=0.9)
    phone(home + 'app_screen_v4.webp', 'home-app-m', (1125, 1020), 1.09, (87, 0))

    render('cdn/imgs/market-web/how-to-buy/banner.webp', 'how-to-buy', threshold=0.14, fade_bottom=0.15)

    about = 'cdn/imgs/index-web/about-us/'
    soft_render(about + 'banner-pc.png', 'about-banner', spread=14, low=0.015, span=0.12)
    render(about + 'floor-pc.png', 'about-floor', threshold=0.14, fade_bottom=0.34)
    backdrop(about + 'secure-bc-new.png', 'about-secure-bg', strength=0.8)
    backdrop(about + 'special-bc-new.png', 'about-special-bg', strength=0.8)

    for i, jpg in enumerate(['20be654c75644e5aa6101a0bfa338111', '2781183716154a3692654d33696d9b83',
                             '6bc870c149d54f1d93e043669f9523a9', 'cf3616c3be9c4f16a9b7d13410a883d3',
                             'f93036ad0f7b4b54a0062a7dade174cd']):
        promo(APP + jpg + '.jpg', 'promo-' + jpg[:8])
