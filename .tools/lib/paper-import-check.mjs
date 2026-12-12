/**
 * paper-import-check —— 「用源站当前文件重新抽取的结果」与「仓库里已入库的卷」
 * **逐字段比对**（纯函数，零 I/O）。
 *
 * ## 为什么要有这一层
 *
 * `src/data/paperStructures.json` 里的题面是**从 PDF 文本层抽取**来的。
 * 源站换了文件、抽取器改了逻辑、卷面改版，都会让仓库里的题面**悄悄过期** ——
 * 症状是「用户在站内做的题和卷子对不上」，而所有静态门禁都还是绿的
 * （结构合法、答案在选项里、双源核验记录也在 —— 只是**内容**已经不是源站现在的那份了）。
 *
 * ⇒ 需要一条能回答「仓库里这份卷，和今天从源站重新抽出来的那份，**是不是同一份**」的判定。
 *
 * ## 为什么判定逻辑只写一份
 *
 * 流水线（`.tools/extract-caie-mc.mjs --emit-json`）与门禁
 * （`.tools/verify-paper-import-reproducible.mjs`）**都调用本函数** ⇒
 * 不会出现「流水线说一致、门禁说不一致」的分叉。
 *
 * ## 比对口径
 *
 *   · 题数、每题的 `no` / `mark` / `stem` / `options` / `answer`；
 *   · `markScheme` 的每题 `totalMark` 与给分点（`code` / `mark` / `text`）；
 *   · 双源核验状态（`verification.status`）；
 *   · 标题里的「入库 N/M 题」（它是从题数派生的 ⇒ 题数变了标题也该变）。
 *
 * ⚠️ **归一化**：入库时会给提到图的题加一句 `[Figure: see page N of the original paper.]`，
 *    而重新抽取的原始题干没有这句 ⇒ 比对前必须把该后缀去掉，否则**恒不一致**。
 * ⚠️ **不比对的**：`verification.checkedAt`（当天日期）、`key`（qpUrl 的哈希，另行比对）。
 */

const FIGURE_NOTE = /\s*\[Figure: see page \d+ of the original paper\.\]\s*$/i;

/** 题干归一化：去掉入库时追加的「图见原卷第 N 页」后缀 */
export function normalizeStem(stem) {
  return String(stem == null ? '' : stem).replace(FIGURE_NOTE, '').replace(/\s+/g, ' ').trim();
}

/** 选项数组归一化：逐项去首尾空白 */
function normalizeOptions(options) {
  return (options || []).map((o) => String(o == null ? '' : o).replace(/\s+/g, ' ').trim());
}

/** 给分点归一化：只比 code / mark / text 三项（顺序按 no 归并后比较） */
function normalizePoints(points) {
  return (points || [])
    .map((p) => ({
      code: String((p && p.code) || ''),
      mark: Number(p && p.mark) || 0,
      text: String((p && p.text) || '').replace(/\s+/g, ' ').trim()
    }))
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

/**
 * 比对两份卷（重新抽取的 vs 仓库里已入库的）。
 *
 * @param {object} extracted 重新抽取的结果（`extract-caie-mc.mjs --emit-json` 的载荷）
 * @param {object} stored    仓库里 `paperStructures.json` 的那一份
 * @returns {{ ok: boolean, diffs: Array<{ field: string, expected: string, actual: string }> }}
 */
export function compareExtractedPaper(extracted, stored) {
  const diffs = [];
  const add = (field, expected, actual) => {
    diffs.push({ field, expected: String(expected), actual: String(actual) });
  };

  if (!extracted || !stored) {
    add('卷本身', stored ? '存在' : '缺失', extracted ? '存在' : '缺失');
    return { ok: false, diffs };
  }

  /* 题数 */
  const eq = (extracted.questions || []).length;
  const sq = (stored.questions || []).length;
  if (eq !== sq) add('题数', sq, eq);

  /* 逐题 */
  const byNo = new Map((stored.questions || []).map((q) => [String(q.no), q]));
  for (const q of extracted.questions || []) {
    const no = String(q.no);
    const s = byNo.get(no);
    if (!s) {
      add(`题号 ${no}`, '存在', '重新抽取时不存在');
      continue;
    }
    if (Number(q.mark) !== Number(s.mark)) add(`题号 ${no} 的分值`, s.mark, q.mark);
    const es = normalizeStem(q.stem);
    const ss = normalizeStem(s.stem);
    if (es !== ss) add(`题号 ${no} 的题干`, ss.slice(0, 80), es.slice(0, 80));
    const eo = JSON.stringify(normalizeOptions(q.options));
    const so = JSON.stringify(normalizeOptions(s.options));
    if (eo !== so) add(`题号 ${no} 的选项`, so.slice(0, 80), eo.slice(0, 80));
    const ea = JSON.stringify((q.answer || []).map((x) => String(x)));
    const sa = JSON.stringify((s.answer || []).map((x) => String(x)));
    if (ea !== sa) add(`题号 ${no} 的答案`, sa, ea);
  }
  /* 仓库里有、重新抽取时没有的题号 */
  const extractedNos = new Set((extracted.questions || []).map((q) => String(q.no)));
  for (const q of stored.questions || []) {
    if (!extractedNos.has(String(q.no))) {
      add(`题号 ${q.no}`, '存在', '重新抽取时不存在');
    }
  }

  /* 评分标准 */
  const ems = new Map((extracted.markScheme || []).map((m) => [String(m.no), m]));
  const sms = new Map((stored.markScheme || []).map((m) => [String(m.no), m]));
  for (const [no, m] of sms) {
    const e = ems.get(no);
    if (!e) {
      add(`题号 ${no} 的评分标准`, '存在', '重新抽取时不存在');
      continue;
    }
    if (Number(e.totalMark) !== Number(m.totalMark)) {
      add(`题号 ${no} 的评分标准总分`, m.totalMark, e.totalMark);
    }
    const ep = JSON.stringify(normalizePoints(e.points));
    const sp = JSON.stringify(normalizePoints(m.points));
    if (ep !== sp) add(`题号 ${no} 的给分点`, sp.slice(0, 120), ep.slice(0, 120));
  }

  /* 双源核验状态（重新抽取的载荷放顶层 `status`，仓库里那份放 `verification.status`
     ⇒ 两种形状都认，避免「形状不同」被误判成「状态变了」） */
  const storedStatus = (stored.verification && stored.verification.status) || '';
  const extractedStatus = String(extracted.status || (extracted.verification && extracted.verification.status) || '');
  if (extractedStatus !== storedStatus) {
    add('双源核验状态', storedStatus, extractedStatus);
  }

  /* 标题（含派生的「入库 N/M 题」） */
  if (String(extracted.title || '') !== String(stored.title || '')) {
    add('标题', stored.title, extracted.title);
  }

  return { ok: diffs.length === 0, diffs };
}
