/**
 * 生成 entries.json（采证输入）。
 * 手工维护的部分保留在前面；逐年条目在这里按规则展开，避免手写 22 条同类 URL 出错。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const prev = JSON.parse(fs.readFileSync(path.join(HERE, 'entries.json'), 'utf8'));
const byId = new Map(prev.map((e) => [e.id, e]));

// 保留：高考 2021–2025 的已核验卷（含数学/物理）+ 全部「未核验」采证
const keep = prev.filter((e) => e.reject || (e.examSystem === 'gaokao' && e.year >= 2021));
// 丢掉会被逐年条目替代的旧国际卷（同卷别重复）
const drop = new Set(['al-9709-32-on24', 'al-9709-52-on24', 'ig-0625-31-on25', 'ig-0625-32-on24']);

const list = keep.filter((e) => !drop.has(e.id));

// 高考 2016–2020 + 2026（新课标 I 卷 语文）
for (const y of [2016, 2017, 2018, 2019, 2020, 2026]) {
  const id = `gk-${y}-xkb1-chinese`;
  if (byId.has(id)) continue;
  list.push({
    id,
    examSystem: 'gaokao',
    subject: '语文',
    year: y,
    paperName: '新课标 I 卷',
    sourceUrl: `https://gaokaohub.com/paper/${y}-xinkebiao-i-chinese.html`,
    sourceName: 'GaokaoHub',
    backupUrls: [],
    backupName: '',
  });
}

// 2017 语文页只公开 2 题（不足 3 题抽查）→ 用同年物理卷补 2017 的覆盖
list.push({
  id: 'gk-2017-xkb1-physics',
  examSystem: 'gaokao',
  subject: '物理',
  year: 2017,
  paperName: '新课标 I 卷',
  sourceUrl: 'https://gaokaohub.com/paper/2017-xinkebiao-i-physics.html',
  sourceName: 'GaokaoHub',
  backupUrls: [],
  backupName: '',
  note: '2017 语文页只公开 2 题（不足 3 题抽查），改用同年物理卷；该页 16 个题块完整',
});

// A-Level 9709 / IGCSE 0625 逐年（May/June 卷 32）
for (let y = 2016; y <= 2026; y++) {
  const yy = String(y).slice(2);
  list.push({
    id: `al-9709-${y}`,
    examSystem: 'alevel',
    subject: '数学 9709',
    year: y,
    paperName: '9709/32 Paper 3 Pure Mathematics 3',
    sourceUrl: `https://dynamicpapers.com/paper/2015/09/9709_s${yy}_qp_32`,
    sourceName: 'Dynamic Papers（dynamicpapers.com）',
    backupUrls: [],
    backupName: '',
  });
  list.push({
    id: `ig-0625-${y}`,
    examSystem: 'igcse',
    subject: '物理 0625',
    year: y,
    paperName: '0625/32 Paper 3 Theory (Core)',
    sourceUrl: `https://dynamicpapers.com/paper/2015/09/0625_s${yy}_qp_32`,
    sourceName: 'Dynamic Papers（dynamicpapers.com）',
    backupUrls: [],
    backupName: '',
  });
}

// A-Level 物理 9702（2024，补一个非数学科目）
list.push({
  id: 'al-9702-42-on24',
  examSystem: 'alevel',
  subject: '物理 9702',
  year: 2024,
  paperName: '9702/42 Paper 4 A Level Structured Questions',
  sourceUrl: 'https://dynamicpapers.com/paper/2015/09/9702_w24_qp_42',
  sourceName: 'Dynamic Papers（dynamicpapers.com）',
  backupUrls: [],
  backupName: '',
});

// 中考：本轮能核到题级的公开页（其余年份在 attempts.json 里记「未取得」）
const zhongkao = [
  ['zk-2019-changzhou', 2019, '江苏省常州市卷', 'https://jky.czedu.cn/html/article5615304.html', '常州市教育科学研究院'],
  ['zk-2020-shanghai', 2020, '上海市卷', 'https://www.ddwk123.cn/archives/198758', '花好月圆形考网'],
  ['zk-2021-guangdong', 2021, '广东省卷', 'https://zy.21cnjy.com/9514665', '二一教育（21cnjy）'],
  ['zk-2025-luzhou', 2025, '四川省泸州市卷', 'https://zy.21cnjy.com/23218332', '二一教育（21cnjy）'],
];
for (const [id, year, paperName, sourceUrl, sourceName] of zhongkao) {
  if (byId.has(id)) continue;
  list.push({ id, examSystem: 'zhongkao', subject: '语文', year, paperName, sourceUrl, sourceName, backupUrls: [], backupName: '' });
}

list.sort((a, b) => {
  const sys = { gaokao: 0, zhongkao: 1, igcse: 2, alevel: 3, ap: 4 };
  return sys[a.examSystem] - sys[b.examSystem] || a.year - b.year || a.id.localeCompare(b.id);
});

fs.writeFileSync(path.join(HERE, 'entries.json'), `${JSON.stringify(list, null, 2)}\n`, 'utf8');
console.log('entries', list.length, 'by system', list.reduce((a, e) => ((a[e.examSystem] = (a[e.examSystem] || 0) + 1), a), {}));
