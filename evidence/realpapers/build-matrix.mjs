/**
 * 生成 paper-ms-matrix.csv：一行一份卷，覆盖「已入库的 62 条」+「目标矩阵的空缺行」。
 * 空缺行只写「发现到的链接」或「未找到」，并给出 gapReason / triedSources —— 不猜、不编。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/realPaperIndex.json'), 'utf8'));
const years = Array.from({ length: 11 }, (_, i) => 2016 + i);
const hub = fs.existsSync(path.join(HERE, 'gaokao-year-links.json'))
  ? JSON.parse(fs.readFileSync(path.join(HERE, 'gaokao-year-links.json'), 'utf8'))
  : {};

const TRIED = {
  gaokao: 'GaokaoHub（无答案页：-answer/-daan/-answers 均 404）、jxew.net（只放试题、无答案）',
  zhongkao: '21cnjy 资源页（预览无题干/付费）、组卷网（混卷/前端渲染）、常州教科研页（只有试题）',
  igcse: 'Dynamic Papers（QP + MS 页）',
  alevel: 'Dynamic Papers（QP + MS 页）',
  ap: 'apcentral.collegeboard.org（只有 PDF 列表）',
};
// 每个科目本轮实际探过的卷号（写进 gapReason，避免「12/22/32/42 之一」这种含糊话）
const paperList = {
  9231: ['12', '22', '32', '42'],
  9702: ['42', '22', '12'],
  9701: ['42', '22', '12'],
  9700: ['42', '22', '12'],
  9708: ['42', '32', '22', '12'],
  '0620': ['42', '22'],
  '0610': ['42', '22'],
  '0580': ['42', '22'],
  '0455': ['22', '42'],
  '0500': ['12', '22'],
  '0470': ['12', '42'],
};
const UNPROBED = '（本轮未探）';
const TRIED_MS_INTL = 'Dynamic Papers（QP + MS 页）';
const gapsFile = path.join(HERE, 'intl-gaps.json');
const intlGaps = fs.existsSync(gapsFile) ? JSON.parse(fs.readFileSync(gapsFile, 'utf8')).results : [];
const probedKey = new Set(intlGaps.map((r) => r.key));
const foundKey = new Set(intlGaps.filter((r) => r.found).map((r) => r.key));

// 第三批的实际尝试记录（逐行判「探过 / 未探」用）
const readJson = (f) => (fs.existsSync(path.join(HERE, f)) ? JSON.parse(fs.readFileSync(path.join(HERE, f), 'utf8')) : null);
const gkAtt = (readJson('gaokao-attempts.json') || { attempts: [] }).attempts;
const zkAtt = (readJson('zk-attempts.json') || { attempts: [] }).attempts;
const p0500 = (readJson('igcse-0500-attempts.json') || { attempts: [] }).attempts;
const gkAttBy = new Map(gkAtt.map((a) => [`${a.year}|${a.subject}`, a]));
const zkAttByYear = new Map();
for (const a of zkAtt) {
  const y = Number((a.id || '').match(/^zk-(\d{4})/)?.[1] || 0);
  if (y && !zkAttByYear.has(y)) zkAttByYear.set(y, a);
}
const p0500Years = new Set(p0500.map((a) => a.year));
// 第四批：中考 60 个空行逐行的站内搜索记录（year|subject）
const zkSearch = (readJson('zk-search-attempts.json') || { attempts: [] }).attempts;
const zkSearchBy = new Map(zkSearch.map((a) => [`${a.year}|${a.subject}`, a]));

const header = [
  'examSystem',
  'year',
  'subject',
  'paperName',
  'paperUrl',
  'paperStatus',
  'msUrl',
  'msSourceName',
  'msKind',
  'msStatus',
  'matchStatus',
  'gapReason',
  'triedSources',
  'checkedAt',
];
const rows = [];
const esc = (s) => `"${String(s == null ? '' : s).replace(/"/g, '""')}"`;

// 1) 已入库 62 条
for (const p of data.papers) {
  rows.push([
    p.examSystem,
    p.year,
    p.subject,
    p.paperName,
    p.sourceUrl,
    p.verified === '失效' ? 'dead' : p.spotCheck && p.spotCheck.result === 'pass' ? 'verified' : 'unverified',
    p.msUrl || '未找到',
    p.msSourceName || '未找到',
    p.msKind || '',
    p.msMatch === 'no-public-ms' ? 'not-found' : p.msMatch,
    p.msMatch || '',
    p.msMatch === 'no-public-ms' ? p.msNote : '',
    p.msMatch === 'no-public-ms' ? TRIED[p.examSystem] || TRIED.gaokao : TRIED_MS_INTL,
    p.msCheckedAt || p.checkedAt,
  ]);
}

// 2) 目标矩阵空缺行
const have = (sys, year, subject) =>
  data.papers.some((p) => p.examSystem === sys && p.year === year && p.subject === subject);

const gaokaoSubjects = ['语文', '数学', '英语', '物理', '化学', '生物'];
const gaokaoSlug = { 语文: 'chinese', 数学: 'math', 英语: 'english', 物理: 'physics', 化学: 'chemistry', 生物: 'biology' };
for (const y of years) {
  const links = (hub[y] && hub[y].links) || [];
  for (const subj of gaokaoSubjects) {
    if (have('gaokao', y, subj)) continue;
    const slug = gaokaoSlug[subj];
    const hit = links.find((l) => new RegExp(`-${slug}(-|$)`, 'i').test(l)) || '';
    const att = gkAttBy.get(`${y}|${subj}`);
    const opened = att && att.url ? att : null;
    const url = opened ? opened.url : hit ? `https://gaokaohub.com${hit}` : '未找到';
    const gap = opened
      ? `已打开该页但没通过题级核验（${opened.reason}）`
      : hit
        ? 'GaokaoHub 年列表有此链接，但本轮未抽查'
        : '已翻 GaokaoHub 该年列表，无该科卷页（定稿）';
    rows.push([
      'gaokao',
      y,
      subj,
      y >= 2021 ? '新课标 I 卷' : '全国 I 卷',
      url,
      opened && opened.ok ? 'verified' : opened ? 'rejected' : hit ? 'found-unverified' : 'not-found',
      '未找到',
      '未找到',
      '',
      'not-found',
      '',
      gap,
      opened ? `${TRIED.gaokao}；本行打开过：${opened.url}` : TRIED.gaokao,
      new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    ]);
  }
}

const intl = [
  ['alevel', '数学 9709', '9709'],
  ['alevel', '进阶数学 9231', '9231'],
  ['alevel', '物理 9702', '9702'],
  ['alevel', '化学 9701', '9701'],
  ['alevel', '生物 9700', '9700'],
  ['alevel', '经济 9708', '9708'],
  ['igcse', '物理 0625', '0625'],
  ['igcse', '化学 0620', '0620'],
  ['igcse', '生物 0610', '0610'],
  ['igcse', '数学 0580', '0580'],
  ['igcse', '经济 0455', '0455'],
  ['igcse', '英语一 0500', '0500'],
  ['igcse', '历史 0470', '0470'],
];
for (const y of years) {
  for (const [sys, subject, code] of intl) {
    if (have(sys, y, subject)) continue;
    const key = `${sys}|${subject}|${y}`;
    const probed = probedKey.has(key);
    const papers = (paperList[code] || ['12']).join('/');
    rows.push([
      sys,
      y,
      subject,
      `${code} ${sys === 'alevel' ? 'A Level' : 'IGCSE'} 试卷（未定卷号）`,
      '未找到',
      'not-found',
      '未找到',
      '未找到',
      '',
      'not-found',
      '',
      probed || (code === '0500' && p0500Years.has(y))
        ? code === '0500' && p0500Years.has(y)
          ? '已按 Dynamic Papers 探过 0500 的 11/13/21/23/31/32/41/42 卷号，没有可题级核验的页'
          : `已按 Dynamic Papers 探过 ${code} 的 ${papers} 卷号，没有可题级核验的页`
        : '本轮未探（该科目未列入本批探测）',
      probed || (code === '0500' && p0500Years.has(y)) ? TRIED[sys] : UNPROBED,
      new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    ]);
  }
}

const zkSubjects = ['语文', '数学', '英语', '物理', '化学', '生物'];
// 本轮真正打开过具体中考页的年份（2019/2020/2021/2025 已入库；2023/2024 探过但没成）
const zkProbed = new Set([2023, 2024]);
for (const y of years) {
  for (const subj of zkSubjects) {
    if (have('zhongkao', y, subj)) continue;
    const zkOpen = zkAttByYear.get(y);
    const zkSearchRec = zkSearchBy.get(`${y}|${subj}`);
    rows.push([
      'zhongkao',
      y,
      subj,
      '各省市卷',
      zkOpen ? zkOpen.url : '未找到',
      zkOpen ? 'rejected' : 'not-found',
      '未找到',
      '未找到',
      '',
      'not-found',
      '',
      zkOpen
        ? `已打开具体卷页但未通过（${zkOpen.reason}）`
        : zkProbed.has(y)
          ? '已打开过该年的具体中考页（21cnjy/组卷网），只给预览图或混卷，判未找到'
          : zkSearchRec
            ? `已用组卷站内搜索（返回 ${zkSearchRec.resultCount} 条，无「${y} 中考${subj}」卷页）`
            : '已试组卷站内搜索，未记录到该行结果',
      zkOpen
        ? `21cnjy 资源页；本行打开过：${zkOpen.url}`
        : zkSearchRec
          ? `组卷站内搜索：${zkSearchRec.searchUrl}；21cnjy 搜索入口 404、学科网搜索无题干`
          : '组卷站内搜索（未命中）',
      new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    ]);
  }
}

const apSubjects = [
  'calculus-ab', 'calculus-bc', 'statistics', 'physics-1', 'physics-2', 'chemistry', 'biology',
  'microeconomics', 'macroeconomics', 'psychology', 'human-geography', 'world-history', 'computer-science-a', 'environmental-science',
];
for (const s of apSubjects) {
  rows.push([
    'ap',
    2026,
    s,
    'AP (latest released)',
    '未找到',
    'not-found',
    '未找到',
    '未找到',
    '',
    'not-found',
    '',
    '无公开可题级核验页（定稿：官方只发 PDF，第三方为自编练习题，已确认不再探）',
    TRIED.ap,
    new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  ]);
}

const csv = [header.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n') + '\n';
fs.writeFileSync(path.join(HERE, 'paper-ms-matrix.csv'), csv, 'utf8');

const bySys = rows.reduce((a, r) => {
  a[r[0]] = a[r[0]] || { rows: 0, paper: 0, ms: 0, matched: 0, partial: 0, mismatch: 0, none: 0 };
  const s = a[r[0]];
  s.rows += 1;
  if (r[5] !== 'not-found') s.paper += 1;
  if (r[6] !== '未找到') s.ms += 1;
  if (r[9] === 'matched') s.matched += 1;
  else if (r[9] === 'partial') s.partial += 1;
  else if (r[9] === 'mismatch') s.mismatch += 1;
  else if (r[9] === 'not-found') s.none += 1;
  return a;
}, {});
console.log('rows', rows.length);
console.log(JSON.stringify(bySys, null, 1));
