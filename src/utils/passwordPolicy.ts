/**
 * 密码策略（P3-2，2026-12-08）—— **注册 / 找回重置 / 已登录改密三处共用一份**。
 *
 * 为什么必须有：改前三条路径都只判 `length >= 8`，于是 `12345678` / `password` /
 * `11111111` 全部能设。这类口令在撞库与凭证填充里是第一批被尝试的，且用户自己
 * 完全看不出问题。本模块把「长度 + 常见弱口令 + 明显规律 + 与账号相同」收口到一处，
 * 三处调用同一个函数，避免各写一套后口径漂移。
 *
 * ⚠️ 这是**前端提示**，不是安全边界：真正的强度校验必须在认证服务端。
 *    WorkBuddy 平台是否有该策略未验证（见审计 U1/U2），本模块只保证「我们这侧不再放行」。
 * ⚠️ 零依赖、不 import Taro —— 门禁要在 Node 里直接求值（与 phoneIntl 同纪律）。
 */

export const MIN_PASSWORD_LENGTH = 8;

/**
 * 常见弱口令（小写比对）。来源：公开的年度弱口令榜单里与中文用户高度重合的一批，
 * 加上本项目语境下最可能被随手输入的几组。**只放确定该拒的**，不追求大而全
 * （大表会拖慢首屏，且真正的泄露库检查应走服务端 k-anonymity）。
 */
const COMMON_WEAK = new Set<string>([
  '12345678',
  '123456789',
  '1234567890',
  '1234567a',
  '123456a',
  'a123456',
  'a1234567',
  'a12345678',
  'abcdefgh',
  'abcd1234',
  'abc12345',
  'abc123456',
  'qwertyui',
  'qwerty123',
  'qwerty12',
  '1qaz2wsx',
  '1q2w3e4r',
  '1qazxsw2',
  'zaq12wsx',
  'asdfghjk',
  'zxcvbnm',
  'zxcvbnm1',
  'password',
  'password1',
  'password123',
  'passw0rd',
  'p@ssw0rd',
  'p@ssword',
  'iloveyou',
  'sunshine',
  'princess',
  'football',
  'baseball',
  'superman',
  'trustno1',
  'welcome1',
  'welcome123',
  'admin123',
  'admin1234',
  'administrator',
  'root1234',
  'test1234',
  'guest123',
  'changeme',
  'letmein1',
  'monkey123',
  'dragon123',
  'master123',
  '11111111',
  '00000000',
  '88888888',
  '66666666',
  '12341234',
  '12121212',
  '11223344',
  '123123123',
  '654321',
  '987654321',
  '87654321',
  '5201314520',
  'woaini1314',
  'woaini520',
  'qq123456',
  'aa123456',
  'aa12345678',
  'woshishui',
  'zhang123',
  'wang1234',
  'li123456',
  'chenbao123',
  'morning123'
]);

export type PasswordIssue = 'empty' | 'short' | 'weak' | 'same-as-account' | null;

export interface PasswordCheck {
  ok: boolean;
  issue: PasswordIssue;
}

/** 是否是「同一个字符重复」「连续升/降序」「键盘行」这类一眼可猜的形态 */
function hasObviousPattern(lower: string): boolean {
  if (lower.length < 6) return false;
  // 全同字符
  if (/^(.)\1+$/.test(lower)) return true;
  // 纯连续升序 / 降序（12345678 / 87654321 / abcdefgh）
  let asc = true;
  let desc = true;
  for (let i = 1; i < lower.length; i += 1) {
    const delta = lower.charCodeAt(i) - lower.charCodeAt(i - 1);
    if (delta !== 1) asc = false;
    if (delta !== -1) desc = false;
  }
  if (asc || desc) return true;
  // 键盘行走（qwerty / asdfgh / zxcvbn）
  return /qwerty|asdfgh|zxcvbn|1qaz|2wsx|qazwsx/.test(lower);
}

/**
 * 校验新密码。`account` 传入邮箱/手机号时，会拒绝「密码就是账号」及其本地部分
 * （如 a@b.com → 密码不能是 `a`；13800138000 → 不能是 `13800138000`）。
 */
export function checkPassword(password: string, account?: string): PasswordCheck {
  const pwd = String(password ?? '');
  if (!pwd) return { ok: false, issue: 'empty' };
  if (pwd.length < MIN_PASSWORD_LENGTH) return { ok: false, issue: 'short' };
  const lower = pwd.toLowerCase();
  if (COMMON_WEAK.has(lower)) return { ok: false, issue: 'weak' };
  if (hasObviousPattern(lower)) return { ok: false, issue: 'weak' };
  const acc = String(account ?? '').trim().toLowerCase();
  if (acc) {
    const digits = acc.replace(/\D/g, '');
    const local = acc.includes('@') ? acc.split('@')[0] : acc;
    if (lower === acc || (local && lower === local) || (digits.length >= 6 && lower === digits)) {
      return { ok: false, issue: 'same-as-account' };
    }
  }
  return { ok: true, issue: null };
}

export type PasswordStrength = 'weak' | 'fair' | 'strong';

/**
 * 强度提示（**只用于文案**，不参与放行判定 —— 放行只认 checkPassword）。
 * 口径：长度是主因，字符类多样性是次因。少于 8 位一律 weak。
 */
export function passwordStrength(password: string): PasswordStrength {
  const pwd = String(password ?? '');
  if (pwd.length < MIN_PASSWORD_LENGTH) return 'weak';
  const lower = pwd.toLowerCase();
  if (COMMON_WEAK.has(lower) || hasObviousPattern(lower)) return 'weak';
  let classes = 0;
  if (/[a-z]/.test(pwd)) classes += 1;
  if (/[A-Z]/.test(pwd)) classes += 1;
  if (/\d/.test(pwd)) classes += 1;
  if (/[^A-Za-z0-9]/.test(pwd)) classes += 1;
  if (pwd.length >= 12 && classes >= 3) return 'strong';
  if (pwd.length >= 10 && classes >= 2) return 'fair';
  if (classes >= 3) return 'fair';
  return 'weak';
}
