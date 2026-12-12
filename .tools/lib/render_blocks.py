#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""render_blocks.py —— 把「题面区域」渲染成 PNG（pypdfium2，纯 wheel，不需要 Ghostscript）。

用法:
    python render_blocks.py <pdf> <blocks.json> <out_dir> [--scale 2.0] [--prefix q]

blocks.json: {"blocks": [{"no": 10, "page": 5, "bbox": {"x0":..,"x1":..,"top":..,"bottom":..}}, ...]}

输出: <out_dir>/q-<no>.png（题号命名），并打印每张图的字节数。

坐标系换算
----------
pdfplumber 的坐标：原点在**页面左上**，top 向下增长（单位 pt）。
pypdfium2 的坐标：原点在**页面左下**，y 向上增长（单位 pt）。
⇒ PDF 坐标 = (x0, pageHeight - bottom, x1, pageHeight - top)
"""
import json
import os
import sys


def main() -> int:
    if len(sys.argv) < 4:
        print("用法: python render_blocks.py <pdf> <blocks.json> <out_dir> [--scale 2.0]", file=sys.stderr)
        return 2
    pdf_path = sys.argv[1]
    blocks_path = sys.argv[2]
    out_dir = sys.argv[3]
    scale = 2.0
    prefix = "q"
    if "--scale" in sys.argv:
        scale = float(sys.argv[sys.argv.index("--scale") + 1])
    if "--prefix" in sys.argv:
        prefix = sys.argv[sys.argv.index("--prefix") + 1]

    try:
        import pypdfium2 as pdfium
    except ImportError:
        print("缺 pypdfium2 ⇒ 无法渲染。装依赖：python -m pip install pypdfium2", file=sys.stderr)
        return 3

    with open(blocks_path, encoding="utf-8") as fh:
        blocks = json.load(fh).get("blocks", [])
    os.makedirs(out_dir, exist_ok=True)

    pdf = pdfium.PdfDocument(pdf_path)
    try:
        for b in blocks:
            page_no = int(b["page"])
            if page_no < 1 or page_no > len(pdf):
                print(f"  ! Q{b['no']} 页码越界（{page_no}），跳过")
                continue
            page = pdf[page_no - 1]
            w, h = page.get_size()  # pt

            def render_part(pg_no, box):
                pg = pdf[pg_no - 1]
                pw, ph = pg.get_size()
                x0 = max(0.0, float(box["x0"]))
                x1 = min(pw, max(x0 + 1.0, float(box["x1"])))
                top = max(0.0, float(box["top"]))
                bottom = min(ph, max(top + 1.0, float(box["bottom"])))
                # ⚠️ pypdfium2 的 crop 是「四边**裁掉**多少」，顺序 (left, bottom, right, top)，
                #    且 bottom/top 是按 **PDF 坐标**（原点在左下）说的：bottom = 从页面底边往上裁，
                #    top = 从页面顶边往下裁。渲染结果再翻转到左上原点。
                #    实测：把 pdfplumber 的 (top,bottom) 直接塞进 crop[1]/crop[3] 会取到错位的区域
                #    （第一次渲染把第 9 题取成了第 10 题的表格 ⇒ 肉眼才发现）。
                crop = (x0, ph - bottom, pw - x1, top)
                return pg.render(scale=scale, crop=crop).to_pil()

            img = render_part(page_no, b["bbox"])
            cont = b.get("continuation")
            if cont:
                img2 = render_part(int(cont["page"]), cont["bbox"])
                from PIL import Image
                canvas = Image.new("RGB", (max(img.width, img2.width), img.height + img2.height), "white")
                canvas.paste(img, (0, 0))
                canvas.paste(img2, (0, img.height))
                img = canvas
            out = os.path.join(out_dir, f"{prefix}-{b['no']}.png")
            img.save(out, format="PNG", optimize=True)
            note = "（跨页，已拼接）" if cont else ""
            print(f"  Q{b['no']}  p{page_no}{note}  {img.width}x{img.height}px  {os.path.getsize(out)} B  -> {out}")
    finally:
        pdf.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
