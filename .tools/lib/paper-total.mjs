/**
 * paper-total.mjs —— 从官方原件抽「这份卷一共多少分」。
 *
 * ## 为什么要有这个
 *
 * 自评链路的质量全押在「我们算出来的分值合计 == 官方说的总分」上。
 * 官方在**两个独立文件**里各自声明了一次总分：
 *
 *   · qp 封面：「The total mark for this paper is 50.」
 *   · ms 封面：「Maximum Mark: 60」
 *
 * 两个文件由考试局分别排版 ⇒ 它们是**互相独立的官方声明**。
 * 拿它们做三方互证（qp 声明 ↔ ms 声明 ↔ 我们派生的小题合计），
 * 任一不符就不该给分 —— 这比「只信我们自己算的」强得多。
 *
 * ## 口径纪律
 *
 *   · 只认**封面那一句**，不认正文里的 "up to 15 marks" 之类局部声明
 *     （那是单题/单档的上限，不是全卷总分）。
 *   · 抽不到 ⇒ 返回 null（**不猜**）。调用方必须把 null 当「无法核实」处理，
 *     不能退化成「用我们算的数当基准」—— 那会让互证变成自证。
 */

/** qp 封面：「The total mark for this paper is 50.」 */
export function extractQpTotalMark(lines) {
  for (const l of lines || []) {
    const m = /total\s+mark\s+for\s+this\s+paper\s+is\s+(\d{1,4})/i.exec(l.text || '');
    if (m) return Number(m[1]);
  }
  return null;
}

/** ms 封面：「Maximum Mark: 60」 */
export function extractMsMaximumMark(lines) {
  for (const l of lines || []) {
    const m = /^\s*Maximum\s+Mark\s*[:\-]\s*(\d{1,4})\s*$/i.exec((l.text || '').trim());
    if (m) return Number(m[1]);
  }
  return null;
}

/** 两个官方声明都取到才返回对象（任一缺 ⇒ 记 unresolved，不猜） */
export function officialTotalMarks(qpLines, msLines) {
  const qp = extractQpTotalMark(qpLines);
  const ms = extractMsMaximumMark(msLines);
  return { qp, ms, agree: qp !== null && ms !== null && qp === ms };
}
