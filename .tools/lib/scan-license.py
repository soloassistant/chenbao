# -*- coding: utf-8 -*-
"""scan-license.py —— 扫描 PDF 全文里的「禁止再托管 / 可追溯」声明。
与 CAIE 那批同一标准（此前 papacambridge 副本内明文写着再托管禁令 ⇒ 不可自托管）。

用法: python scan-license.py <pdf>
输出: 单行 JSON {"checked": true, "hits": ["..."]}
"""
import json
import re
import sys

import pdfplumber

PAT = re.compile(
    r"(re-?hosting|re-?upload|mirroring|unauthorised|unauthorized|traceable|trace\s*id|"
    r"copyright\s+violation|do not\s+(?:re-?host|re-?upload|mirror)|"
    r"未经.{0,6}授权|禁止.{0,6}(?:转载|复制|转存|镜像)|版权所有.{0,10}必究)",
    re.I,
)


def main():
    path = sys.argv[1]
    chunks = []
    try:
        with pdfplumber.open(path) as pdf:
            for page in pdf.pages:
                chunks.append(page.extract_text() or "")
    except Exception as e:  # 打不开就当「没扫出来」，但要如实说
        print(json.dumps({"checked": False, "hits": [], "error": str(e)[:160]}, ensure_ascii=False))
        return
    text = "\n".join(chunks)
    hits = []
    for m in PAT.finditer(text):
        s = max(0, m.start() - 80)
        e = min(len(text), m.end() + 80)
        snippet = text[s:e].replace("\n", " | ")
        if snippet not in hits:
            hits.append(snippet)
    print(json.dumps({"checked": True, "pages": len(chunks), "chars": len(text), "hits": hits}, ensure_ascii=False))


if __name__ == "__main__":
    main()
