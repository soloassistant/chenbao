#!/usr/bin/env node
/**
 * paper-host-coverage.mjs —— 「哪些 host 仍有缺口」的判定（共享纯函数）。
 *
 * ## 为什么抽出来（AGENTS.md 规则 18）
 *
 * 「一个 host 还有没有缺口」这件事有**两个消费方**：
 *   · 台账生成器 `.tools/make-paper-gap-registry.mjs` —— 决定**给不给**这个 host 写整 host 规则；
 *   · 门禁 `.tools/verify-paper-selfhost.mjs` —— 决定**该 host 有没有**整 host 规则。
 *
 * 之前两边各写各的判据 ⇒ 事实变了（某个 host 被全部内置）时，
 * 生成器认为「不用写规则了」，门禁仍要求「每个 host 都有规则」⇒ 门禁判红，
 * 而红的原因不是产品有缺陷，是**判据没跟上事实**。
 *
 * ⇒ 判据只有**一份**（本文件），两边都调用它；
 *   门禁**直接调用**本文件的纯函数、用**构造输入**断言行为（不读源码、不用正则守行为）。
 *
 * ## 口径
 *
 *   · 记账单位是**唯一 URL**（同 session 的 qp/ms 同址只算一个）；
 *   · `remain = 该 host 的唯一 URL 数 − 已内置的 URL 数`；
 *   · `remain > 0` ⇒ 该 host **仍有缺口**，必须有一条整 host 规则兜底（否则缺口没有归属依据）；
 *   · `remain <= 0` ⇒ 该 host **已全部内置**，不该再挂缺口规则（挂了就成过期声明，界面会误导）。
 */

/** 取 URL 的 host（取不到返回空串；不抛）。 */
export function hostOf(url) {
  if (!url) return '';
  try {
    return new URL(String(url)).host;
  } catch {
    return '';
  }
}

/**
 * 逐 host 的覆盖统计。
 *
 * @param {Array<{url?:string|null}>} slots 索引槽位（只用 url 字段）
 * @param {Array<{url?:string}>} hosted 已内置副本登记（一条一个 URL）
 * @returns {Map<string, {unique:number, hosted:number, remain:number}>}
 */
export function computeHostCoverage(slots, hosted) {
  const uniqueByHost = new Map();
  for (const s of slots || []) {
    const h = hostOf(s && s.url);
    if (!h) continue;
    let set = uniqueByHost.get(h);
    if (!set) {
      set = new Set();
      uniqueByHost.set(h, set);
    }
    set.add(String(s.url));
  }
  const hostedByHost = new Map();
  for (const it of hosted || []) {
    const url = it && it.url ? String(it.url) : '';
    const h = hostOf(url);
    if (!h) continue;
    let set = hostedByHost.get(h);
    if (!set) {
      set = new Set();
      hostedByHost.set(h, set);
    }
    set.add(url);
  }
  const out = new Map();
  for (const [h, urls] of uniqueByHost) {
    const hostedUrls = hostedByHost.get(h) || new Set();
    const unique = urls.size;
    const hostedCount = hostedUrls.size;
    out.set(h, { unique, hosted: hostedCount, remain: unique - hostedCount });
  }
  return out;
}

/**
 * 仍有缺口的 host（`remain > 0`）—— 这些 host **必须**有整 host 规则。
 * @param {Map<string, {remain:number}>} coverage
 * @returns {string[]}
 */
export function hostsNeedingRule(coverage) {
  const out = [];
  for (const [h, st] of coverage || new Map()) {
    if (st.remain > 0) out.push(h);
  }
  return out.sort();
}

/**
 * 需要规则却没规则的 host。
 * @param {string[]} needed hostsNeedingRule 的结果
 * @param {Array<{host?:string}>} rules 台账里的整 host 规则
 * @returns {string[]}
 */
export function findHostsWithoutRule(needed, rules) {
  const ruleHosts = new Set((rules || []).map((r) => r && r.host).filter(Boolean));
  return (needed || []).filter((h) => !ruleHosts.has(h));
}

/**
 * **过期规则**：挂在这类 host 上的整 host 规则。
 *   · 该 host 已全部内置（remain <= 0）—— 规则已成过期声明；
 *   · 该 host 根本不在索引里（覆盖率里没有）—— 规则指向不存在的 host。
 * @param {Map<string, {remain:number}>} coverage
 * @param {Array<{host?:string}>} rules
 * @returns {string[]}
 */
export function findStaleRuleHosts(coverage, rules) {
  const cov = coverage || new Map();
  const out = [];
  for (const r of rules || []) {
    const h = r && r.host ? String(r.host) : '';
    if (!h) continue;
    const st = cov.get(h);
    if (!st || st.remain <= 0) out.push(h);
  }
  return [...new Set(out)].sort();
}
