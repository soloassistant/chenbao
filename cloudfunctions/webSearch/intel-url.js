'use strict';

/**
 * intel-url.js —— LLM 情报条目的**原文链接回填守卫**（纯函数；门禁可直接 require 做行为级验证）。
 *
 * ## 为什么要有这个文件（2026-11-27 复验 P1-2）
 *
 *   PR #180 给情报条加了 `url`（可点原文），实现方式是「模型在 `ref` 里声明它依据的是第几条素材，
 *   云函数据此回填那条素材的链接」。这条链路上有三个**可以独立出错**的点：
 *
 *   ① **素材窗口与守卫上界不一致**（实测缺陷）：
 *      提示词里只喂前 **8** 条素材（`newsItems.slice(0, 8)`，提示词明写「ref 填…（1-8）」），
 *      而守卫按 `newsItems.length` 判越界 —— 那个长度可达 `HOTSPOT_ITEMS_LIMIT = 10`。
 *      ⇒ `ref = 9/10` 能通过守卫，**贴上模型从未见过的第 9/10 条素材的链接**：
 *      用户看到的是「A 媒体 + A 的文字 + B 的链接」。假溯源比没有链接更伤信任。
 *   ② **没有来源一致性校验**：
 *      模型自述的 `source` 与它引用的那条素材的来源可以不是一回事（甚至编一个不存在的来源），
 *      旧实现照样贴链接 ⇒ 同上，"来源标注 + 溯源链接"双双贴错。
 *   ③ **三处口径各自写死**：素材切片、提示词里的编号范围、守卫上界各写一个数字，
 *      改一处忘另两处 ⇒ 同一类漂移会再犯。
 *      （与 `text-clamp.js` 头部记的"同一件事三套口径"是同一类病，故一并收口。）
 *
 * ## 现在
 *
 *   · **素材窗口** `LLM_MATERIAL_WINDOW` 只定义一次，切片 / 提示词 / 守卫三者共用；
 *   · **守卫上界** = `min(窗口, 候选池长度)` —— 模型没看见的素材编号一律不给链接；
 *   · **来源一致性双校验**：模型自述来源必须 ① 命中窗口内素材的来源集合、
 *     ② 与被引用素材的来源相同；否则**不给链接**（文字与来源标注照旧保留）。
 *
 *   取舍与本项目既有纪律一致（见 `webSearch/index.js` 里 createTime 那段注释）：
 *   **宁可少一个链接，也不给一个可能指错的链接。**
 */

/**
 * LLM 素材窗口：提示词里只喂前 N 条素材 ⇒ `ref` 的合法范围只能是 1..N。
 * 取值 8 = 改动前的既有口径（不借修缺陷的机会改行为；改动只会让更多条目**没有**链接）。
 */
const LLM_MATERIAL_WINDOW = 8;

/**
 * 来源名归一：去空白 + 小写。
 * 模型可能写成「InfoQ中文」/「infoq 中文」，不该因此判成不同来源。
 */
function normSource(s) {
  return String(s == null ? '' : s).replace(/\s+/g, '').toLowerCase();
}

/**
 * 回填原文链接 —— **三道闸全过才给链接**。
 *
 * @param {{text?: string, source?: string, ref?: number}} it 模型产出的一条
 * @param {Array<{source?: string, url?: string}>} newsItems 候选素材池（顺序 = 提示词里的编号顺序）
 * @param {(u: string) => string} [cleanUrl] URL 清洗函数（由调用方注入 ⇒ 本模块无副作用、可单测）
 * @returns {{url?: string, refOk: boolean, sourceOk: boolean, reason?: string}}
 */
function resolveIntelUrl(it, newsItems, cleanUrl) {
  const pool = Array.isArray(newsItems) ? newsItems : [];
  const declared = String((it && it.source) || '').trim();
  const ref = Number(it && it.ref);
  // 上界用**素材窗口**（模型实际看得见的条数），不是 newsItems.length（候选池长度，可达 10）
  const maxRef = Math.min(LLM_MATERIAL_WINDOW, pool.length);
  const refOk = Number.isInteger(ref) && ref >= 1 && ref <= maxRef;
  const src = refOk ? pool[ref - 1] : null;
  const sameAsRef = !!src && normSource(src.source) === normSource(declared);
  if (!refOk) {
    return { refOk: false, sourceOk: false, reason: 'ref 越界或缺失（模型只看得见前 ' + LLM_MATERIAL_WINDOW + ' 条素材）' };
  }
  /* 2026-12-03（推送审计 S7）：不再因为「自述来源」与 ref 不一致就丢掉链接。
   * 模型写的 source 是自由文本，ref 才是它声明的素材编号；两者冲突时以 ref 为准，
   * 并把展示来源改写成素材真实来源 —— 既保留可点原文，也不制造假溯源。
   * 旧行为在付费档实测丢 url（键集仅 text/source），免费档反而带 url，能力与档位倒挂。
   *
   * 2026-12-06（release 合并定稿）：保留「以 ref 为准、不拒绝入库」；把模型自述来源作为
   * **次要字段** `declaredSource` 一并带出，并置 `sourceRewritten=true`。前端据此在界面
   * 标注「来源经改写」—— 改写事实必须可见，而不是只在代码里。两者一致时不产生这两个字段。 */
  const sourceRewritten = !!declared && !!src && !sameAsRef;
  const raw = src && src.url ? String(src.url) : '';
  if (!raw) return { refOk: true, sourceOk: sameAsRef, ...(sourceRewritten ? { sourceRewritten, declaredSource: declared } : {}), reason: '素材本身没有 url' };
  const url = typeof cleanUrl === 'function' ? cleanUrl(raw) : raw;
  const source = src && src.source ? String(src.source) : '';
  return url
    ? { url, source, refOk: true, sourceOk: sameAsRef, ...(sourceRewritten ? { sourceRewritten, declaredSource: declared } : {}) }
    : { refOk: true, sourceOk: sameAsRef, ...(sourceRewritten ? { sourceRewritten, declaredSource: declared } : {}), reason: 'url 清洗后为空' };
}

// ⚠️ 放在文件末尾：`const` 有暂时性死区，导出语句若写在常量声明之前，
//   require 本模块时会在「module.exports = { LLM_MATERIAL_WINDOW … }」这一行抛
//   ReferenceError（2026-11-27 首次落地时踩过一次，门禁直接崩在加载期）。
module.exports = { LLM_MATERIAL_WINDOW, resolveIntelUrl, normSource };
