#!/usr/bin/env node
/**
 * verify-p0-hotspot-ab-hidden —— 发布前 P0 门禁：热点页不得把 A/B 实验读数渲染给普通用户。
 *
 * 背景（2026-12-05）：library（热点）页的 AI 精选面板把「两臂命中率 / 样本数 / 重置统计」
 * 直接渲染在用户界面上。这些是实验指标，不是功能，普通用户既看不懂也不该看到；
 * 发布包必须完全不渲染。调试需要时，只允许在开发环境（process.env.NODE_ENV === 'development'）
 * 由开关打开。
 *
 * 门禁口径（与 .tools/verify-ui-states.mjs 同为静态源码断言，不启动浏览器）：
 *   ① 存在且仅存在一个开发态开关 SHOW_AFFINITY_AB，判定式必须是 === 'development'；
 *   ② 四处实验字段（abTitle / abLine / abInsufficient / abReset）的 JSX 渲染点
 *      必须整体位于 `{SHOW_AFFINITY_AB ? ( … ) : null}` 内，且文件中不存在第二个渲染点。
 *
 * 用法：node .tools/verify-p0-hotspot-ab-hidden.mjs
 * 退出码：0 = 全部 PASS；1 = 有 FAIL。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'src/pages/library/index.tsx');
const raw = fs.readFileSync(FILE, 'utf8');
const src = raw.replace(/\s+/g, ' ');

let pass = 0;
const failures = [];
function ok(cond, msg, detail = '') {
  if (cond === true) {
    pass++;
    console.log(`  ✓ ${msg}`);
  } else {
    failures.push(msg);
    console.log(`  ✗ ${msg}${detail ? ` — ${detail}` : ''}`);
  }
}

/** 字段在整份源码里出现的次数（用完整调用串，避免 abReset 误匹配 abResetDone） */
function countOccurrences(haystack, needle) {
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i !== -1) {
    n++;
    i = haystack.indexOf(needle, i + needle.length);
  }
  return n;
}

console.log('P0 热点页 A/B 读数可见性门禁');

// ① 开发态开关：必须是 === 'development'，不允许恒真 / 反逻辑
const flagDecl = /const SHOW_AFFINITY_AB = process\.env\.NODE_ENV === 'development';/.test(src);
ok(flagDecl, 'SHOW_AFFINITY_AB 仅在开发环境为真', '未找到 `const SHOW_AFFINITY_AB = process.env.NODE_ENV === \'development\';`');

// ② 实验读数整块必须被该开关包裹
const gateStart = src.indexOf('{SHOW_AFFINITY_AB ? (');
const gateEnd = gateStart >= 0 ? src.indexOf(') : null}', gateStart) : -1;
const gated = gateStart >= 0 && gateEnd > gateStart ? src.slice(gateStart, gateEnd) : '';
ok(gated.length > 0, 'A/B 读数整块位于 {SHOW_AFFINITY_AB ? ( … ) : null} 内', '未找到受开关控制的 JSX 块');

// ③ 四个实验字段的渲染点必须全部落在受控块内（文件里不允许有漏网的第二处）
const FIELDS = ["'library.abTitle'", "'library.abLine'", "'library.abInsufficient'", "'library.abReset'"];
for (const field of FIELDS) {
  const total = countOccurrences(src, field);
  const inside = countOccurrences(gated, field);
  ok(
    total > 0 && inside === total,
    `${field} 只出现在受控块内（共 ${total} 处）`,
    `整文件 ${total} 处，受控块内 ${inside} 处`
  );
}

// ④ 生产渲染分支：开关为真才渲染，条件里不得混入 debug 常量直出
ok(
  !/\{\s*SHOW_AFFINITY_AB\s*\|\|\s*true\s*\}/.test(src),
  '不存在「开关 || true」之类绕过开发态判断的写法'
);

console.log('');
if (failures.length) {
  console.log(`RESULT: FAIL (${failures.length} 项失败, ${pass} 项通过)`);
  process.exit(1);
}
console.log(`RESULT: PASS (${pass}/${pass})`);
