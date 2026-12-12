// ============================================
// 数据保险箱（2026-10-31）：全量导出/导入的用户数据信封。
// 产品评估 §7.2 F + 设置缺口②——日程/待办/收藏/学习/记忆都是用户资产，
// 此前只有记账能导 CSV；换设备/清缓存前没有一个「把我的数据带走」的入口。
//
// 纯函数、零运行时依赖：键值的收集与写回在调用页（Taro storage 只能出现在那）。
// 这里只负责信封的**构造与校验** —— 导入是唯一会覆盖用户数据的路径，校验必须严格：
// 结构不对、版本不认识、keys 不是对象，一律拒绝，绝不「尽量恢复」。
// ============================================

export const VAULT_APP = 'morning-brief';
export const VAULT_VERSION = 1;

/**
 * 导入体量护栏：正常备份 ~几十 KB；2MB 开外基本是选错文件。
 * 放在纯函数里，页面与单测共用同一个上限（避免两处各写一份）。
 */
export const VAULT_MAX_BYTES = 2_000_000;

/** UTF-8 字节数：不依赖 TextEncoder（小程序端没有），按码点计数 */
export function utf8Bytes(input: string): number {
  let bytes = 0;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      // 代理对算一个 4 字节码点；孤立代理按 3 字节兜底
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

export interface VaultPayload {
  app: typeof VAULT_APP;
  version: typeof VAULT_VERSION;
  /** ISO 时间串 */
  exportedAt: string;
  /** 存储键 → 值（值已做 JSON 安全化：不可序列化的会被 collectVault 丢进 dropped） */
  keys: Record<string, unknown>;
}

export interface CollectVaultResult {
  payload: VaultPayload | null;
  /** 无法 JSON 安全化的键（调用页应如实提示，不能静默吞） */
  dropped: string[];
}

/** 导入校验结果：ok=false 时 error 是机器可判的原因码，detail 是给用户看的补充（如实际版本号） */
export type VaultValidateResult =
  | { ok: true; payload: VaultPayload }
  | { ok: false; error: string; detail?: string };

/**
 * 构造导出信封。每个值先过一遍 JSON 序列化（String/number/对象/数组都安全；
 * 含函数/循环引用的值进 dropped，**不写进信封**——导出一个会让导入端炸掉的值是埋雷）。
 * entries 为空（用户啥都没有）时 payload 仍合法，keys 是空对象。
 */
export function collectVault(
  entries: Record<string, unknown>,
  now: Date = new Date()
): CollectVaultResult {
  const keys: Record<string, unknown> = {};
  const dropped: string[] = [];
  for (const [k, v] of Object.entries(entries || {})) {
    try {
      keys[k] = JSON.parse(JSON.stringify(v ?? null));
    } catch {
      dropped.push(k);
    }
  }
  return {
    payload: {
      app: VAULT_APP,
      version: VAULT_VERSION,
      exportedAt: now.toISOString(),
      keys,
    },
    dropped,
  };
}

/**
 * 导入校验（**不落盘**——写回由调用页在校验通过后逐键执行）：
 *   · 必须是 JSON 对象，app 字段必须是 'morning-brief'（别人的备份别当我们的收）
 *   · version 只认 1（更高版本 = 更新的应用导出的，老代码解析不动，如实拒绝并提示升级）
 *   · keys 必须是普通对象；每个值再做一次 JSON 安全化（防手工编辑塞进函数/循环引用）
 * 校验通过返回整份 payload，调用页按自己的白名单决定写哪些键（**不必全收**）。
 */
export function validateVault(raw: unknown): VaultValidateResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'not-object' };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.app !== VAULT_APP) {
    return { ok: false, error: 'not-our-app', detail: typeof obj.app === 'string' ? obj.app : '' };
  }
  if (obj.version !== VAULT_VERSION) {
    return { ok: false, error: 'version-unsupported', detail: String(obj.version) };
  }
  const ts = typeof obj.exportedAt === 'string' ? Date.parse(obj.exportedAt) : NaN;
  if (!Number.isFinite(ts)) return { ok: false, error: 'bad-exportedAt' };
  if (!obj.keys || typeof obj.keys !== 'object' || Array.isArray(obj.keys)) {
    return { ok: false, error: 'bad-keys' };
  }
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj.keys as Record<string, unknown>)) {
    try {
      safe[k] = JSON.parse(JSON.stringify(v ?? null));
    } catch {
      return { ok: false, error: `bad-value:${k}` };
    }
  }
  return {
    ok: true,
    payload: { app: VAULT_APP, version: VAULT_VERSION, exportedAt: obj.exportedAt as string, keys: safe },
  };
}

/** 导出文件名：晨报数据备份-YYYYMMDD-HHmm.json（与记账导出同款中文命名习惯） */
export function buildVaultFilename(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `晨报数据备份-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.json`;
}

/** 导入读取结果：把「空 / JSON 错 / 结构错 / 太大 / 可用」分开，页面不再用一句「无效备份」兜底 */
export type VaultReadResult =
  | { kind: 'empty' }
  | { kind: 'too-large'; bytes: number; maxBytes: number }
  | { kind: 'json-error'; detail: string }
  | { kind: 'schema-error'; error: string; detail?: string }
  | { kind: 'ok'; payload: VaultPayload; bytes: number; keyCount: number };

/** 把 JSON.parse 的原始报错转成「第 N 行第 M 列」；浏览器/V8 的措辞不一致，取不到位置就保留原话 */
function describeJsonError(err: unknown, text: string): string {
  const msg = err instanceof Error ? err.message : String(err);
  const lineCol = /line (\d+) column (\d+)/i.exec(msg);
  if (lineCol) return `第 ${lineCol[1]} 行第 ${lineCol[2]} 列`;
  const posMatch = /position (\d+)/i.exec(msg);
  if (posMatch) {
    const pos = Math.max(0, Math.min(Number(posMatch[1]), text.length));
    const before = text.slice(0, pos);
    const line = before.split('\n').length;
    const col = pos - before.lastIndexOf('\n');
    return `第 ${line} 行第 ${col} 列`;
  }
  return msg.slice(0, 120);
}

/**
 * 读取并校验一份导入文本（纯函数，不碰 storage）。
 *
 * 页面只需要按 kind 分支给文案：
 *   empty       → 内容为空（粘贴框是空的 / 文件是 0 字节）
 *   too-large   → 选了别的文件（给出实际字节数）
 *   json-error  → JSON 语法错（给出第几行第几列；**不是**「不是晨报备份」）
 *   schema-error → 是合法 JSON 但不是可用备份（error 细分 app/版本/keys/字段）
 *   ok          → 可导入；bytes/keyCount 用于「已读取 N 字节 / N 个键」确认
 *
 * 旧入口（PromptModal 单行 Input）默认 140 字符上限，真实 3.4KB 备份一贴就被截断，
 * 随后 JSON.parse 失败却被报成「不是有效的晨报备份」—— 这条路径从此不再使用。
 */
export function readVaultText(raw: string, opts: { maxBytes?: number } = {}): VaultReadResult {
  const text = String(raw ?? '');
  if (!text.trim()) return { kind: 'empty' };
  const bytes = utf8Bytes(text);
  const maxBytes = opts.maxBytes ?? VAULT_MAX_BYTES;
  if (bytes > maxBytes) return { kind: 'too-large', bytes, maxBytes };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { kind: 'json-error', detail: describeJsonError(err, text) };
  }
  const res = validateVault(parsed);
  if (!res.ok) return { kind: 'schema-error', error: res.error, detail: res.detail };
  return {
    kind: 'ok',
    payload: res.payload,
    bytes,
    keyCount: Object.keys(res.payload.keys).length
  };
}

/**
 * 导入白名单过滤（2026-11-04，缺陷 X4）。
 *
 * 事故：`validateVault` 只校验信封结构，调用页随后 `Object.keys(payload.keys)` **全量写入**
 * Taro storage。于是手工编辑过的备份可以写任意键：`cloud-sync-owner`（伪造本机数据归属）、
 * `cloud-sync-meta:<uid>`（伪造同步确认时间）、`sxm-privacy-consent`（伪造合规同意）、
 * `h5-subscription`（伪造订阅缓存）…… 这是唯一会覆盖用户数据的路径，必须按白名单收口。
 *
 * 白名单 = 导出时收集的键集合（调用方传同步键清单：SYNC_KEYS + 本机已有的键族成员
 * + 旧版账本单键，见 pages/prefs 的保险箱导出/导入）：正常备份只可能包含这些键；
 * 其余一律**跳过并在 UI 如实计数**（不静默吞）。
 */
export function pickVaultKeys(
  keys: Record<string, unknown>,
  allowed: readonly string[]
): { accepted: Record<string, unknown>; skipped: string[] } {
  const allow = new Set(allowed);
  const accepted: Record<string, unknown> = {};
  const skipped: string[] = [];
  for (const [k, v] of Object.entries(keys || {})) {
    if (allow.has(k)) accepted[k] = v;
    else skipped.push(k);
  }
  return { accepted, skipped };
}
