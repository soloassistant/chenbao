#!/usr/bin/env node
/**
 * shot-hot-boards-world.mjs —— 「国际热点」分组的展示证据（2026-12-10）
 *
 * 拍两张 390 宽的今日热点页截图，**只在时区上做变量**：
 *   ① --timezone Asia/Shanghai   ⇒ 国内组照旧，国外组整块不出现（断言 world=null）
 *   ② --timezone America/New_York ⇒ 国外组出现，且有名次/标题/时间（断言逐条）
 *
 * 时区怎么切换的：走 CDP 的 Emulation.setTimezoneOverride（见 cdp-probe.mjs 的 --timezone），
 * 页面里 `Intl.DateTimeFormat().resolvedOptions().timeZone` 就是被改后的值 ——
 * 这正是 src/utils/region.ts 的判定输入，不需要改系统时区、不需要改源码、不需要开关。
 *
 * 用法:
 *   node .tools/static-server.js dist            # 另开一个终端（默认 8137）
 *   node .tools/shot-hot-boards-world.mjs http://127.0.0.1:8137 <outDir>
 *
 * 退出码：0 = 两张截图都符合预期；1 = 断言失败（仍会把已拍到的图留在 outDir）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const BASE = (process.argv[2] || 'http://127.0.0.1:8137').replace(/\/$/, '');
const OUT = path.resolve(process.argv[3] || path.join(ROOT, '.tmp-verify', 'hot-boards-world'));
fs.mkdirSync(OUT, { recursive: true });

const ROUTE = '/#/pages/library/index';

/** 在页面里量「国际热点」这一组到底在不在一屏 DOM 里 */
const EXPR = `(() => {
  const cls = (el) => (el && el.getAttribute && el.getAttribute('class')) || '';
  const text = (el) => (el && el.textContent ? el.textContent.trim() : '');
  const cards = Array.from(document.querySelectorAll('[class*="rankCard"]'));
  const cardTitles = cards.map((c) => text(c.querySelector('[class*="rankTitle"]')));
  const isWorld = (t) => t === '国际热点' || t === 'World';
  const idx = cardTitles.findIndex(isWorld);
  const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return ''; } })();
  const base = { tz, cardCount: cards.length, cardTitles };
  if (idx < 0) return JSON.stringify(Object.assign(base, { world: null }));
  const card = cards[idx];
  const tabs = Array.from(card.querySelectorAll('[class*="rankTab"]'))
    .filter((el) => !/rankTabs/.test(cls(el)))
    .map((el) => text(el));
  const rows = Array.from(card.querySelectorAll('[class*="rankRow"]')).map((r) => ({
    no: text(r.querySelector('[class*="rankNo"]')),
    title: text(r.querySelector('[class*="rankName"]')),
    right: text(r.querySelector('[class*="rankHot"]'))
  }));
  return JSON.stringify(Object.assign(base, {
    world: {
      title: cardTitles[idx],
      asOf: text(card.querySelector('[class*="rankAsOf"]')),
      tabs,
      rowCount: rows.length,
      rows: rows.slice(0, 5)
    }
  }));
})()`;

function probe(tz, png) {
  const args = [
    path.join(ROOT, '.tools', 'cdp-probe.mjs'),
    BASE + ROUTE,
    '390',
    '844',
    '--init-script',
    path.join(ROOT, '.tools', 'cdp-probe-session.js'),
    '--dismiss-splash',
    '--block-url',
    '*cdn.jsdelivr.net*',
    '--wait',
    '5000',
    '--idle-wait',
    '1200',
    '--timezone',
    tz,
    '--png',
    png,
    '--expr',
    EXPR
  ];
  const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });
  let parsed = null;
  try {
    parsed = JSON.parse((r.stdout || '').trim());
  } catch {
    parsed = { raw: (r.stdout || '').slice(-600), stderr: (r.stderr || '').slice(-400) };
  }
  return { tz, png, status: r.status, ...parsed };
}

const results = [];
results.push(probe('Asia/Shanghai', path.join(OUT, '390-domestic-hides-world.png')));
results.push(probe('America/New_York', path.join(OUT, '390-abroad-shows-world.png')));

const rows = [];
const check = (name, ok, detail = '') => rows.push({ name, ok: !!ok, detail });

const cn = results[0];
const abroad = results[1];
const cnVal = cn.value || {};
const abVal = abroad.value || {};

check('国内时区：页面读到的时区就是 Asia/Shanghai', cnVal.tz === 'Asia/Shanghai', String(cnVal.tz));
check('国内时区：国外组整块不在 DOM 里', cnVal.world === null, JSON.stringify(cnVal.world));
check('国内时区：国内热榜仍在（不是把整块热榜删了）', (cnVal.cardCount || 0) >= 1, `cards=${cnVal.cardCount} ${JSON.stringify(cnVal.cardTitles)}`);
check('境外时区：页面读到的时区就是 America/New_York', abVal.tz === 'America/New_York', String(abVal.tz));
check('境外时区：国外组出现且标题是「国际热点」', !!abVal.world && (abVal.world.title === '国际热点' || abVal.world.title === 'World'), abVal.world && abVal.world.title);
check('境外时区：国外组至少 3 条', (abVal.world && abVal.world.rowCount) >= 3, `rows=${abVal.world && abVal.world.rowCount}`);
check(
  '境外时区：每条都有标题',
  !!abVal.world && abVal.world.rows.length > 0 && abVal.world.rows.every((r) => r.title && r.title.length > 0),
  abVal.world && JSON.stringify(abVal.world.rows.map((r) => r.title.slice(0, 24)))
);
check(
  '境外时区：条目带时间（右列非空，来自 publishedAt）',
  !!abVal.world && abVal.world.rows.every((r) => r.right && r.right.length > 0),
  abVal.world && JSON.stringify(abVal.world.rows.map((r) => r.right))
);
check('境外时区：国外组有自己的来源 tab', !!abVal.world && abVal.world.tabs.length >= 2, abVal.world && abVal.world.tabs.join(' / '));
check('境外时区：显示「数据截至」', !!abVal.world && /数据截至|as of/.test(abVal.world.asOf || ''), abVal.world && abVal.world.asOf);

const summary = { base: BASE, at: new Date().toISOString(), results, checks: rows };
fs.writeFileSync(path.join(OUT, 'shot-summary.json'), JSON.stringify(summary, null, 2), 'utf8');

for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
for (const r of results) console.log(`[png] ${r.tz} → ${r.png}${r.pngBytes ? ` (${r.pngBytes} B)` : ''}`);
const fails = rows.filter((r) => !r.ok).length;
console.log(`\nPASS ${rows.length - fails} / FAIL ${fails} → ${path.join(OUT, 'shot-summary.json')}`);
process.exit(fails ? 1 : 0);
