/**
 * resourceLibrary —— 「图书库」的登记与寻址层（纯函数，零 I/O）。
 *
 * ## 图书库是什么（先把口径钉死）
 *
 * **教材性质**的资料：考试大纲（Syllabus）、大纲更新（Syllabus update）、等级描述
 * （Grade descriptions）、考官报告（Examiner report）、教学说明（Guidance）、通知类（Notice）。
 *
 * **不含**试卷与评分标准 —— 那些属于「真题」，已由 `src/data/papers.json` 的 5142 份卷索引覆盖，
 * 混进来会让「图书库」变成真题库的第二个入口（两套入口、两套口径）。
 *
 * ## 为什么这一批只收考试局官方原件
 *
 * 授权链最短：直链来自 `www.cambridgeinternational.org/Images/{id}-{名称}.pdf`，
 * 即**考试局自己发布的原件**；papacambridge（副本内明文禁止再托管）与 dynamicpapers
 * 都是第三方转存 ⇒ 图书库这一批**不做**第三方转存副本（与真题那 10 份的口径**不同**，
 * 不要拿真题的口径来套）。
 *
 * ## 为什么要有这一层
 *
 * 「站内打开，不要外链」对浏览器是硬约束：源站不给 `Access-Control-Allow-Origin` ⇒
 * 浏览器 JS 读不到字节；而官方站实测拒绝被 iframe 内嵌 ⇒ **只能自托管同源副本**。
 * 这一层把「源站直链 → 本站副本路径」这件事收在一处，界面读它就不必各自判断。
 *
 * ## 纯函数（便于门禁用构造输入断言行为）
 *
 * 所有判定（白名单 / 角色闭集 / 体积上限 / 寻址 / 文件名）都在这里，
 * 门禁与抓取脚本**共用同一份实现**，不各写一遍。
 */
import registry from '@/data/resourceLibrary.json';
import type { LangKey } from '@/store/language';

export interface ResourceItem {
  /** 条目 id（科目-角色-文件名） */
  id: string;
  /** 考试局科目码（如 9709） */
  code: string;
  /** 站内科目 id（如 maths） */
  subjectId: string;
  subjectName: string;
  /** A Level / IGCSE */
  level: string;
  /** 资料角色（闭集，见 policy.includedRoles） */
  role: string;
  /** 官方文件名（人看得懂的标题） */
  title: string;
  /** 源站直链（考试局官方） */
  url: string;
  /** 副本字节数 */
  bytes: number;
  /** 副本 sha256（实测写入） */
  sha256: string;
  /** 本站副本相对路径（library/<role>/<file>.pdf） */
  path: string;
  sourceHost: string;
}

export interface ResourceLibraryPolicy {
  /** 唯一许可的自托管来源 host */
  host: string;
  /** 角色闭集 */
  includedRoles: string[];
  /** 单份体积上限 */
  maxFileBytes: number;
  /** 总体积上限 */
  maxTotalBytes: number;
}

const REG = registry as { items?: ResourceItem[]; policy?: ResourceLibraryPolicy };

/** 登记里的策略（白名单 / 角色闭集 / 体积上限）—— 唯一一份 */
export const RESOURCE_POLICY: ResourceLibraryPolicy = REG.policy || {
  host: '',
  includedRoles: [],
  maxFileBytes: 0,
  maxTotalBytes: 0
};

/** 全部登记条目 */
export const RESOURCE_ITEMS: ResourceItem[] = REG.items || [];

const BY_URL = new Map(RESOURCE_ITEMS.map((it) => [it.url, it]));

/** 本站静态托管的绝对地址前缀（小程序端 `downloadFile` 必须给绝对地址）。 */
export const RESOURCE_ASSET_ORIGIN = 'https://soloassistant.github.io/chenbao';

/* ── 三道闸（抓取脚本与门禁共用同一份口径） ───────────────────────── */

/** 这个 host 允许自托管吗？白名单只有一个 host，其余一律不许可（fail-closed）。 */
export function resourceHostAllowed(host: string): boolean {
  if (!host || !RESOURCE_POLICY.host) return false;
  return host === RESOURCE_POLICY.host;
}

/** 这个角色在闭集里吗？（闭集外的资料不自动收） */
export function resourceRoleAllowed(role: string): boolean {
  if (!role) return false;
  return (RESOURCE_POLICY.includedRoles || []).includes(role);
}

/** 这一份的体积在单份上限之内吗？（等于上限算通过） */
export function resourceWithinFileCap(bytes: number): boolean {
  const cap = Number(RESOURCE_POLICY.maxFileBytes || 0);
  if (!cap) return false;
  return Number(bytes) > 0 && Number(bytes) <= cap;
}

/** 图书库总体积（字节） */
export function libraryTotalBytes(): number {
  return RESOURCE_ITEMS.reduce((n, it) => n + Number(it.bytes || 0), 0);
}

/**
 * 图书库总体积在上限之内吗？
 *
 * `totalBytes` 可注入 ⇒ 门禁能用**构造输入**断言边界行为（超上限必须不通过），
 * 而不是只断言「现在这一份恰好在上限内」—— 后者恒真，抓不住任何变异。
 */
export function libraryWithinTotalCap(totalBytes?: number): boolean {
  const cap = Number(RESOURCE_POLICY.maxTotalBytes || 0);
  if (!cap) return false;
  const total = totalBytes === undefined ? libraryTotalBytes() : Number(totalBytes);
  return total <= cap;
}

/* ── 寻址（与真题副本同一套平台差异） ─────────────────────────────── */

/** 这个源站直链在本站有没有自托管副本？ */
export function findResourceAsset(url: string): ResourceItem | null {
  if (!url) return null;
  return BY_URL.get(url) || null;
}

/** 本站副本的相对路径（`library/<role>/<file>.pdf`）；没有副本返回空串。 */
export function resourceAssetPath(url: string): string {
  const hit = findResourceAsset(url);
  return hit ? hit.path : '';
}

export type ResourcePlatform = 'h5' | 'weapp' | 'other';

/**
 * 本站副本的可访问地址（纯函数：端由入参决定）。
 * H5 ⇒ 相对地址（同源 ⇒ 无跨域 DNS/TLS、无 CORS、无 403）；
 * 小程序/其它端 ⇒ 绝对地址（`downloadFile` 不接受相对路径）。
 * 没有副本 ⇒ 空串（调用方必须回落到源站直链，不许假装有副本）。
 */
export function resourceAssetUrlFor(url: string, platform: ResourcePlatform): string {
  const rel = resourceAssetPath(url);
  if (!rel) return '';
  if (platform === 'h5') return `./${rel}`;
  return `${RESOURCE_ASSET_ORIGIN}/${rel}`;
}

/** 当前端上的本站副本地址（按构建端取 H5 / 小程序）。 */
export function resourceAssetUrl(url: string): string {
  const env = process.env.TARO_ENV;
  return resourceAssetUrlFor(url, env === 'h5' ? 'h5' : 'weapp');
}

/**
 * 站内阅读/下载**优先用本站副本**，没有副本才用源站直链。
 * `selfHosted: false` ⇒ 回落到源站直链，能不能读由源站决定（界面要如实说）。
 */
export function resolveResourceUrl(sourceUrl: string): { url: string; selfHosted: boolean } {
  const asset = resourceAssetUrl(sourceUrl);
  if (asset) return { url: asset, selfHosted: true };
  return { url: sourceUrl || '', selfHosted: false };
}

/** 下载文件名（人看得懂：科目码 + 角色）。 */
export function resourceFileName(sourceUrl: string): string {
  const hit = findResourceAsset(sourceUrl);
  if (!hit) return '';
  return `CAIE-${hit.code}-${hit.role}.pdf`;
}

/** 某个站内科目 id 的全部资料（按角色、标题排序）。 */
export function resourceItemsForSubject(subjectId: string): ResourceItem[] {
  if (!subjectId) return [];
  return RESOURCE_ITEMS.filter((it) => it.subjectId === subjectId).sort(
    (a, b) => a.role.localeCompare(b.role) || String(a.title).localeCompare(String(b.title))
  );
}

/** 资料角色 → i18n 键（界面显示的唯一来源；键定义见 src/store/language.ts 的 'resource.*' 段）。 */
export const RESOURCE_ROLE_LABEL_KEYS: Record<string, LangKey> = {
  syllabus: 'resource.role.syllabus',
  'syllabus-update': 'resource.role.syllabusUpdate',
  'grade-descriptions': 'resource.role.gradeDescriptions',
  'examiner-report': 'resource.role.examinerReport',
  guidance: 'resource.role.guidance',
  notice: 'resource.role.notice'
};

/** 资料角色的展示名（未映射的**原样返回**而不是显示成空）。 */
export function resourceRoleLabelKey(role: string): LangKey | string {
  return RESOURCE_ROLE_LABEL_KEYS[role] || role;
}
