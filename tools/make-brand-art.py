"""Renders the Bitcovex artwork in tools/brand-art/art.js into public/.

    python3 tools/make-brand-art.py              # all pictures
    python3 tools/make-brand-art.py earn tradfi  # only these drawings

Needs Google Chrome (set CHROME to its path if it is elsewhere) and Pillow.
"""
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image

TOOLS = Path(__file__).resolve().parent
PUBLIC = TOOLS.parent / 'public'
CHROME = os.environ.get('CHROME', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
APP = 'cdn/c4ca4238a0b923820dcc509a6f75849b/public/app/'
HOME = 'cdn/imgs/index-web/home/'
SSR = 'cdn/imgs/ssr-web-index/'

# (drawing, theme, file under public/, width, height)
PICTURES = [
    ('earn', 'dark', APP + '6423c485b2f84324b3824c3e1bd1c489.png', 800, 480),
    ('earn', 'light', 'images/light/earn.webp', 800, 480),
    ('tradfi', 'dark', 'cdn/imgs/market-web/tradfi/tradfi-poster.webp', 1920, 1080),
    ('phoneHome', 'dark', HOME + 'app_screen_v4.webp', 770, 936),
    ('phoneDownload', 'dark', SSR + 'app/app_screen_v2.png', 600, 1120),
    ('phoneHomeMobile', 'dark', HOME + 'app_bg_mobile_v3.webp', 1125, 1020),
    ('phoneHomeMobile', 'light', 'images/light/home-app-m.webp', 1125, 1020),
    ('phoneDownloadMobile', 'dark', SSR + 'app/app_mobile_v2.png', 1125, 1050),
    ('phoneDownloadMobile', 'light', 'images/light/download-phone-m.webp', 1125, 1050),
    ('shield', 'dark', HOME + 'shield_mobile.jpg', 842, 697),
    ('shield', 'light', 'images/light/home-shield.webp', 842, 697),
    ('shieldTall', 'dark', HOME + 'shield_v2.webp', 840, 1118),
    ('shieldWide', 'dark', HOME + 'security_v7.webp', 840, 318),
    ('referral', 'dark', SSR + 'referral/referral-home.webp', 1000, 1000),
    ('referral', 'light', 'images/light/referral-home.webp', 1000, 1000),
    ('heroMobile', 'dark', 'images/brand/hero-mockup.png', 1179, 960),
    ('affiliate', 'dark', APP + '2781183716154a3692654d33696d9b83.jpg', 864, 438),
    ('affiliate', 'light', 'images/light/promo-27811837.webp', 864, 438),
]

PAGE = """<!doctype html><meta charset="utf-8"><style>
{fonts}
html,body{{margin:0;padding:0;background:transparent;overflow:hidden}}svg{{display:block}}
</style><body><script src="{script}"></script></body>"""


def page(folder):
    fonts = ''.join(
        "@font-face{{font-family:BX;font-weight:{0};src:url('{1}')}}".format(
            weight, (PUBLIC / 'cdn/fe/font/HarmonyOS_Sans-{}.woff2'.format(weight)).as_uri())
        for weight in (400, 500, 700))
    path = Path(folder) / 'art.html'
    path.write_text(PAGE.format(fonts=fonts, script=(TOOLS / 'brand-art' / 'art.js').as_uri()))
    return path.as_uri()


def shoot(url, width, height, out, profile):
    # the window is made taller than the picture, then cut: headless Chrome keeps some of it for itself
    subprocess.run([CHROME, '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
                    '--allow-file-access-from-files', '--default-background-color=00000000', '--virtual-time-budget=4000',
                    '--user-data-dir=' + profile, '--window-size={},{}'.format(width, height + 200),
                    '--screenshot=' + str(out), url], check=True, capture_output=True, timeout=90)
    return Image.open(out).convert('RGBA').crop((0, 0, width, height))


def save(im, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    clear = im.getchannel('A').getextrema()[0] < 255
    if not clear:
        im = im.convert('RGB')
    if target.suffix == '.webp':
        im.save(target, quality=90, method=6)
    elif target.suffix == '.jpg':
        im.convert('RGB').save(target, quality=90, optimize=True)
    else:
        im.save(target, optimize=True)


def main(wanted):
    with tempfile.TemporaryDirectory() as folder:
        url = page(folder)
        for art, theme, rel, width, height in PICTURES:
            if wanted and art not in wanted:
                continue
            im = shoot('{}?art={}&theme={}'.format(url, art, theme), width, height,
                       Path(folder) / 'shot.png', str(Path(folder) / 'profile'))
            save(im, PUBLIC / rel)
            print(rel, width, 'x', height)


if __name__ == '__main__':
    main(sys.argv[1:])
