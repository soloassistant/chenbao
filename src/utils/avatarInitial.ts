/**
 * 首字头像的取字规则（2026-12-10）。
 *
 * 为什么不能直接 `name.slice(0, 1)`：
 *   1. `slice` 按 UTF-16 码元切，emoji 会被劈成半个代理对，渲染出 `�`。
 *   2. 昵称首字符是 emoji / 数字 / 标点时，产品口径是**回退默认头像**，
 *      不把 emoji 塞进圆里（emoji 会撑满字形、跨平台形态还不一致）。
 *
 * 只有两类字符允许进圆：
 *   · 汉字（基本区 + 扩展 A/B 等）—— 原样返回；
 *   · 拉丁字母 —— 统一大写：小写 a 的墨迹只有 x-height，在 flex 居中的圆里
 *     会比大写 A 低约 2PX（同字号实测），大写才是视觉居中。
 * 其余一律回退 `fallback`（与「昵称缺失」时同一个默认头像字）。
 *
 * 视觉对齐（字号/字重/行高）不在这里做，见 `styles/variables.scss` 的
 * `initial-avatar-glyph`：字号必须由圆直径派生，字重必须与昵称文本一致。
 */

/** 默认头像字：与昵称缺失时共用，避免出现第二套「默认」 */
const FALLBACK = '晨';

/** 汉字码点区间：基本区 / 扩展 A / 兼容区 / 扩展 B 及以后 */
function isHan(cp: number): boolean {
  return (
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x2ebef) ||
    (cp >= 0x30000 && cp <= 0x323af)
  );
}

export function avatarInitial(name?: string | null, fallback: string = FALLBACK): string {
  const text = (name || '').trim();
  if (!text) return fallback;
  // Array.from 按码点切，代理对（emoji）不会被劈开
  const first = Array.from(text)[0];
  if (!first) return fallback;
  const cp = first.codePointAt(0) || 0;
  if (isHan(cp)) return first;
  if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) return first.toUpperCase();
  return fallback;
}
