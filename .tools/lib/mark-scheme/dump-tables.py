#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
dump-tables.py —— 把 PDF 里每张表的**单元格几何**打出来（x 坐标 + 文本）。

用途：定位「按列索引取值错位」的根因 ——
表头列数与正文行的列数不一致、题号单元格跨行合并、行里出现空洞（None），
都会让「第 i 列 = 题号」的假设失效。

用法：
  python dump-tables.py <pdf> [--pages 6-9] [--max-rows 40] [--settings table] [--json out.json]
"""
import argparse
import json
import sys

import pdfplumber


def cell_text(page, bbox):
    if bbox is None:
        return None
    x0, top, x1, bottom = bbox
    if x1 - x0 < 1 or bottom - top < 1:
        return ''
    crop = page.crop((x0, top, x1, bottom))
    try:
        txt = crop.extract_text(x_tolerance=1, y_tolerance=1)
    except Exception:  # noqa: BLE001
        txt = ''
    if not txt:
        return ''
    return txt.replace('\n', ' / ')


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('pdf')
    ap.add_argument('--pages', default='')
    ap.add_argument('--max-rows', type=int, default=40)
    ap.add_argument('--json', default='')
    args = ap.parse_args()

    pages = []
    if args.pages:
        for part in args.pages.split(','):
            part = part.strip()
            if '-' in part:
                a, b = part.split('-', 1)
                pages.extend(range(int(a), int(b) + 1))
            elif part:
                pages.append(int(part))

    out = []
    with pdfplumber.open(args.pdf) as pdf:
        for pno in (pages or range(1, len(pdf.pages) + 1)):
            page = pdf.pages[pno - 1]
            print('=' * 100)
            print('PAGE %d' % pno)
            tables = page.find_tables()
            for ti, table in enumerate(tables):
                print('-' * 100)
                print('TABLE %d bbox=%s rows=%d cols?=%s' % (
                    ti,
                    tuple(round(v, 2) for v in table.bbox),
                    len(table.rows),
                    len(table.columns),
                ))
                rows_out = []
                for ri, row in enumerate(table.rows[: args.max_rows]):
                    cells = row.cells
                    parts = []
                    for c in cells:
                        if c is None:
                            parts.append('<HOLE>')
                            continue
                        x0, top, x1, bottom = c
                        parts.append('[%.0f-%.0f y%.0f-%.0f] %r' % (
                            x0, x1, top, bottom, cell_text(page, c)))
                    print('  r%-3d %s' % (ri, '  ||  '.join(parts)))
                    rows_out.append({
                        'row': ri,
                        'cells': [None if c is None else {
                            'x0': round(c[0], 2), 'top': round(c[1], 2),
                            'x1': round(c[2], 2), 'bottom': round(c[3], 2),
                            'text': cell_text(page, c),
                        } for c in cells],
                    })
                out.append({'page': pno, 'table': ti,
                            'bbox': [round(v, 2) for v in table.bbox],
                            'rows': rows_out})
    if args.json:
        with open(args.json, 'w', encoding='utf-8') as fh:
            json.dump(out, fh, ensure_ascii=False, indent=1)
        print('WROTE %s' % args.json)
    return 0


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.exit(main())
