#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
dump-pdf.py —— 把 mark scheme PDF 的**原始几何**打出来（诊断用）。

用途：定位「按列索引取值会错位」的根因 —— 只看表格文本不够，
必须同时看**每个单元格的 x 坐标**（题号列是否竖排 / 合并单元格是否跨行）。

输出：stdout，UTF-8。

用法：
  python dump-pdf.py <pdf> [--pages 1-2] [--mode table|words|both] [--rows 40]
"""
import argparse
import sys

import pdfplumber


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('pdf')
    ap.add_argument('--pages', default='')
    ap.add_argument('--mode', default='both', choices=['table', 'words', 'both'])
    ap.add_argument('--rows', type=int, default=40)
    args = ap.parse_args()

    page_spec = []
    if args.pages:
        for part in args.pages.split(','):
            part = part.strip()
            if not part:
                continue
            if '-' in part:
                a, b = part.split('-', 1)
                page_spec.extend(range(int(a), int(b) + 1))
            else:
                page_spec.append(int(part))
    if not page_spec:
        page_spec = None

    with pdfplumber.open(args.pdf) as pdf:
        pages = [pdf.pages[i - 1] for i in page_spec] if page_spec else pdf.pages
        for pno, page in enumerate(pages, start=1):
            print('=' * 78)
            print('PAGE %d  size=(%s, %s)' % (pno, page.width, page.height))
            print('=' * 78)
            if args.mode in ('table', 'both'):
                tables = page.extract_tables()
                print('-- tables: %d' % len(tables))
                for ti, table in enumerate(tables):
                    print('  TABLE %d  rows=%d' % (ti, len(table)))
                    for ri, row in enumerate(table[: args.rows]):
                        cells = []
                        for cell in row:
                            if cell is None:
                                cells.append('<None>')
                            else:
                                txt = ' / '.join((cell or '').split('\n'))
                                cells.append(repr(txt))
                        print('    r%-3d %s' % (ri, ' | '.join(cells)))
            if args.mode in ('words', 'both'):
                words = page.extract_words()
                print('-- words: %d' % len(words))
                for w in words[: args.rows * 6]:
                    print('    x0=%-8.2f top=%-8.2f %r' % (w['x0'], w['top'], w['text']))
    return 0


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.exit(main())
