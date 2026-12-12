// 收件箱日志隐私门禁（发布前 P0）
//
// 背景：src/pages/inbox/index.tsx 曾把完整的 AI 提取结果 JSON.stringify 后
// 打进 console.info，会议时间、约定、账单金额、地点、人名都会落进控制台。
//
// 本门禁不改提取逻辑，只对「日志输出」做断言：把源码里每条 console 调用的
// 参数放进哨兵作用域求值，日志文本里只要出现任何一个用户内容哨兵即失败。
// 允许保留的日志：条数、耗时、是否成功等不含内容的元信息。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 2026-12-06：默认路径由**脚本自身位置**推导，不依赖 cwd。
// 旧版用 `process.cwd()` ⇒ 从别的目录跑会指向另一棵树，ENOENT 崩溃且报错信息误导
// （看起来像源码没了，实际只是 cwd 不对）。仓库约定是「默认路径由脚本自身位置推导」。
const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = HERE;
const FILE = path.join(ROOT, 'src', 'pages', 'inbox', 'index.tsx');

const M = (tag) => `__LEAK_${tag}__`;

// 每个用户内容字段一个唯一哨兵值。日志里命中任意一个即视为泄露。
const marker = {
  title: M('TITLE'),
  summary: M('SUMMARY'),
  note: M('NOTE'),
  content: M('CONTENT'),
  text: M('TEXT'),
  body: M('BODY'),
  startTime: M('START_TIME'),
  endTime: M('END_TIME'),
  dueDate: M('DUE_DATE'),
  time: M('TIME'),
  amount: 987654321,
  price: 987654322,
  location: M('LOCATION'),
  address: M('ADDRESS'),
  name: M('NAME'),
  word: M('WORD'),
  meaning: M('MEANING'),
  tag: M('TAG'),
  url: M('URL')
};

const eventLike = {
  title: marker.title,
  startTime: marker.startTime,
  endTime: marker.endTime,
  location: marker.location,
  note: marker.note,
  source: marker.text,
  status: 'pending',
  updatedAt: 1
};
const todoLike = {
  title: marker.title,
  dueDate: marker.dueDate,
  source: marker.text,
  status: 'pending',
  updatedAt: 1
};
const resultLike = {
  events: [eventLike],
  todos: [todoLike],
  bills: [{ title: marker.title, amount: marker.amount, dueDate: marker.dueDate, source: marker.text }],
  shoppingItems: [{ title: marker.title, note: marker.note, source: marker.text }],
  vocabularies: [{ word: marker.word, meaning: marker.meaning, source: marker.text }],
  collection: {
    title: marker.title,
    summary: marker.summary,
    tags: [marker.tag],
    url: marker.url,
    sourceType: 'article',
    createTime: marker.time,
    updatedAt: 1
  },
  note: marker.note
};

// 可能承载用户内容的标识符 -> 哨兵值
const SCOPE = {
  result: resultLike,
  next: [{ title: marker.title, time: marker.time, summary: marker.summary, tags: [marker.tag] }],
  drafts: [{ title: marker.title, time: marker.time, summary: marker.summary, tags: [marker.tag] }],
  bills: resultLike.bills,
  shoppingHits: resultLike.shoppingItems,
  vocabHits: resultLike.vocabularies,
  collection: resultLike.collection,
  evt: eventLike,
  todo: todoLike,
  res: { saved: 1, title: marker.title, summary: marker.summary, note: marker.note },
  // 2026-12-06（P0-2 补强）：提取/确认失败的日志都改成「阶段 + 错误码 + 耗时 + 条数」。
  // 只读 text/images/checked 的 length 是安全的；作用域补上这些标识符，
  // 让真打内容仍能命中哨兵，同时 length 不会被误判成未定义。
  startedAt: 123,
  confirmStartedAt: 123,
  errCode: 'request_failed',
  text: marker.text,
  images: [marker.url],
  checked: [{ key: 'd1', kind: 'event', title: marker.title, time: marker.time }]
};
const ROOTS = Object.keys(SCOPE);
const ROOT_RE = new RegExp(`\\b(${ROOTS.join('|')})\\b`);

const MARKERS = [
  marker.title,
  marker.summary,
  marker.note,
  marker.content,
  marker.text,
  marker.body,
  marker.startTime,
  marker.endTime,
  marker.dueDate,
  marker.time,
  marker.location,
  marker.address,
  marker.name,
  marker.word,
  marker.meaning,
  marker.tag,
  marker.url,
  String(marker.amount),
  String(marker.price)
];

const src = fs.readFileSync(FILE, 'utf8');

// 从 '(' 起截取配平的参数串，跳过字符串 / 模板 / 注释。
function readArgs(text, openIndex) {
  let depth = 0;
  let quote = null;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      continue;
    }
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) return text.slice(openIndex + 1, i);
    }
  }
  return null;
}

// 去掉单/双引号字符串后再找标识符，避免把日志文案里的 "result" 当成变量。
function stripStrings(code) {
  return code.replace(/'([^'\\]|\\.)*'/g, "''").replace(/"([^"\\]|\\.)*"/g, '""');
}

const CALL_RE = /console\s*\.\s*(?:info|log|warn|error|debug|trace)\s*\(/g;
let inspected = 0;
let audited = 0;
let failed = 0;

for (let m = CALL_RE.exec(src); m; m = CALL_RE.exec(src)) {
  inspected++;
  const openIndex = m.index + m[0].length - 1;
  const args = readArgs(src, openIndex);
  if (args === null) continue;
  if (!ROOT_RE.test(stripStrings(args))) continue;
  audited++;

  const line = src.slice(0, m.index).split('\n').length;
  const rel = 'src/pages/inbox/index.tsx';

  let values;
  try {
    const fn = new Function(...ROOTS, `return [${args}];`);
    values = fn(...ROOTS.map((r) => SCOPE[r]));
  } catch (err) {
    failed++;
    console.log(`FAIL ${rel}:${line} 无法审计含内容的日志调用: ${err.message}`);
    continue;
  }

  const text = values
    .map((v) => {
      if (typeof v === 'string') return v;
      try {
        return JSON.stringify(v);
      } catch {
        return String(v);
      }
    })
    .join(' ');
  const hit = MARKERS.find((mk) => text.includes(mk));
  if (hit) {
    failed++;
    console.log(`FAIL ${rel}:${line} 日志含用户内容字段（命中 ${hit}）: ${text.slice(0, 160)}`);
  }
}

console.log(`INFO 审计 ${inspected} 条 console，其中 ${audited} 条引用提取内容`);
console.log(failed === 0 ? 'INBOX LOG PRIVACY PASS' : `INBOX LOG PRIVACY FAIL ${failed} case(s)`);
process.exit(failed === 0 ? 0 : 1);
