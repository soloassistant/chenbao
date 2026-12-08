/**
 * 真题索引（realPaperIndex.json）的唯一读取口。
 *
 * 这里只做「带人去看原卷」的索引：**不存题干、不存答案、不存评分标准，也不提供站内下载**。
 * 每条链接必须带核验痕迹（verifiedBy / spotCheck / verifiedAt / httpStatus），
 * 由 `.tools/verify-realpaper-links.mjs --check` 复核；核验不过或链接失效的条目
 * 不进入正常列表，只在页面底部单列。
 */
import raw from './realPaperIndex.json';

/** 与 `types/questionBank.ts` 的 ExamSystem 对齐的闭集（只用会出现在索引里的五个体系）。 */
export type RealPaperSystem = 'gaokao' | 'zhongkao' | 'igcse' | 'alevel' | 'ap';

/** 页面按此顺序分栏；没数据的体系不渲染空栏。 */
export const REAL_PAPER_SYSTEMS: readonly RealPaperSystem[] = ['gaokao', 'zhongkao', 'igcse', 'alevel', 'ap'];

export interface SpotSample {
  /** 抽查题号，如 "1" */
  q: string;
  /** 题干开头 20 字（来自真实抓取，用于脚本复核页面是否仍含该题） */
  head: string;
}

export interface SpotCheck {
  result: 'pass' | 'fail';
  method: string;
  samples: SpotSample[];
  crossSourceHits?: number;
}

/** verified 档位：
 *  双源 = 主链+备用链都打开且 3/3 同题号题干一致；
 *  部分双源 = 两源都打开但只对上 2/3（单列一档，不许混进「双源」）；
 *  单源 = 只有一个可复核来源；
 *  未核验 / 失效 = 不进正常列表。 */
export type VerifiedState = '双源' | '部分双源' | '单源' | '未核验' | '失效';

export interface RealPaper {
  id: string;
  examSystem: RealPaperSystem;
  subject: string;
  year: number;
  paperName: string;
  /** 页面没写就是 null —— 界面上显示「未标注」，不许估算 */
  totalScore: number | null;
  durationMin: number | null;
  sourceUrl: string;
  sourceName: string;
  checkedAt: string;
  httpStatus: number;
  verified: VerifiedState;
  verifiedBy: string[];
  /** 最近一次**通过**核验的时间；没通过就是 null（不拿生成时间冒充核验时间） */
  verifiedAt: string | null;
  /** 页面上可见的题块数（题号绑定后数出来的）。页面只渲染 3 题也能过抽查，但要把这个数摊开 */
  qCount?: number;
  spotCheck?: SpotCheck;
  backupUrls: string[];
  backupName: string;
  backupStatus: number[];
  note: string;
  /** MS 字段（评分标准/参考答案）：只存链接与题号级核验痕迹，不存正文 */
  msUrl?: string;
  msSourceName?: string;
  msCheckedAt?: string;
  msHttpStatus?: number;
  /** official = 考试局评分标准；third-party-answer = 第三方参考答案（页面必须标注） */
  /** official = 考试局评分标准；third-party-answer = 第三方独立答案页；
   *  same-page-answer = 答案就嵌在真题页里（同一 URL），不是独立评分标准，页面文案必须区分 */
  msKind?: 'official' | 'official-scoring-guidelines' | 'third-party-answer' | 'same-page-answer' | 'third-party-mirror' | '';
  /** D = 第三方答案（非官方评分标准） */
  answerLevel?: 'D';
  msMatch?: 'matched' | 'partial' | 'mismatch' | 'no-public-ms' | 'dead';
  msNote?: string;
  msBackupUrls?: string[];
  msSpotCheck?: { q: string; paperExcerpt: string; msExcerpt: string; result: 'matched' | 'partial' | 'mismatch' }[];
}

interface RealPaperIndexRaw {
  generatedAt: string;
  note: string;
  papers: RealPaper[];
}

const DATA = raw as unknown as RealPaperIndexRaw;

export const REAL_PAPERS: RealPaper[] = DATA.papers;
export const INDEX_GENERATED_AT = DATA.generatedAt;

/** 链接死了：4xx/5xx、或核验结果被判失效 */
export function isDead(p: RealPaper): boolean {
  return p.verified === '失效' || p.httpStatus === 0 || p.httpStatus >= 400;
}

/** 能进正常列表：主链可用且题级抽查通过 */
export function isListed(p: RealPaper): boolean {
  if (isDead(p)) return false;
  if (p.spotCheck && p.spotCheck.result !== 'pass') return false;
  return p.verified === '双源' || p.verified === '部分双源' || p.verified === '单源';
}

/** 主链失效但有备用链接：页面要提示「用备用」 */
export function hasUsableBackup(p: RealPaper): boolean {
  return (p.backupStatus || []).some((s) => s >= 200 && s < 400);
}

export interface SystemGroup {
  system: RealPaperSystem;
  papers: RealPaper[];
}

/**
 * 科目排序。**不用 `new Intl.Collator`**：小程序端的 JS 运行时不一定带 Intl 构造函数，
 * 缺失时抛错会让整页白屏——排序这件小事不值得冒白屏的险。
 * `localeCompare` 在各端都存在；不支持中文拼音时按码位排，也是稳定顺序。
 */
function compareSubject(a: string, b: string): number {
  return a.localeCompare(b, 'zh-Hans-CN');
}

/**
 * 分栏 + 排序：体系按 REAL_PAPER_SYSTEMS 的固定顺序；栏内年份倒序，同年按科目排。
 */
export function groupBySystem(papers: RealPaper[]): SystemGroup[] {
  const groups: SystemGroup[] = [];
  for (const system of REAL_PAPER_SYSTEMS) {
    const list = papers.filter((p) => p.examSystem === system);
    if (!list.length) continue;
    list.sort(
      (a, b) => b.year - a.year || compareSubject(a.subject, b.subject) || compareSubject(a.paperName, b.paperName)
    );
    groups.push({ system, papers: list });
  }
  return groups;
}

/** 筛选用的年份（倒序）与科目（去重后按科目序） */
export function yearsOf(papers: RealPaper[]): number[] {
  return [...new Set(papers.map((p) => p.year))].sort((a, b) => b - a);
}

export function subjectsOf(papers: RealPaper[]): string[] {
  return [...new Set(papers.map((p) => p.subject))].sort(compareSubject);
}

export function filterPapers(papers: RealPaper[], filter: { year: number | null; subject: string | null }): RealPaper[] {
  return papers.filter(
    (p) => (filter.year === null || p.year === filter.year) && (filter.subject === null || p.subject === filter.subject)
  );
}
