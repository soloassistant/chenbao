"""按**字级坐标**重建 PDF 每页的视觉行顺序。

用法: python pdf_lines.py <pdf> <out.json>

输出: {"pdf": "<abs path>", "engine": "pdfplumber", "pages": [{"page": 1, "lines": ["...", ...]}]}

为什么不用 pypdf 的文本矩阵（历史实现，见下）
------------------------------------------------
pypdf 的 `visitor_text` 是**每个 show_text 操作**调一次；同一个文本对象里的多个
run 共享同一个文本矩阵 `tm` ⇒ 多个 run 的 `tm[4]`（x 坐标）**完全相同** ⇒ 行内
排序退化成**内容流顺序**（`sorted()` 是稳定排序）。

对官方原件（cambridgeinternational.org）来说，内容流顺序恰好≈视觉顺序，所以
看不出问题；但对**重排版**的转载版（dynamicpapers）就会错位：选项字母的 run 在
内容流里排在文字之后 ⇒ 重建出的行变成

    10 cm3 of 1.00 mol dm–3 HC A l        （字母跑到行中间）

而抽取器只认「行首字母」⇒ 该源的选项块几乎全部识别失败。实测（2026-12-10）：
9701/11 官方 vs dynamicpapers 逐题对上 0/34、9702/11 11/31，看着像「两个源
内容有分歧」，其实是**行重建缺陷**；换成字级坐标后 8 份卷题面 100% 对上。

pdfplumber 给出每个 word 的真实 `x0` / `top` ⇒ 按 top 聚类成行、行内按 x0 排序
⇒ 拿到的就是读者看到的顺序。

代价（实测，如实记录）
--------------------
字级坐标更贴近视觉，但也更贴近**版式本身的问题**：

  * 上标被拉平：`5 × 10³ kg` 会还原成 `103kg`（数字紧跟单位）⇒ 这种选项文本
    对学生是**误导**（读成 103 kg）⇒ 由抽取器的 `optionsLookMerged` 判为不可用。
  * 旋转 90° 的常量表会被倒序读出（`elbaT puorG muirentie`）⇒ 该行不再是
    「题号 + 题干」，只会被当成噪声（实测 0620/11 多出 1 个假题起点，不可用）。
  * 表格题的选项是单元碎片 ⇒ 两种版式下形态不同（`good when solidreacts64`
    与 `64 reacts good when solid`）⇒ 抽取器两条规则都要能判出来。

注意:
  * pdfplumber 解析字体时可能往 stderr 打警告（不影响结果，别去 stdout）。
  * 这里**不做**行清洗（每个版式的清洗规则不同，属于共享的 Node 解析器的职责）。
"""
import json
import sys
import warnings

warnings.filterwarnings("ignore")

# 行聚类容差（pt）。CAIE 版式行高 ~11-14pt。
ROW_TOL = 3.0


def main() -> int:
    if len(sys.argv) < 3:
        print("用法: python pdf_lines.py <pdf> <out.json>", file=sys.stderr)
        return 2
    pdf = sys.argv[1]
    out = sys.argv[2]
    try:
        import pdfplumber
    except ImportError:
        print(
            "缺 pdfplumber ⇒ 无法按字级坐标重建视觉行。\n"
            "装依赖：python -m pip install pdfplumber",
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
            # 按 top 聚类成行，行内按 x0 排序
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
                lines.append(" ".join(w["text"] for w in r["words"]))
            pages.append({"page": pno, "lines": lines})

    with open(out, "w", encoding="utf-8") as fh:
        json.dump({"pdf": pdf, "engine": "pdfplumber", "pages": pages}, fh, ensure_ascii=False)
    print(f"wrote {out}: {len(pages)} pages")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
