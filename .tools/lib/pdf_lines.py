"""按**坐标**重建 PDF 每页的视觉行顺序。

用法: python pdf_lines.py <pdf> <out.json>

输出: {"pdf": "<abs path>", "pages": [{"page": 1, "lines": ["...", ...]}]}

为什么需要它（实测）：
  pypdf 默认的 `extract_text()` 给出的是**内容流顺序**，遇到图形对象就会乱。
  CAIE 9701/11 第 4 页因此把「表格题」排到了第 8 题前面 ⇒ 题号与题目整体错位 ⇒
  答案表对不上（实测 q7/q8/q9 三题的答案全部错位）。
  按 y 聚类、再按 x 排序，得到的才是读者看到的顺序；重建之后三科 MC 卷版式完全一致
  （题号在题目首行行首、选项字母在行首）。

注意：
  * pypdf 解析 CFF 字体时会往 stderr 打 fontTools 警告（不影响结果，别去 stdout）。
  * 这里**不做**行清洗（每个版式的清洗规则不同，属于共享的 Node 解析器的职责）。
"""
import json
import sys
import warnings

warnings.filterwarnings("ignore")

from pypdf import PdfReader  # noqa: E402


def main() -> int:
    pdf = sys.argv[1]
    out = sys.argv[2]
    reader = PdfReader(pdf)

    pages = []
    for pno, page in enumerate(reader.pages, start=1):
        frags = []

        def visitor(text, cm, tm, font_dict, font_size):
            t = text.strip()
            if not t:
                return
            frags.append((round(tm[5], 1), round(tm[4], 1), t))

        try:
            page.extract_text(visitor_text=visitor)
        except Exception as exc:  # noqa: BLE001 - 单页坏了不能整轮作废
            print(f"warn: page {pno} extract failed: {exc}", file=sys.stderr)

        # 按 y 聚类（同一行容差 2.5pt），行内按 x 排序
        frags.sort(key=lambda f: (-f[0], f[1]))
        lines = []
        cur_y = None
        cur = []
        for y, x, t in frags:
            if cur_y is None or abs(y - cur_y) <= 2.5:
                cur.append((x, t))
                cur_y = y if cur_y is None else cur_y
            else:
                lines.append(" ".join(t for _, t in sorted(cur)))
                cur = [(x, t)]
                cur_y = y
        if cur:
            lines.append(" ".join(t for _, t in sorted(cur)))
        pages.append({"page": pno, "lines": lines})

    with open(out, "w", encoding="utf-8") as fh:
        json.dump({"pdf": pdf, "pages": pages}, fh, ensure_ascii=False)
    print(f"wrote {out}: {len(pages)} pages")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
