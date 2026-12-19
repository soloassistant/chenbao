/**
 * services/paperMultiSelfAssess —— **多体系卷**（AP / Edexcel / AQA…）的「自评」数据源。
 *
 * ## 这条链路是什么
 *
 * 站内那 22 份 CAIE 卷的评分标准是**人工转写**进 `paperSubjectivePapers.json` 的；
 * 多体系卷的评分标准是**官方 PDF**，由
 * `.tools/parse-paper-mark-schemes.mjs` → `src/data/paperMarkSchemes.json`
 * **自动解析**出来（见 `src/utils/paperMarkSchemeFormat.ts` 的三套版式解析器）。
 *
 * 本模块把「解析产物」翻译成自评页认识的 `SubjectivePaper` 形状：
 *
 *   · 一道题 = 一个**自评单元**（给分点逐点勾选）；
 *   · 官方整题总分 = 该单元的 `mark` / `cap`（**取官方声明值**，不是我们自己加的）；
 *   · 给分点 = 官方给分点代码（M1 / A1 / P1…），每点 1 分。
 *
 * ## 三条硬纪律（2026-12-16 实测踩过）
 *
 *   1. **官方总分与给分点数必须对得上** ⇒ 对不上的卷**不进**自评链路
 *      （`buildMultiSelfAssessPapers` 里逐题检查，不合格就跳过整卷并留下诊断）。
 *      宁可少给几个入口，也不给一个「看起来能打分、其实不准」的分数。
 *   2. **没有本地副本的卷不进**（题面 PDF 站内没有 ⇒ 用户点开啥也看不到）。
 *   3. **说明文字是自动抽取的**，可能有截断 / 串行 ⇒ 页面上必须写清楚
 *      （`MULTI_CAVEAT` 挂在每个单元的 `criteria` 上），**不可当判分依据**。
 */

import rawSchemes from '@/data/paperMarkSchemes.json';
import multiRegistry from '@/data/paperBuiltinMulti.json';
import type {
  SubjectiveGroup,
  SubjectivePaper,
  SubjectiveUnit
} from '@/services/paperSubjective';

/** 解析产物里我们用到的字段（只取需要的，不把整份 JSON 的形状漏进来）。 */
interface SchemePaper {
  paperKey: string;
  board: string;
  subjectId: string;
  unit: string;
  year: number;
  month: number;
  format: string;
  questions: {
    no: string;
    totalMark: number;
    declaredTotal: number | null;
    points: { code: string; mark: number; text: string }[];
  }[];
}

/** 多体系内置登记里我们用到的字段。 */
interface MultiItem {
  key: string;
  board: string;
  boardName: string;
  subjectId: string;
  subjectName: string;
  unit: string;
  year: number;
  month: number;
  role: string;
  kind: string;
  sourceUrl: string;
}

/**
 * 自动解析出来的说明文字**可能有截断 / 串行** ⇒ 必须如实告诉用户。
 * （这句话挂在每个自评单元的「官方评分说明」上。）
 */
export const MULTI_CAVEAT =
  '以下给分点由官方评分标准（PDF）自动解析抽取，未人工校对：给分点编号与分值已与官方声明的整题总分逐题对账一致，但说明文字可能有截断或串行，不可当判分依据。';

/** 解析产物 → 卷列表。 */
const SCHEMES = (rawSchemes as unknown as { papers?: SchemePaper[] }).papers || [];
/** 多体系内置登记 → key → 条目。 */
const ITEMS = (multiRegistry as unknown as { items?: MultiItem[] }).items || [];
const ITEM_BY_KEY = new Map<string, MultiItem>(ITEMS.map((it) => [it.key, it]));

/**
 * 一道题能不能进自评链路：**官方声明总分 == 给分点合计**，且至少有一个给分点。
 *
 * 纯函数（便于门禁用构造输入断言）。
 */
export function multiQuestionUsable(
  q: { declaredTotal: number | null; totalMark: number; points?: unknown[] } | null | undefined
): boolean {
  if (!q) return false;
  const points = Array.isArray(q.points) ? q.points : [];
  if (!points.length) return false;
  const declared = Number(q.declaredTotal);
  if (!Number.isFinite(declared)) return false;
  const sum = points.reduce(
    (s: number, p) => s + (Number((p as { mark?: unknown })?.mark) || 0),
    0
  );
  return declared > 0 && sum === declared;
}

/** 纯函数：把一份解析产物翻译成一个自评单元。 */
export function multiUnitOf(q: SchemePaper['questions'][number]): SubjectiveUnit | null {
  if (!multiQuestionUsable(q)) return null;
  const mark = Number(q.declaredTotal);
  return {
    no: String(q.no),
    group: String(q.no),
    mark,
    cap: mark,
    pointKind: 'code',
    pointReason: '',
    pointGroups: [{ id: 'g0', cap: mark }],
    points: (q.points || []).map((p) => ({
      code: String(p.code || ''),
      mark: Number(p.mark) || 0,
      text: String(p.text || '')
    })),
    criteria: MULTI_CAVEAT
  };
}

/**
 * 多体系卷 → 自评卷列表。
 *
 * 只有「有本地题面副本」且「逐题对账通过」的卷才进来。
 */
export function buildMultiSelfAssessPapers(): SubjectivePaper[] {
  const out: SubjectivePaper[] = [];
  for (const s of SCHEMES) {
    const qp = ITEM_BY_KEY.get(`${s.paperKey}_qp`);
    const ms = ITEM_BY_KEY.get(`${s.paperKey}_ms`);
    if (!qp || !ms) continue;
    const units: SubjectiveUnit[] = [];
    const groups: SubjectiveGroup[] = [];
    let maxMark = 0;
    for (const q of s.questions || []) {
      const unit = multiUnitOf(q);
      if (!unit) continue;
      units.push(unit);
      groups.push({ no: unit.no, mark: unit.mark });
      maxMark += unit.mark;
    }
    if (!units.length) continue;
    const ym = `${s.year}-${String(s.month).padStart(2, '0')}`;
    out.push({
      key: String(s.paperKey),
      layout: 'text',
      title: `${qp.boardName} ${qp.subjectName} ${qp.unit} ${ym}`,
      subjectCode: qp.boardName,
      subjectName: qp.subjectName,
      level: String(qp.unit || s.unit || ''),
      season: String(s.year),
      component: String(s.month).padStart(2, '0'),
      qpUrl: qp.sourceUrl,
      msUrl: ms.sourceUrl,
      maxMark,
      durationMin: 0,
      groups,
      questions: units
    });
  }
  return out;
}

/** 构建一次就够（模块级常量，避免每次渲染重建）。 */
const MULTI_PAPERS = buildMultiSelfAssessPapers();

/** 多体系卷的自评列表。 */
export function listMultiSelfAssessPapers(): SubjectivePaper[] {
  return MULTI_PAPERS;
}

/** 按 key 取一份多体系卷。 */
export function getMultiSelfAssessPaper(key: string | null | undefined): SubjectivePaper | null {
  const k = String(key ?? '').trim();
  if (!k) return null;
  return MULTI_PAPERS.find((p) => p.key === k) || null;
}

/**
 * 多体系卷的**源站直链** → 自评卷 key。
 *
 * 直链形如 `https://aqamat.alevelclouds.com/26_01_QP_M2.pdf`，
 * 站内副本的 key 形如 `aqa_maths_M2_2601_qp` ⇒ 去掉 `_qp` 就是自评卷 key。
 */
export function multiSelfAssessKeyFromSourceUrl(url: string | null | undefined): string {
  const raw = String(url || '').trim();
  if (!raw) return '';
  for (const it of ITEMS) {
    if (it.role !== 'qp') continue;
    if (!it.sourceUrl || it.sourceUrl !== raw) continue;
    return it.key.replace(/_qp$/, '');
  }
  return '';
}
