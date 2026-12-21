"""pdf_layout.py —— 提取 PDF 每页的**视觉行 + 坐标**（定位题面区域用）。

用法: python pdf_layout.py <pdf> <out.json>

输出: {"pdf": "...", "engine": "pdfplumber",
       "pages": [{"page": 1, "width": .., "height": ..,
                  "contentTop": .., "contentBottom": ..,
                  "lines": [{"text": "...", "x0": .., "x1": .., "top": .., "bottom": ..}, ...]}]}

为什么要有坐标
--------------
`pdf_lines.py` 只给行文本（够抽题面用）；但「把某道题的**图**裁出来」必须知道
它**在页面上的位置**（起止行 ⇒ 起止坐标）。含图/公式的题在文本层里是碎的，
只有给出坐标才能按区域渲染成 PNG。

⚠️ **contentTop / contentBottom 为什么不能只看文本行**（2026-12-13 实测）：
化学卷里「选项是结构式」的题，结构式的**化学键是画出来的**（矢量线/曲线），
不在文本层里 ⇒ 文本行的下边界比图形实际下边界**高 ~14pt**
（实测 9701/11 第 14 页：文本底 569.5，图形底 583.6）
⇒ 只按文本裁会把选项结构式的下半截**切掉**。
⇒ 这里把 `images / curves / rects / lines` 的包围盒一并算进内容边界。
"""
import json
import sys
import warnings

warnings.filterwarnings("ignore")

ROW_TOL = 3.0  # 行聚类容差（pt），与 pdf_lines.py 保持一致

HEADER_BAND = 0.06  # 页眉带（按页高比例）
FOOTER_BAND = 0.94  # 页脚带


def _graphic_bounds(page, height):
    """页面上**非文本对象**（图/曲线/矩形/线）的上下边界（已剔除页眉页脚带）。"""
    tops = []
    bottoms = []
    for name in ("images", "curves", "rects", "lines"):
        for obj in getattr(page, name, []) or []:
            top = obj.get("top")
            bottom = obj.get("bottom")
            if top is None or bottom is None:
                continue
            if top < height * HEADER_BAND or top > height * FOOTER_BAND:
                continue
            tops.append(float(top))
            bottoms.append(float(bottom))
    if not tops:
        return None
    return (min(tops), max(bottoms))


def main() -> int:
    if len(sys.argv) < 3:
        print("用法: python pdf_layout.py <pdf> <out.json>", file=sys.stderr)
        return 2
    pdf = sys.argv[1]
    out = sys.argv[2]
    try:
        import pdfplumber
    except ImportError:
        print(
            "缺 pdfplumber ⇒ 无法取版式坐标。装依赖：python -m pip install pdfplumber",
            file=sys.stderr,
        )
        return 3

    pages = []
    with pdfplumber.open(pdf) as doc:
        for pno, page in enumerate(doc.pages, start=1):
            words = page.extract_words(
                keep_blank_chars=False,
                use_text_flow=False,
                x_tolerance=1.5,
                y_tolerance=2.0,
            )
            rows = []
            for w in sorted(words, key=lambda w: (round(w["top"], 1), w["x0"])):
                top = round(w["top"], 1)
                if rows and abs(top - rows[-1]["top"]) <= ROW_TOL:
                    rows[-1]["words"].append(w)
                else:
                    rows.append({"top": top, "words": [w]})
            lines = []
            for r in rows:
                r["words"].sort(key=lambda w: w["x0"])
                lines.append(
                    {
                        "text": " ".join(w["text"] for w in r["words"]),
                        "x0": round(min(w["x0"] for w in r["words"]), 1),
                        "x1": round(max(w["x1"] for w in r["words"]), 1),
                        "top": round(min(w["top"] for w in r["words"]), 1),
                        "bottom": round(max(w["bottom"] for w in r["words"]), 1),
                        # 词级坐标：表格类文档（ms 的 Question/Answer/Marks/Guidance 四列）
                        # 必须按 x 切列才能抽结构 —— 只给整行的 x0/x1 不够用。
                        "words": [
                            {
                                "text": w["text"],
                                "x0": round(w["x0"], 1),
                                "x1": round(w["x1"], 1),
                                "top": round(w["top"], 1),
                                "bottom": round(w["bottom"], 1),
                            }
                            for w in r["words"]
                        ],
                    }
                )
            body = [
                l
                for l in lines
                if page.height * HEADER_BAND <= l["top"] <= page.height * FOOTER_BAND
            ]
            gfx = _graphic_bounds(page, page.height)
            tops = [l["top"] for l in body] + ([gfx[0]] if gfx else [])
            bottoms = [l["bottom"] for l in body] + ([gfx[1]] if gfx else [])
            pages.append(
                {
                    "page": pno,
                    "width": round(page.width, 1),
                    "height": round(page.height, 1),
                    "contentTop": round(min(tops), 1) if tops else 0,
                    "contentBottom": round(max(bottoms), 1) if bottoms else 0,
                    "lines": lines,
                }
            )

    with open(out, "w", encoding="utf-8") as fh:
        json.dump({"pdf": pdf, "engine": "pdfplumber", "pages": pages}, fh, ensure_ascii=False)
    print(f"wrote {out}: {len(pages)} pages")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
