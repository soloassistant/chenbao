#!/usr/bin/env node
/**
 * peek-lines.mjs —— 把几何 JSON 还原成「行」，带 x 坐标，肉眼看版面用。
 *
 * 用法：node peek-lines.mjs <geom.json> [--pages 1-3] [--cols]
 */
import fs from 'node:fs';

const argv = process.argv.slice(2);
const file = argv[0];
const pagesArg = (argv.find((a) => a.startsWith('--pages=')) || '').slice(8);
const showCols = argv.includes('--cols');

function argPages(spec) {
  const out = [];
  if (!spec) return out;
  for (const part of spec.split(',')) {
    const p = part.trim();
    if (!p) continue;
    if (p.includes('-')) {
      const [a, b] = p.split('-');
      for (let i = Number(a); i <= Number(b); i++) out.push(i);
    } else out.push(Number(p));
  }
  return out;
}

/** 按 top 聚成行：垂直中心差 ≤ 3pt 视为同一行。 */
function buildLines(words, tol = 3) {
  const sorted = [...words].sort((a, b) => a.top - b.top || a.x0 - b.x0);
  const lines = [];
  for (const w of sorted) {
    const mid = (w.top + w.bottom) / 2;
    let target = null;
    for (const ln of lines) {
      if (Math.abs(ln.mid - mid) <= tol) { target = ln; break; }
    }
    if (!target) {
      target = { mid, top: w.top, bottom: w.bottom, words: [] };
      lines.push(target);
    }
    target.words.push(w);
    target.top = Math.min(target.top, w.top);
    target.bottom = Math.max(target.bottom, w.bottom);
    target.mid = (target.top + target.bottom) / 2;
  }
  lines.sort((a, b) => a.top - b.top);
  for (const ln of lines) ln.words.sort((a, b) => a.x0 - b.x0);
  return lines;
}

const doc = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const want = argPages(pagesArg);
for (const page of doc.pages) {
  if (want.length && !want.includes(page.page)) continue;
  console.log('='.repeat(90));
  console.log('PAGE ' + page.page + '  ' + page.width + 'x' + page.height);
  console.log('='.repeat(90));
  for (const ln of buildLines(page.words)) {
    const text = ln.words.map((w) => w.t).join(' ');
    if (showCols) {
      console.log(
        '  top=' + String(Math.round(ln.top)).padStart(4) +
        ' | ' + ln.words.map((w) => '@' + Math.round(w.x0) + ':' + w.t).join(' ')
      );
    } else {
      console.log('  top=' + String(Math.round(ln.top)).padStart(4) + ' | ' + text);
    }
  }
}
