#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
下载 19 张 Pexels 词图 → 720×405 WebP（2026-12-10）。

为什么用 Pexels：许可为「Pexels License」——可商用、免授权、无需署名（我们仍然署名）。
图片直链走 images.pexels.com（本机可达；pexels.com 网页被 Cloudflare 挡）。
照片 ID 来自公开照片页（见 CREDITS 里的 page）。

用法: python .tools/fetch-pexels-word-images.py
"""
import io
import json
import os
import urllib.request
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
OUT = os.path.join(ROOT, 'src', 'assets', 'word-images')
os.makedirs(OUT, exist_ok=True)

W, H = 720, 405

# word: (photo_id, 作者, 照片页)
CREDITS = {
    'library': ('38323235', 'Pexels 用户（见照片页）', 'https://www.pexels.com/photo/38323235/'),
    'kitchen': ('15220867', 'Hiba Q. Omar', 'https://www.pexels.com/photo/15220867/'),
    'garden': ('37639780', 'Tobi & Chris', 'https://www.pexels.com/photo/37639780/'),
    'bridge': ('37948048', 'Liuuu _61', 'https://www.pexels.com/photo/37948048/'),
    'camera': ('12459002', 'Amar Preciado', 'https://www.pexels.com/photo/12459002/'),
    'mountain': ('34585923', 'Rino Adamo', 'https://www.pexels.com/photo/34585923/'),
    'river': ('18942292', 'Erva Nur', 'https://www.pexels.com/photo/18942292/'),
    'doctor': ('7653116', 'Pexels 用户（见照片页）', 'https://www.pexels.com/photo/7653116/'),
    'teacher': ('35745589', 'Ahmet Kurt', 'https://www.pexels.com/photo/35745589/'),
    'train': ('40297423', 'Glen Zi 加侖子', 'https://www.pexels.com/photo/40297423/'),
    'ticket': ('7310015', 'RDNE Stock project', 'https://www.pexels.com/photo/7310015/'),
    'window': ('3499125', 'Pexels 用户（见照片页）', 'https://www.pexels.com/photo/3499125/'),
    'breakfast': ('32334386', 'khezez | خزاز', 'https://www.pexels.com/photo/32334386/'),
    'market': ('1300975', 'Pexels 用户（见照片页）', 'https://www.pexels.com/photo/1300975/'),
    'museum': ('34136622', 'Fran Zaina', 'https://www.pexels.com/photo/34136622/'),
    'restaurant': ('27617913', 'Pexels 用户（见照片页）', 'https://www.pexels.com/photo/27617913/'),
    'luggage': ('7009459', 'Tima Miroshnichenko', 'https://www.pexels.com/photo/7009459/'),
    'laptop': ('34804002', 'Daniil Komov', 'https://www.pexels.com/photo/34804002/'),
    'passport': ('39356221', 'DΛVΞ GΛRCIΛ', 'https://www.pexels.com/photo/39356221/'),
}


def crop_16_9(im):
    w, h = im.size
    target = W / H
    if w / h > target:
        nw = int(h * target)
        im = im.crop(((w - nw) // 2, 0, (w - nw) // 2 + nw, h))
    else:
        nh = int(w / target)
        im = im.crop((0, (h - nh) // 2, w, (h - nh) // 2 + nh))
    return im.resize((W, H), Image.LANCZOS)


def fetch(pid):
    url = f'https://images.pexels.com/photos/{pid}/pexels-photo-{pid}.jpeg?auto=compress&cs=tinysrgb&w=1400'
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def main():
    meta = {}
    for word, (pid, credit, page) in CREDITS.items():
        dest = os.path.join(OUT, f'{word}.webp')
        if os.path.exists(dest):
            print('skip', word)
        else:
            try:
                raw = fetch(pid)
                im = Image.open(io.BytesIO(raw)).convert('RGB')
                crop_16_9(im).save(dest, 'WEBP', quality=78, method=6)
                print(f'{word}: {os.path.getsize(dest)//1024} KB')
            except Exception as e:  # noqa: BLE001
                print(f'FAIL {word}: {type(e).__name__} {e}')
                continue
        meta[word] = {
            'photoId': pid,
            'page': page,
            'credit': credit,
            'license': 'Pexels License（可商用、免授权、无需署名）',
            'src': f'https://images.pexels.com/photos/{pid}/pexels-photo-{pid}.jpeg',
        }
    with open(os.path.join(ROOT, 'deliverables', 'wordbooks', 'image-credits-pexels.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    print('credits ->', len(meta))
    missing = [w for w in CREDITS if not os.path.exists(os.path.join(OUT, f'{w}.webp'))]
    print('missing:', missing)


if __name__ == '__main__':
    main()
