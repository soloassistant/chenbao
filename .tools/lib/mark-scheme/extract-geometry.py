#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
extract-geometry.py —— 把 PDF 的**文字几何**导成 JSON（给 Node 侧的解析器用）。

为什么导「几何」而不是「表格」：
  · Edexcel 的评分标准 PDF **没有表格线**（lines=0，边框全是 rects），
    pdfplumber 的 `extract_tables()` 遇到**嵌套表**（题面里的答案网格）会把外层行
    切成 9 列、到处是空洞 ⇒ **按列索引取值必然张冠李戴**（实测：见 report）。
  · 表格单元格还会把跨行合并单元格的文字**重复**抄进每一行。
  ⇒ 只导「词 + 坐标」，列归属与题号一律在 Node 侧用**坐标聚类 + 题号模式**判定。

输出 JSON：
  { "file": "...", "pages": [ { "page": 1, "width": .., "height": ..,
                               "words": [ { "t": "..", "x0": .., "x1": ..,
                                            "top": .., "bottom": .. } ] } ] }

用法：
  python extract-geometry.py <pdf> <out.json>
"""
import json
import os
import sys

import pdfplumber


def main() -> int:
    if len(sys.argv) < 3:
        print('usage: extract-geometry.py <pdf> <out.json>', file=sys.stderr)
        return 2
    src, dst = sys.argv[1], sys.argv[2]
    pages = []
    with pdfplumber.open(src) as pdf:
        for pno, page in enumerate(pdf.pages, start=1):
            words = []
            for w in page.extract_words(keep_blank_chars=False, use_text_flow=False):
                t = w.get('text', '')
                if not t or not t.strip():
                    continue
                words.append({
                    't': t,
                    'x0': round(float(w['x0']), 2),
                    'x1': round(float(w['x1']), 2),
                    'top': round(float(w['top']), 2),
                    'bottom': round(float(w['bottom']), 2),
                })
            tables = []
            try:
                found = page.find_tables()
            except Exception:  # noqa: BLE001
                found = []
            for table in found:
                cols = []
                for c in table.columns:
                    if isinstance(c, dict):
                        cols.append(round(float(c['x0']), 2))
                    elif isinstance(c, (tuple, list)) and len(c) >= 2:
                        cols.append(round(float(c[0]), 2))
                row0 = []
                if table.rows:
                    for cell in table.rows[0].cells:
                        if cell is None:
                            row0.append(None)
                            continue
                        x0, top, x1, bottom = cell
                        text = ''
                        try:
                            text = page.crop((x0, top, x1, bottom)).extract_text(
                                x_tolerance=1, y_tolerance=1) or ''
                        except Exception:  # noqa: BLE001
                            text = ''
                        row0.append({
                            'x0': round(float(x0), 2),
                            'x1': round(float(x1), 2),
                            'top': round(float(top), 2),
                            'bottom': round(float(bottom), 2),
                            'text': ' / '.join(text.split('\n')).strip(),
                        })
                tables.append({
                    'bbox': [round(float(v), 2) for v in table.bbox],
                    'cols': cols,
                    'row0': row0,
                })
            pages.append({
                'page': pno,
                'width': round(float(page.width), 2),
                'height': round(float(page.height), 2),
                'words': words,
                'tables': tables,
            })
    payload = {
        'file': os.path.basename(src),
        'source': src.replace('\\', '/'),
        'pageCount': len(pages),
        'pages': pages,
    }
    tmp = dst + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(payload, fh, ensure_ascii=False)
    os.replace(tmp, dst)
    print('OK %s pages=%d bytes=%d' % (dst, len(pages), os.path.getsize(dst)))
    return 0


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.exit(main())
