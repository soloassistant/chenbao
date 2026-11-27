/**
 * 记账「数据来源授权」（2026-11-27）。
 *
 * 用户诉求：「记账可不可以导入或者由用户授权数据」⇒ 两条路：
 *  · **导入**：用户把账单文件交给本机（utils/ledgerImport.ts 的导入管线）；
 *  · **授权**：用户授权某个数据来源，本机记住这个授权（可撤回、可查）。
 *
 * 为什么单独一个模块、且**设备级**（不上云）：
 *  · 授权是「这台设备上我允许它处理哪类账单」的同意，不是账目内容 ⇒ 跟着账号同步
 *    会把 A 设备的授权带到 B 设备（等于替用户在新设备上开了权限）；
 *  · 所以存储 key 用 `mb_` 前缀（与 utils/permission.ts 的设备级同意态同一约定），
 *    **不进 SYNC_KEYS**（云同步只带账目本身）。
 *
 * 诚实边界（仓库铁律：不假装已开通）：
 *  「自动从来源拉取」需要第三方账单服务的资质与密钥（本机没有）⇒ 这里只做**授权框架**
 *  与**本地文件来源**的真实可用；远程 provider 的接入点留好（kind: 'remote'），
 *  但没有 provider 时就是「已授权、暂无可用来源」⇒ UI 必须如实这么说。
 */

import Taro from '@tarojs/taro';

/** 数据来源类型：file = 用户给本机的文件；remote = 第三方服务（需资质与密钥，未接入） */
export type LedgerSourceKind = 'file' | 'remote';

export interface LedgerAuthSource {
  id: string;
  /** 来源名（用户可自填，如「支付宝账单」） */
  name: string;
  kind: LedgerSourceKind;
  /** 授权范围说明（必须写清"数据不上传"这类事实） */
  scope: string;
  grantedAt: number;
  lastUsedAt?: number;
  /** 撤回时间；有值表示已撤回（保留记录而不是直接删 ⇒ 用户能看到自己授权过什么） */
  revokedAt?: number;
}

const STORAGE_KEY = 'mb_ledger_sources';

/** 读全部来源（设备级） */
export function listLedgerSources(): LedgerAuthSource[] {
  try {
    const raw = Taro.getStorageSync(STORAGE_KEY);
    if (!raw) return [];
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s) => s && typeof s.id === 'string' && typeof s.name === 'string');
  } catch (err) {
    console.error('[ledgerAuth] read failed:', err);
    return [];
  }
}

function writeAll(list: LedgerAuthSource[]): boolean {
  try {
    Taro.setStorageSync(STORAGE_KEY, list);
    return true;
  } catch (err) {
    console.error('[ledgerAuth] write failed:', err);
    return false;
  }
}

/** 授权（或更新授权）一个来源；同名来源视为续期而不是新增 */
export function grantLedgerSource(
  name: string,
  kind: LedgerSourceKind,
  scope: string
): LedgerAuthSource | null {
  const trimmed = String(name || '').trim().slice(0, 40);
  if (!trimmed) return null;
  const list = listLedgerSources();
  const existing = list.find((s) => s.name === trimmed && !s.revokedAt);
  const now = Date.now();
  if (existing) {
    existing.scope = scope;
    existing.lastUsedAt = now;
    writeAll(list);
    return existing;
  }
  const source: LedgerAuthSource = {
    id: `src_${now.toString(36)}_${Math.abs(hash32(trimmed)).toString(36)}`,
    name: trimmed,
    kind,
    scope,
    grantedAt: now
  };
  list.push(source);
  writeAll(list);
  return source;
}

/** 撤回一个来源（保留记录，标 revokedAt ⇒ 用户能看到"我曾授权过什么"） */
export function revokeLedgerSource(id: string): boolean {
  const list = listLedgerSources();
  const hit = list.find((s) => s.id === id);
  if (!hit) return false;
  hit.revokedAt = Date.now();
  return writeAll(list);
}

/** 记录一次使用（用于"上次使用"展示） */
export function recordLedgerSourceUse(id: string): void {
  const list = listLedgerSources();
  const hit = list.find((s) => s.id === id);
  if (!hit) return;
  hit.lastUsedAt = Date.now();
  writeAll(list);
}

/** 该来源是否仍处于授权中 */
export function isLedgerSourceAuthorized(name: string): boolean {
  const trimmed = String(name || '').trim();
  if (!trimmed) return false;
  return listLedgerSources().some((s) => s.name === trimmed && !s.revokedAt);
}

/** 已授权但当前没有可用 provider 的来源（远程拉取未接入 ⇒ UI 必须如实说明） */
export function listSourcesWithoutProvider(): LedgerAuthSource[] {
  return listLedgerSources().filter((s) => !s.revokedAt && s.kind === 'remote');
}

function hash32(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  }
  return h;
}
