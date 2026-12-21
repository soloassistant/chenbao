#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
scan-pdf.py —— 逐页体检 mark scheme PDF（找「哪几页才是评分表」）。

每页打印：tables / words / lines / rects / curves 数量 + 第一张表的首行。
"""
import sys

import pdfplumber


def main() -> int:
    path = sys.argv[1]
    with pdfplumber.open(path) as pdf:
        print('PAGES=%d' % len(pdf.pages))
        for i, page in enumerate(pdf.pages, start=1):
            try:
                tables = page.extract_tables()
            except Exception as exc:  # noqa: BLE001
                tables = []
                print('  page %d table error: %s' % (i, exc))
            words = page.extract_words()
            first = ''
            if tables and tables[0]:
                cells = tables[0][0]
                first = ' | '.join(
                    repr(' / '.join((c or '').split('\n'))) if c is not None else '<None>'
                    for c in cells
                )
            print(
                'p%-3d tables=%-3d words=%-5d lines=%-4d rects=%-4d curves=%-4d  %s'
                % (i, len(tables), len(words), len(page.lines), len(page.rects),
                   len(page.curves), first[:220])
            )
    return 0


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.exit(main())
