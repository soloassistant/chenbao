/**
 * verify-paper-mark-schemes.mjs —— 「按格式分治解析评分标准」的门禁。
 *
 * ## 守什么
 *
 *   ① **三种格式必须分治**：Edexcel 三列 / AQA 四列 / AP Point N(PN)
 *      —— 用**真实 ms 的文字几何夹具**喂给共享纯函数，断言它认得对格式、抽得出给分点；
 *   ② **Edexcel 的题号竖排/垂直居中不许错位**（本题最初就是被这个坑住的）；
 *   ③ **AQA 的 Guidance 列不计分**；
 *   ④ **格式判定失败必须走显式降级路径**，不许硬套另一种格式；
 *   ⑤ 解析产物里的数字必须与明细**派生一致**（不手写）。
 *
 * ## 为什么判定走共享纯函数（AGENTS.md 规则 18）
 *
 * 判定逻辑只在 `src/utils/paperMarkSchemeFormat.ts` 一份，本门禁**直接调用**它
 * （用真实夹具与构造输入），不读源码、不用正则守行为。
 *
 * ## 用法
 *
 *   node .tools/verify-paper-mark-schemes.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadTsImpl } from './lib/ts-shared.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, '.tools/fixtures/mark-scheme');
const SCHEMES = path.join(ROOT, 'src/data/paperMarkSchemes.json');
const GAPS = path.join(ROOT, 'src/data/paperMarkSchemeGaps.json');
const REGISTRY = path.join(ROOT, 'src/data/paperBuiltinMulti.json');

let pass = 0;
let fail = 0;
const failures = [];
function check(label, ok, detail) {
  if (ok) {
    pass += 1;
    console.log(`PASS ${label}${detail ? ' — ' + detail : ''}`);
  } else {
    fail += 1;
    failures.push(label);
    console.log(`FAIL ${label}${detail ? ' — ' + detail : ''}`);
  }
}

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');

const impl = await loadTsImpl('src/utils/paperMarkSchemeFormat.ts');
const SCHEMES_EXISTS = fs.existsSync(SCHEMES);
const GAPS_EXISTS = fs.existsSync(GAPS);

/* ── A 组：构造输入断言共享纯函数的行为 ─────────────────────────── */

check('A1 缺口原因闭集存在且为 5 项', Array.isArray(impl.GAP_REASONS) && impl.GAP_REASONS.length === 5, JSON.stringify(impl.GAP_REASONS));
check('A2 缺口原因归一化：闭集内的原样返回', impl.normalizeGapReason('no-points-in-source') === 'no-points-in-source', String(impl.normalizeGapReason('no-points-in-source')));
check('A3 缺口原因归一化：闭集外返回 null', impl.normalizeGapReason('随便写的原因') === null, String(impl.normalizeGapReason('随便写的原因')));
{
  const r = impl.splitMarkColumn('M1 A1 (2)');
  check('A4 Marks 列切分：代码与括号总分分离', r.codes.join(',') === 'M1,A1' && r.total === 2, JSON.stringify(r));
}
{
  const r = impl.splitMarkColumn('A1(3)');
  check('A5 `A1(3)` 不被误认成代码 A13（括号先分）', r.codes.join(',') === 'A1' && r.total === 3, JSON.stringify(r));
}
{
  const r = impl.splitMarkColumn('3');
  check('A6 裸数字总分', r.codes.length === 0 && r.total === 3, JSON.stringify(r));
}
check('A7 括号总分取最后一个', impl.extractParenTotal('M1 A1 A1(3)') === 3, String(impl.extractParenTotal('M1 A1 A1(3)')));
check('A8 没有括号时括号总分为 null', impl.extractParenTotal('M1 A1') === null, String(impl.extractParenTotal('M1 A1')));
check('A9 给分点分值求和', impl.sumPointMarks([{ code: 'A1', mark: 2, text: '' }, { code: 'A2', mark: 3, text: '' }]) === 5, String(impl.sumPointMarks([{ code: 'A1', mark: 2, text: '' }, { code: 'A2', mark: 3, text: '' }])));
{
  const det = impl.detectMarkSchemeFormat(null);
  check('A10 空文档判定为 unknown（⇒ 必须走降级）', det.format === 'unknown', det.reason);
}
{
  const parse = impl.parseMarkScheme(null);
  check('A11 空文档走显式降级路径', parse.degraded === true && parse.format === 'unknown', `degraded=${parse.degraded} format=${parse.format}`);
}
{
  const r = impl.splitMarkColumn('m1');
  check('A12 小写给分点代码也要认（AQA 实测有 m1）', r.codes.join(',') === 'm1', JSON.stringify(r));
}
{
  const r = impl.splitMarkColumn('105', { allowBareNumber: false });
  check('A13 Edexcel 不认裸数字（方案正文会串进分值列）', r.codes.length === 0 && r.total === null, JSON.stringify(r));
}
{
  const w = (t, x0) => ({ t, x0, x1: x0 + 10, top: 0, bottom: 10 });
  const tag = impl.findApPointTag([w('Point', 496), w('3', 524), w('(P3)', 532)], 387);
  check('A14 AP 给分点抬头：Point N (PN) 三个词相邻才算', !!tag && tag.code === 'P3' && tag.index === 0, JSON.stringify(tag));
}
{
  const w = (t, x0) => ({ t, x0, x1: x0 + 10, top: 0, bottom: 10 });
  check('A15 AP 给分点抬头：孤零零的 point 单词不算抬头', impl.findApPointTag([w('Point', 496)], 387) === null, '');
  check(
    'A16 AP 给分点抬头：不在右栏的不算（散文里的 point）',
    impl.findApPointTag([w('Point', 100), w('3', 120), w('(P3)', 140)], 387) === null,
    ''
  );
}
{
  const w = (t, x0) => ({ t, x0, x1: x0 + 10, top: 0, bottom: 10 });
  const line = { top: 0, bottom: 10, text: 'x Point 1 (P1)', words: [w('x', 90), w('Point', 496), w('1', 524), w('(P1)', 532)] };
  const scoring = impl.apScoringWords(line, 387);
  check('A17 AP 右栏取词：按 x 起点分栏（字高/间隙都没判别力）', scoring.map((x) => x.t).join(',') === 'Point,1,(P1)', scoring.map((x) => x.t).join(','));
}
{
  const p = (label, n) => ({
    question: '4',
    part: label,
    label: `4${label}`,
    points: Array.from({ length: n }, (_, i) => ({ code: `M${i + 1}`, mark: 1, text: '' })),
    declaredTotal: n
  });
  const parts = [p('(a)', 1), p('(b)', 2), p('(b)', 2)];
  const r1 = impl.reconcileRepeatedParts(parts, 3);
  check('A18 AQA 重复小问：官方总分对得上「只留第一次」就用它', r1.variant === 'unique' && r1.chosen.length === 2, JSON.stringify(r1.variant));
  const r2 = impl.reconcileRepeatedParts(parts, 5);
  check('A19 AQA 重复小问：官方总分对得上「全都留」就用它', r2.variant === 'all' && r2.chosen.length === 3, JSON.stringify(r2.variant));
  const r3 = impl.reconcileRepeatedParts(parts, 99);
  check('A20 AQA 重复小问：两种口径都对不上时如实记差额（不猜）', r3.variant === 'unknown' && r3.diagnostics.length === 1, JSON.stringify(r3.variant));
}
{
  const page = {
    page: 1,
    width: 552,
    height: 842,
    words: [],
    tables: [{ bbox: [0, 0, 552, 842], cols: [], row0: [{ x0: 89, x1: 376, top: 0, bottom: 10, text: 'Model Solution' }, { x0: 387, x1: 551, top: 0, bottom: 10, text: 'Scoring' }] }]
  };
  check('A21 AP 右栏起点：从表头 Scoring 单元格取', impl.findScoringColumnStart(page, null) === 387, String(impl.findScoringColumnStart(page, null)));
  check('A22 AP 右栏起点：本页没有表头就沿用上一页', impl.findScoringColumnStart({ page: 2, width: 552, height: 842, words: [], tables: [] }, 400) === 400, '');
}

/* ── D 组：多体系卷接入「自评」链路（2026-12-16） ─────────────────── */

const multiImpl = await loadTsImpl('src/services/paperMultiSelfAssess.ts');
{
  const papers = multiImpl.listMultiSelfAssessPapers();
  check('D1 多体系卷进了自评链路（≥4 份）', papers.length >= 4, `卷数 ${papers.length}`);
  check(
    'D2 每份卷逐题对账（单元分值 == 给分点数 == 封顶）',
    papers.every((p) => p.questions.every((q) => q.points.length === q.mark && q.mark === q.cap)),
    papers
      .map((p) => `${p.key}:${p.questions.filter((q) => q.points.length !== q.mark).length}`)
      .join(' ')
  );
  check(
    'D3 每份卷都有本地题面副本（qpUrl / msUrl 非空）',
    papers.every((p) => !!p.qpUrl && !!p.msUrl),
    ''
  );
  check(
    'D4 整卷满分 == 各单元分值之和',
    papers.every((p) => p.maxMark === p.questions.reduce((s, q) => s + q.mark, 0)),
    ''
  );
  check(
    'D5 源站直链能反推多体系卷 key',
    multiImpl.multiSelfAssessKeyFromSourceUrl('https://aqamat.alevelclouds.com/26_01_QP_M2.pdf') === 'aqa_maths_M2_2601',
    multiImpl.multiSelfAssessKeyFromSourceUrl('https://aqamat.alevelclouds.com/26_01_QP_M2.pdf')
  );
  check(
    'D6 对不上官方总分的单元不进自评链路（宁可少给入口）',
    multiImpl.multiUnitOf({ no: '1', totalMark: 3, declaredTotal: 5, points: [{ code: 'M1', mark: 1, text: '' }] }) === null,
    ''
  );
  check(
    'D7 每个单元都带「自动解析、未人工校对」的说明（不可当判分依据）',
    papers.every((p) => p.questions.every((q) => String(q.criteria || '').includes('自动解析'))),
    ''
  );
}

/* ── B 组：真实 ms 几何夹具（三种格式各一份） ─────────────────── */

const FIXTURE_CASES = [
  { key: 'ap_math-cs_AB_2505', expect: 'ap' },
  { key: 'aqa_maths_M2_2601', expect: 'aqa' },
  { key: 'edexcel_maths_D1_2606', expect: 'edexcel' }
];

for (const c of FIXTURE_CASES) {
  const f = path.join(FIXTURES, `${c.key}-ms.json`);
  if (!fs.existsSync(f)) {
    check(`B 夹具存在 ${c.key}`, false, f);
    continue;
  }
  const doc = readJson(f);
  const det = impl.detectMarkSchemeFormat(doc);
  check(`B1 ${c.key}：格式判定为 ${c.expect}`, det.format === c.expect, `${det.format}｜${det.reason}`);

  const parse = impl.parseMarkScheme(doc);
  check(
    `B2 ${c.key}：未走降级路径且抽出了给分点`,
    parse.degraded === false && parse.pointCount > 0 && parse.questions.length > 0,
    `degraded=${parse.degraded} 题=${parse.questions.length} 给分点=${parse.pointCount}`
  );
  check(
    `B3 ${c.key}：每道题的分值合计等于该题 totalMark`,
    parse.questions.every((q) => impl.sumPointMarks(q.points) === q.totalMark),
    parse.questions.map((q) => `${q.no}:${impl.sumPointMarks(q.points)}/${q.totalMark}`).join(' ')
  );
  check(
    `B4 ${c.key}：整卷总分等于各题之和`,
    parse.totalMark === parse.questions.reduce((a, q) => a + q.totalMark, 0),
    `${parse.totalMark} vs ${parse.questions.reduce((a, q) => a + q.totalMark, 0)}`
  );
  check(
    `B5 ${c.key}：每道题都有给分点编号`,
    parse.questions.every((q) => q.points.every((p) => !!p.code)),
    ''
  );
  /* 与**官方声明的整题总分**对账。
   * ⚠️ `declaredTotal` 的可靠性**按体系而异**（实测：Edexcel 是逐题总分；
   *    AQA 取到的是累计值；AP 取到的是恒定值 ⇒ 不可靠）⇒ 这里只登记差额，不据此下结论。
   * 判据：**差额必须被登记**（要么没有差额，要么缺口表里有这条卷的差额条目）——
   * 否则就是「差额被静默吞掉」，那才是真正的问题。 */
  const declared = parse.questions.filter((q) => q.declaredTotal != null);
  const mismatch = declared.filter((q) => impl.sumPointMarks(q.points) !== q.declaredTotal);
  const registered = SCHEMES_EXISTS
    ? readJson(SCHEMES).papers.find((p) => p.paperKey === c.key)
    : null;
  const gapHasIt = GAPS_EXISTS
    ? readJson(GAPS).gaps.some((g) => g.paperKey === c.key && g.reason === 'points-mismatch-declared-total')
    : false;
  check(
    `B11 ${c.key}：与官方声明总分的差额要么没有、要么被登记`,
    mismatch.length === 0 || gapHasIt,
    mismatch.length === 0
      ? '无差额'
      : `差 ${mismatch.length} 题，已登记=${gapHasIt}`
  );
  /* ★ 强判据（B13）：**每一题**都必须有官方声明总分，且给分点合计 == 它。
   *   B11 允许「差额已被登记」当免罪符 —— 那是**兜底**，不是**目标**。
   *   2026-12-16 实测：三套版式修好后（AP 每题 9 / AQA 9 题 / Edexcel 8 题）
   *   全部逐题对得上 ⇒ 这里的差额必须是 0，不许再靠登记兜底。 */
  check(
    `B13 ${c.key}：每一题都有官方总分，且给分点合计 == 官方总分（零差额）`,
    parse.questions.every(
      (q) => q.declaredTotal != null && impl.sumPointMarks(q.points) === q.declaredTotal
    ),
    parse.questions.map((q) => `${q.no}:${impl.sumPointMarks(q.points)}/${q.declaredTotal}`).join(' ')
  );

  /* 黄金快照：共享纯函数重新解析的结果必须与**已登记产物**逐题一致。
   * 为什么要有这条：题号归属一旦错位（给分点挂到邻题上），
   * 「分值合计 == 自身 totalMark」这种自洽断言**抓不到**（两边一起错）；
   * 与登记好的「题号 + 给分点编号序列」逐题对拍才抓得到。 */
  if (registered) {
    const nowSig = parse.questions.map((q) => `${q.no}:${q.points.map((p) => p.code).join('|')}`).join(';');
    const wantSig = (registered.questions || [])
      .map((q) => `${q.no}:${(q.points || []).map((p) => p.code).join('|')}`)
      .join(';');
    check(`B12 ${c.key}：重新解析的「题号 + 给分点编号序列」与登记产物一致`, nowSig === wantSig, nowSig === wantSig ? '' : `现 ${nowSig.slice(0, 120)} / 登记 ${wantSig.slice(0, 120)}`);
  }
}

/* Edexcel 的题号竖排/垂直居中：解析出的题号必须是**真实题号**，
   且每题的分值合计与官方声明一致（错位会让某一题吞掉邻题的分值）。 */
{
  const f = path.join(FIXTURES, 'edexcel_maths_D1_2606-ms.json');
  if (fs.existsSync(f)) {
    const doc = readJson(f);
    const parse = impl.parseMarkScheme(doc);
    const nos = parse.questions.map((q) => q.no);
    const dup = nos.filter((n, i) => nos.indexOf(n) !== i);
    const allNumeric = nos.every((n) => /^\d{1,2}$/.test(n));
    check('B6 Edexcel：题号无重复（竖排题号没有被当成两题）', dup.length === 0, `题号 ${nos.join(',')}`);
    check('B7 Edexcel：题号都是纯数字（没有把标签拼进题号）', allNumeric, `题号 ${nos.join(',')}`);
    check(
      'B8 Edexcel：题号单调递增（按垂直位置顺序）',
      nos.every((n, i) => i === 0 || Number(n) > Number(nos[i - 1])),
      `题号 ${nos.join(',')}`
    );
  }
}

/* AQA 的 Guidance 列不计分：Guidance 只出现在 block.guidance，不进 points */
{
  const f = path.join(FIXTURES, 'aqa_maths_M2_2601-ms.json');
  if (fs.existsSync(f)) {
    const doc = readJson(f);
    const parse = impl.parseMarkScheme(doc);
    const withGuidance = parse.blocks.filter((b) => b.guidance);
    check(
      'B9 AQA：Guidance 被单独保留，且不给它算分',
      withGuidance.length > 0 &&
        withGuidance.every((b) => b.points.every((p) => !/guidance/i.test(p.text || ''))),
      `带 Guidance 的块 ${withGuidance.length} 个`
    );
  }
}

/* AP 的 Point N 编号：给分点编号应形如 PN / Point N 归并后的序号 */
{
  const f = path.join(FIXTURES, 'ap_math-cs_AB_2505-ms.json');
  if (fs.existsSync(f)) {
    const doc = readJson(f);
    const parse = impl.parseMarkScheme(doc);
    const codes = parse.questions.flatMap((q) => q.points.map((p) => p.code));
    const looksPn = codes.filter((c) => /^(p|point|pn)?\s*\d+[a-z]?$/i.test(c)).length;
    check(
      'B10 AP：给分点编号是 Point N 形式',
      codes.length > 0 && looksPn / codes.length > 0.5,
      `编号样例 ${codes.slice(0, 6).join(',')}（可识别 ${looksPn}/${codes.length}）`
    );
    /* ★ 连续性（B14）：每题的编号必须是 P1..Pn **连续无缺口**。
     *   只查「编号像 PN」抓不到**漏抽一个点**（实测漏 P5 时仍是 8 个 P 编号，
     *   看着很整齐，但少了 1 分）⇒ 必须查连续性。 */
    const broken = parse.questions.filter((q) => {
      const nums = q.points.map((p) => Number(String(p.code).replace(/^P/i, '')));
      return nums.some((n, i) => n !== i + 1);
    });
    check(
      'B14 AP：每题的给分点编号连续（P1..Pn，无缺口）',
      broken.length === 0,
      broken.map((q) => `${q.no}:${q.points.map((p) => p.code).join(',')}`).join(' | ')
    );
  }
}

/* ── C 组：解析产物与缺口登记 ─────────────────────────────────── */

if (!fs.existsSync(SCHEMES)) {
  check('C1 解析产物存在', false, SCHEMES);
} else {
  check('C1 解析产物存在', true, path.relative(ROOT, SCHEMES));
  const schemes = readJson(SCHEMES);
  const gapsFile = readJson(GAPS);
  const registry = readJson(REGISTRY);

  /* PDF 卷（qp+ms 都在）总数 */
  const pdfPapers = new Set();
  for (const it of registry.items || []) {
    if (it.status !== 'ready' || it.kind !== 'pdf') continue;
    if (!/_qp$/.test(it.key) && !/_ms$/.test(it.key)) continue;
    pdfPapers.add(it.key.replace(/_(qp|ms)$/, ''));
  }
  const parsed = schemes.papers || [];
  const degradedGaps = (gapsFile.gaps || []).filter(
    (g) => g.reason === 'no-points-in-source' || g.reason === 'extraction-failed'
  );

  check(
    'C2 解析成功的卷 + 登记的缺口 = 全部 PDF 卷（没有卷被静默丢掉）',
    parsed.length + degradedGaps.length === pdfPapers.size,
    `成功 ${parsed.length} + 缺口 ${degradedGaps.length} vs PDF 卷 ${pdfPapers.size}`
  );

  const c = schemes.counts || {};
  check(
    'C3 产物里的计数与明细派生一致（数字不许手写）',
    c.papers === parsed.length &&
      c.questions === parsed.reduce((a, p) => a + p.questionCount, 0) &&
      c.points === parsed.reduce((a, p) => a + p.pointCount, 0) &&
      c.gaps === (gapsFile.gaps || []).length,
    `声明 ${JSON.stringify({ papers: c.papers, questions: c.questions, points: c.points, gaps: c.gaps })}`
  );

  check(
    'C4 每份成功卷的 key = sha1(索引 URL)（与既有约定一致）',
    parsed.every((p) => p.key === sha1(p.qpUrl)),
    ''
  );
  check('C5 成功卷的 key 唯一', new Set(parsed.map((p) => p.key)).size === parsed.length, `${parsed.length} 份`);
  check(
    'C6 每份成功卷都至少有一题、一点给分',
    parsed.every((p) => p.questionCount > 0 && p.pointCount > 0),
    ''
  );
  check(
    'C7 成功卷的格式必须是三种之一（不许 unknown 混进成功表）',
    parsed.every((p) => p.format === 'ap' || p.format === 'aqa' || p.format === 'edexcel'),
    JSON.stringify(parsed.reduce((a, p) => ((a[p.format] = (a[p.format] || 0) + 1), a), {}))
  );

  /* 缺口登记：原因在闭集内 + 有未来的复核到期日 */
  const badReason = (gapsFile.gaps || []).filter((g) => !impl.GAP_REASONS.includes(g.reason));
  check('C8 缺口原因都在闭集内', badReason.length === 0, `越界 ${badReason.length} 条`);
  const today = new Date().toISOString().slice(0, 10);
  const expired = (gapsFile.gaps || []).filter((g) => !g.until || g.until < today);
  check('C9 每条缺口都有未来的复核到期日', expired.length === 0, `过期 ${expired.length} 条（今天 ${today}）`);
  check(
    'C10 缺口条目都写明了原因说明',
    (gapsFile.gaps || []).every((g) => !!g.detail && g.detail.length >= 8),
    ''
  );
}

console.log(`\nPASS ${pass} / FAIL ${fail}`);
if (fail) {
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
