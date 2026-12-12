#!/usr/bin/env node
/**
 * fill-paper-ms.mjs —— 给索引里「有 qp、没有 ms」的 CAIE 卷**实测**补上评分标准直链。
 *
 * ## 为什么要有这个脚本
 *
 * 索引 `src/data/papers.json` 里 CAIE 有 4 份卷是「有 qp、ms 为空」的（用户点得到卷子、
 * 却拿不到评分标准）。上一轮登记为「可补（源站有公开直链形态与 qp 一致，本轮未抓）」——
 * 当时是**没网**，不是源站没有。
 *
 * 为什么不能手写：手写 URL 等于把「按命名规律猜出来的地址」写进产品 ⇒ 点进去是 404。
 * 这个仓库的硬规矩是「**只收实测存在的文件**」（见 `.tools/build-papers-index.mjs` 的口径 ①）。
 *
 * ## 口径（硬要求）
 *
 *   ① **只处理 cie 板**：其它板缺 ms 是「来源受限」（要登录/付费），实测了也拿不到。
 *   ② **只处理 qp 非空、ms 为空**的 session（已填的不动 ⇒ 幂等）。
 *   ③ ms 直链形态 = qp 直链**只把文件名里的 `_qp_` 换成 `_ms_`**（同科目/考季/卷号）。
 *   ④ **只写实测存在的**：status ∈ {200, 206} **且** content-type 含 pdf
 *      **且** 文件头是 `%PDF` **且** 字节数 > 0（实测踩过：源站对没上传的 ms 返回
 *      **200 + application/pdf + 0 字节** ⇒ 那是占位，不是文件 ⇒ 不写）。
 *   ⑤ **只有 404 判「确定不存在」**；`{0,429,500,502,503,504,520,522,525}` 判「不确定」，
 *      重试 3 次后仍失败 ⇒ 记 `unresolved`，**不写盘**（不猜、不补）。
 *   ⑥ **写回保持原格式**：单行压缩 JSON + 原有 BOM/换行风格；写盘前做**原样往返自检**
 *      （除被填的 ms 字段外，逐字不变）。
 *
 * ## 用法
 *
 *   node .tools/fill-paper-ms.mjs [--dry-run] [--expect-min=N] [--out=<path>]
 *
 * ⚠️ `--out` 默认写 `src/data/papers.json`；`--dry-run` 不写盘。
 * ⚠️ 网络不可达时**不要**改 sha256/形态去迁就本地文件（同 `.tools/restore-paper-assets-offline.mjs` 的纪律）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};
const OUT = arg('out') ? path.resolve(ROOT, String(arg('out'))) : path.join(ROOT, 'src', 'data', 'papers.json');
const DRY = !!arg('dry-run');
const EXPECT_MIN = Number(arg('expect-min', 0));

/** 只有 404 判「确定不存在」；其余异常状态判「不确定」 */
const NOT_FOUND = 404;
const RETRYABLE = new Set([0, 429, 500, 502, 503, 504, 520, 522, 525]);

/**
 * 实测一个 URL，返回 { status, type, bytes, sha, head }。
 * 用 GET 而非 HEAD：实测过某些源站对 HEAD 与 GET 表现不一致（HEAD 常常不给 content-length）。
 */
async function probe(url) {
  try {
    const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } });
    const buf = Buffer.from(await r.arrayBuffer());
    return {
      status: r.status,
      type: String(r.headers.get('content-type') || ''),
      bytes: buf.length,
      sha: crypto.createHash('sha256').update(buf).digest('hex'),
      head: buf.subarray(0, 5).toString('latin1')
    };
  } catch (e) {
    return { status: 0, type: '', bytes: 0, sha: '', head: '', err: String((e && e.message) || e) };
  }
}

/** 重试到「确定」为止：404 立刻返回，其它异常状态重试 3 次。 */
async function probeStable(url) {
  let last = null;
  for (let i = 0; i < 3; i += 1) {
    last = await probe(url);
    if (last.status === NOT_FOUND) return { ...last, verdict: 'not-found' };
    if (!RETRYABLE.has(last.status)) return { ...last, verdict: 'final' };
    await new Promise((r) => setTimeout(r, 800 * (i + 1)));
  }
  return { ...last, verdict: 'unresolved' };
}

/** 这个响应是不是「一份真的 PDF」 */
function isRealPdf(r) {
  return (
    (r.status === 200 || r.status === 206) &&
    /pdf/i.test(r.type) &&
    r.bytes > 0 &&
    r.head === '%PDF-'
  );
}

/* ── 1. 读索引 ── */
if (!fs.existsSync(OUT)) {
  console.error(`✗ 找不到索引文件：${OUT}`);
  process.exit(2);
}
const rawText = fs.readFileSync(OUT, 'utf8');
const hasBom = rawText.charCodeAt(0) === 0xfeff;
const eol = rawText.includes('\r\n') ? '\r\n' : '\n';
const data = JSON.parse(rawText.replace(/^\uFEFF/, ''));
const cie = data.boards.find((b) => b.id === 'cie');
if (!cie) {
  console.error('✗ 数据里没有 cie 板');
  process.exit(1);
}

/* ── 2. 收集「有 qp、没有 ms」的 session ── */
const targets = [];
for (const s of cie.subjects) {
  for (const u of s.units) {
    for (const ss of u.sessions) {
      if (!ss.qp) continue;
      if (ss.ms) continue;
      const msUrl = String(ss.qp).replace(/_qp_/, '_ms_');
      if (msUrl === ss.qp) continue;   // 形态不匹配 ⇒ 不猜
      targets.push({ subject: s.id, unit: u.code, y: ss.y, m: ss.m, qp: ss.qp, msUrl, ss });
    }
  }
}
console.log(`cie 板里「有 qp、没有 ms」的 session：${targets.length} 份`);
if (!targets.length) {
  console.log('（没有要补的 ⇒ 直接退出，不写盘）');
  process.exit(0);
}

/* ── 3. 逐条实测 ── */
const results = [];
for (const t of targets) {
  const r = await probeStable(t.msUrl);
  const usable = isRealPdf(r);
  const verdict = usable ? 'usable' : (r.verdict === 'not-found' ? 'not-found' : 'unresolved');
  results.push({ ...t, r, verdict, usable });
  const tag = `${t.subject}/${t.unit} ${t.y}-${String(t.m).padStart(2, '0')}`;
  if (usable) {
    console.log(`  ✓ ${tag} ⇒ ms 可取（${r.bytes} B, sha ${r.sha.slice(0, 16)}…）`);
  } else if (verdict === 'not-found') {
    console.log(`  · ${tag} ⇒ 404（**确定不存在**：源站没上传这份评分标准）`);
  } else {
    console.log(`  ! ${tag} ⇒ ${r.status} ${r.bytes} B（不确定 ⇒ 不写盘）`);
  }
}

const usableList = results.filter((x) => x.usable);
const notFoundList = results.filter((x) => x.verdict === 'not-found');
const unresolvedList = results.filter((x) => x.verdict === 'unresolved');

console.log(
  `\n汇总：可补 ${usableList.length} 份 / 确定不存在 ${notFoundList.length} 份 / 不确定 ${unresolvedList.length} 份`
);
if (unresolvedList.length) {
  console.log('不确定的（不写盘、如实登记）：' + unresolvedList.map((x) => `${x.subject}/${x.unit} ${x.y}`).join('、'));
}
if (EXPECT_MIN > 0 && usableList.length < EXPECT_MIN) {
  console.error(`✗ 可补数量 ${usableList.length} < 期望下限 ${EXPECT_MIN} ⇒ 不写盘。`);
  process.exit(3);
}

if (DRY) {
  console.log('\n--dry-run：不写盘。--');
  process.exit(0);
}
if (!usableList.length) {
  console.log('\n没有可补的 ⇒ 不写盘。');
  process.exit(0);
}

/* ── 4. 写盘（只改 ms 字段；原样往返自检）── */
for (const x of usableList) x.ss.ms = x.msUrl;
const outText = JSON.stringify(data);
const tail = rawText.endsWith('\n') ? eol : '';

/**
 * 原样往返自检：把**被填的那几条 ms 还原成空**（= 它们原来的值），
 * 剩下的部分必须与原文件逐字相同 —— 否则说明脚本改了别的东西 ⇒ 不写盘。
 *
 * ⚠️ 必须在**独立解析出来的副本**上还原（`after`），不能改 `data` 里的对象
 *    （那是同一批引用，改了就把要写的内容也改掉了 —— 实测踩过：自检永远失败）。
 */
const before = JSON.parse(rawText.replace(/^\uFEFF/, ''));
const after = JSON.parse(outText);
const fillKeys = new Set(usableList.map((x) => `${x.subject}|${x.unit}|${x.y}|${x.m}`));
const cieAfter = after.boards.find((b) => b.id === 'cie');
for (const s of cieAfter.subjects) {
  for (const u of s.units) {
    for (const ss of u.sessions) {
      if (fillKeys.has(`${s.id}|${u.code}|${ss.y}|${ss.m}`)) ss.ms = '';
    }
  }
}
if (JSON.stringify(before) !== JSON.stringify(after)) {
  console.error('✗ 原样往返自检失败（除 ms 外还有别的变化）⇒ 不写盘。');
  process.exit(3);
}

const finalText = outText + tail;
fs.writeFileSync(OUT, finalText, 'utf8');
console.log(
  `\n✓ 已写 ${path.relative(ROOT, OUT).split(path.sep).join('/')}：补了 ${usableList.length} 份 ms 直链` +
  `（${usableList.map((x) => `${x.subject}/${x.unit}`).join('、')}）；BOM=${hasBom ? '保留' : '无'}`
);
