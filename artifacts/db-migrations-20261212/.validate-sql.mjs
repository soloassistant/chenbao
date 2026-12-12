#!/usr/bin/env node
/**
 * .validate-sql.mjs —— 自检 SQL 的静态体检（临时脚本，跑完即删）
 *
 * 本机没有 psql / docker，无法真跑 Postgres。能静态查的只有三类，也正是手写长 UNION 最容易犯的：
 *   ① 括号配平（每段语句独立计）
 *   ② 单引号配平（含 '' 转义）
 *   ③ 每个 UNION ALL 分支的顶层列数必须相等（列数不齐是 CTE 报错的第一原因）
 * 查不出来的：类型是否可比较、函数是否存在、语义对不对 —— 这些只能靠人读 + 第一次真跑。
 */
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const FILES = ['checks-01-before.sql', 'checks-02-after.sql'];

/** 与 verify-apply-package.mjs 同一套切分：跳过注释/字符串/美元引用后再数 ; */
function splitStatements(sql) {
  const out = [];
  let cur = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const two = sql.slice(i, i + 2);
    if (two === '--') {
      const nl = sql.indexOf('\n', i);
      const end = nl === -1 ? n : nl;
      cur += sql.slice(i, end);
      i = end;
      continue;
    }
    if (two === '/*') {
      const close = sql.indexOf('*/', i + 2);
      const end = close === -1 ? n : close + 2;
      cur += sql.slice(i, end);
      i = end;
      continue;
    }
    if (c === "'") {
      let j = i + 1;
      for (;;) {
        if (j >= n) break;
        if (sql[j] === "'" && sql[j + 1] === "'") { j += 2; continue; }
        if (sql[j] === "'") { j += 1; break; }
        j += 1;
      }
      cur += sql.slice(i, j);
      i = j;
      continue;
    }
    if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const close = sql.indexOf(m[0], i + m[0].length);
        const end = close === -1 ? n : close + m[0].length;
        cur += sql.slice(i, end);
        i = end;
        continue;
      }
    }
    if (c === ';') {
      out.push(cur);
      cur = '';
      i += 1;
      continue;
    }
    cur += c;
    i += 1;
  }
  if (cur.trim() !== '') out.push(cur);
  return out;
}

/** 去掉注释与字面量，只留结构字符，便于数括号/逗号 */
function structure(sql) {
  let out = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const two = sql.slice(i, i + 2);
    if (two === '--') { const nl = sql.indexOf('\n', i); i = nl === -1 ? n : nl; continue; }
    if (two === '/*') { const c = sql.indexOf('*/', i + 2); i = c === -1 ? n : c + 2; continue; }
    if (sql[i] === "'") {
      let j = i + 1;
      for (;;) {
        if (j >= n) break;
        if (sql[j] === "'" && sql[j + 1] === "'") { j += 2; continue; }
        if (sql[j] === "'") { j += 1; break; }
        j += 1;
      }
      out += "''";
      i = j;
      continue;
    }
    if (sql[i] === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const c = sql.indexOf(m[0], i + m[0].length);
        i = c === -1 ? n : c + m[0].length;
        out += '$$';
        continue;
      }
    }
    out += sql[i];
    i += 1;
  }
  return out;
}

let issues = 0;
for (const f of FILES) {
  const raw = fs.readFileSync(path.join(HERE, f), 'utf8');
  const stmts = splitStatements(raw).filter((s) => structure(s).trim() !== '');
  console.log(`\n${f}：${stmts.length} 条语句`);
  stmts.forEach((s, idx) => {
    const st = structure(s);
    const open = (st.match(/\(/g) || []).length;
    const close = (st.match(/\)/g) || []).length;
    if (open !== close) {
      issues++;
      console.log(`  FAIL 第 ${idx + 1} 条：括号不配平 (${open} 开 / ${close} 闭) —— ${st.trim().slice(0, 70)}`);
    }
    if (/''/.test(st) && (st.match(/'/g) || []).length % 2 !== 0) {
      issues++;
      console.log(`  FAIL 第 ${idx + 1} 条：单引号奇数个`);
    }
  });

  // 分支列数：按语句逐个检 —— 该语句第一个 WITH <n> AS ( … ) 的内部，
  // 以及（若其后没有第二个 CTE）它之后的尾部。
  // 不检的部分：checks-02 尾部的 `, v AS ( … ) SELECT … UNION ALL SELECT …`（两种层次混在一起，
  // 静态推断只会误报；那两段是 4 列 + 5 列，靠人读）。
  stmts.forEach((stmtText, idx) => {
    const cm = /WITH\s+\w+\s+AS\s*\(/i.exec(stmtText);
    if (!cm) return;
    const openIdx = cm.index + cm[0].length - 1;
    let depth = 0;
    let closeIdx = -1;
    for (let i = openIdx; i < stmtText.length; i++) {
      if (stmtText[i] === '(') depth++;
      else if (stmtText[i] === ')') { depth--; if (depth === 0) { closeIdx = i; break; } }
    }
    if (closeIdx === -1) return;
    const regions = [{ label: `第 ${idx + 1} 条 CTE 内部`, text: stmtText.slice(openIdx + 1, closeIdx) }];
    const tail = stmtText.slice(closeIdx + 1);
    if (!/AS\s*\(/i.test(tail)) regions.push({ label: `第 ${idx + 1} 条 CTE 之后`, text: tail });

    for (const r of regions) {
      const st = structure(r.text);
      if (!/UNION\s+ALL/i.test(st)) continue;
      const parts = st.split(/UNION\s+ALL/i);
      const arity = parts.map((b) => {
        let d = 0;
        let commas = 0;
        for (const ch of b) {
          if (ch === '(') d++;
          else if (ch === ')') d--;
          else if (ch === ',' && d === 0) commas++;
        }
        return commas + 1;
      });
      const distinct = [...new Set(arity)];
      if (distinct.length > 1) {
        issues++;
        console.log(`  FAIL ${r.label}：UNION ALL 分支列数不一致 → ${arity.join(',')}`);
      } else {
        console.log(`  PASS ${r.label}：${parts.length} 个 UNION ALL 分支列数一致 = ${distinct[0]}`);
      }
    }
  });
}

console.log(`\n${issues === 0 ? 'PASS' : 'FAIL'}  静态体检问题数：${issues}`);
process.exit(issues === 0 ? 0 : 1);
