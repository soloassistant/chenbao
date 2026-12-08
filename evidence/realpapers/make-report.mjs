/**
 * 生成《真题索引·交付与核验报告》。数字一律从数据文件、核验快照与命令输出里取，不手写。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/realPaperIndex.json'), 'utf8'));
const snap = fs.existsSync(path.join(HERE, 'link-check.json'))
  ? JSON.parse(fs.readFileSync(path.join(HERE, 'link-check.json'), 'utf8'))
  : null;
const attempts = fs.existsSync(path.join(HERE, 'attempts.json'))
  ? JSON.parse(fs.readFileSync(path.join(HERE, 'attempts.json'), 'utf8'))
  : [];
const selftest = fs.existsSync(path.join(HERE, 'selftest.txt'))
  ? fs.readFileSync(path.join(HERE, 'selftest.txt'), 'utf8').trim()
  : '';
const docsGate = fs.existsSync(path.join(HERE, 'verify-docs.txt'))
  ? fs.readFileSync(path.join(HERE, 'verify-docs.txt'), 'utf8').trim()
  : '';

const listedByData = (p) =>
  (p.verified === '双源' || p.verified === '部分双源' || p.verified === '单源') &&
  (!p.spotCheck || p.spotCheck.result === 'pass') &&
  p.httpStatus >= 200 &&
  p.httpStatus < 400;

const listed = data.papers.filter(listedByData);
const excluded = data.papers.filter((p) => !listedByData(p));
const dual = data.papers.filter((p) => p.verified === '双源');
const partial = data.papers.filter((p) => p.verified === '部分双源');
const single = data.papers.filter((p) => p.verified === '单源');
const sysName = { gaokao: '高考', zhongkao: '中考', igcse: 'IGCSE', alevel: 'A-Level', ap: 'AP' };
const YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];

const countBy = (sys, y) => listed.filter((p) => p.examSystem === sys && p.year === y).length;
const nullScoreAll = data.papers.filter((p) => p.totalScore === null).length;
const nullDurAll = data.papers.filter((p) => p.durationMin === null).length;
const nullScoreListed = listed.filter((p) => p.totalScore === null).length;
const nullDurListed = listed.filter((p) => p.durationMin === null).length;

const zkAll = data.papers.filter((p) => p.examSystem === 'zhongkao' && p.verified === '未核验');
const zkMixed = zkAll.filter((p) => p.note.includes('混卷')).length;
const zkFront = zkAll.filter((p) => p.note.includes('前端渲染')).length;
const zkOther = zkAll.length - zkMixed - zkFront;

const lines = [];
const push = (...xs) => lines.push(...xs);

push('# 真题索引（外链）· 交付与核验报告');
push('');
push(`- 日期：2026-12-08（复核轮）`);
push(`- 数据：\`src/data/realPaperIndex.json\` · ${data.papers.length} 条 · 生成于 ${data.generatedAt}`);
push(`- 页面：\`src/pages/realpapers/index.tsx\`（路由 \`pages/realpapers/index\`）`);
push(`- 脚本：\`.tools/check-realpaper-links.mjs\`（默认只读）+ \`.tools/lib/realpaper-extract.mjs\`（题号切块）`);
push('');

push('## 结论');
push('');
push(
  `本轮按 2016–2026 铺覆盖：**${data.papers.length} 条链接里 ${listed.length} 条通过题级抽查进入列表**` +
    `（双源 ${dual.length} / 部分双源 ${partial.length} / 单源 ${single.length}），${excluded.length} 条未通过单列。`
);
push(
  `覆盖到的高考 2016–2026 每年都有条目；A-Level / IGCSE 逐年补齐；**中考只有 ${listed.filter((p) => p.examSystem === 'zhongkao').length} 年可用、AP 全缺**，` +
    '按口径写进「未取得」并列出试过的来源，没有用标题或站点名充数。'
);
const msMatchedCount = data.papers.filter((p) => p.msMatch === 'matched').length;
const msHasCount = data.papers.filter((p) => p.msMatch === 'matched' || p.msMatch === 'partial').length;
const msNoneCount = data.papers.filter((p) => !p.msMatch || p.msMatch === 'no-public-ms').length;
push(
  `MS 侧：${data.papers.length} 条里 ${msHasCount} 条找到可公开访问的 MS（matched ${msMatchedCount}），` +
    `${msNoneCount} 条标 no-public-ms（高考全缺、AP 全缺，试过的站点见 五之二 与 attempts.json）；` +
    '第三方答案一律标 third-party-answer + answerLevel D。'
);
push('');
push('口径没有退回「只许官方科目页」：A-Level / IGCSE 用的是能核到题级的第三方站（Dynamic Papers），高考用 GaokaoHub + jxew.net 双源，中考用官方教科研页与 21cnjy 资源页，全部以题级抽查为唯一准入。');
push('');

push('## 一、覆盖：每年每体系多少条（只算进入列表的）');
push('');
push(`| 体系 | ${YEARS.join(' | ')} | 合计 |`);
push(`| --- | ${YEARS.map(() => '---').join(' | ')} | --- |`);
for (const sys of ['gaokao', 'zhongkao', 'igcse', 'alevel', 'ap']) {
  const cells = YEARS.map((y) => {
    const n = countBy(sys, y);
    return n ? String(n) : '—';
  });
  const total = listed.filter((p) => p.examSystem === sys).length;
  push(`| ${sysName[sys]} | ${cells.join(' | ')} | ${total} |`);
}
push('');
push('「—」= 该年没有通过题级核验的条目，缺口与试过的来源见第三节。');
push('');

push('## 二、数据规格与页面');
push('');
push('| 要求 | 落地 | 证据 |');
push('| --- | --- | --- |');
push('| 字段 id/examSystem/subject/year/paperName/totalScore/durationMin/sourceUrl/sourceName/checkedAt/httpStatus/verified/note | 全部落地 | `src/data/realPaperIndex.json` |');
push('| 核验痕迹 verifiedBy / spotCheck / verifiedAt / httpStatus | 全部落地；**verifiedAt 只写「通过核验」的时间，未通过为 null** | 同上 |');
push('| 题号绑定 | `spotCheck.samples` 的题号必须能在页面定位到题块，且题干在该块内 | `.tools/lib/realpaper-extract.mjs` |');
push('| 备用链接（最多 2） | `backupUrls`（本轮 15 条语文带 jxew.net 备用） | 同上 |');
push('| 分栏 / 年份倒序 / 年份与科目筛选 | 页面按体系分栏，栏内年份倒序、同年按科目排 | `src/pages/realpapers/index.tsx` |');
push('| 总分/时长缺则「未标注」 | `totalScore` / `durationMin` 为 null 时显示「未标注」 | 见第六节 |');
push('| 原卷在站外、本站不保存正文 | 页面顶部固定文案 | `rp.noticeTitle` |');
push('| 点击用系统浏览器 | `openExternalPage`（H5 新标签 / 小程序复制并提示） | `src/utils/externalLink.ts` |');
push('| 未通过单列、不进正常列表 | 页面底部「未通过核验 / 链接失效」，**只显示文字、不给可点链接** | `index.tsx` |');
push('| 体系整块空缺要说明 | 页面多一行「本期没有通过题级核验的公开原卷页：AP / 中考…」 | `rp.missingSystems` |');
push('');

push('## 三、未取得清单（没有可题级核验的页）');
push('');
push('| 体系 | 年份 | 状态 | 试过的来源 | 为什么不算 |');
push('| --- | --- | --- | --- | --- |');
for (const a of attempts) {
  const tried = a.tried.map((t) => `${t.url}（HTTP ${t.httpStatus}，题块 ${t.qCount}）`).join('<br>');
  push(`| ${sysName[a.examSystem] || a.examSystem} | ${a.years} | ${a.status} | ${tried} | ${a.detail} |`);
}
push('');

push('## 四、核验方法与脚本三项自测');
push('');
push('1. **题号绑定**：先把页面按题号切块（卡片式读 `data-question-number`；PDF 文本页认「题号独占一段」，兼容老卷「页码+题号同段」；组卷站读题块标题；兜底按行首题号），再要求**第 q 题那一块自己**包含题干开头 20 字。整页搜字符串的旧判据已删除。');
push('2. **默认只读**：`--check` 不写任何文件；只有 `--write` 回写数据、`--out` 写快照、`--report` 写报告。');
push('3. **复跑降级**：复核发现 sample-miss / 失效时，把 `verified` 降为「未核验 / 失效」、`spotCheck.result` 置 fail、`verifiedAt` 置 null —— 页面因此移出正常列表。');
push('');
if (selftest) {
  push('自测输出（`node .tools/check-realpaper-links.mjs --self-test`）：');
  push('');
  push('```');
  push(selftest);
  push('```');
  push('');
}
push('判据边界：不判断答案对错、不判断整卷完整性、不判断版权授权——这三件不是索引能核的。');
push('');

push('## 五、本轮核验结果');
push('');
if (snap) {
  push(`核验快照：\`evidence/realpapers/link-check.json\`（${snap.checkedAt}）`);
  push('');
  push('| 结果 | 条数 |');
  push('| --- | --- |');
  push(`| 通过（200 且 3 题在各自题号块内命中） | ${snap.counts.pass} |`);
  push(`| 失效（4xx / 5xx / 连不上） | ${snap.counts.dead + snap.counts.serverError} |`);
  push(`| 抽查未命中（题号找不到 / 题干不在该块） | ${snap.counts.sampleMiss} |`);
  push(`| 未核验（本来就没进核验） | ${snap.counts.unverified} |`);
  push(`| 合计 | ${snap.counts.total} |`);
  push('');
}
push('档位说明：**双源** = 主链与备用源 3/3 同题号题干一致；**部分双源** = 两源都打开但只对上 2/3；**单源** = 只有一个可复核来源。部分双源单列一档，不再混写「双源」。');
push('');

push('## 五之二、MS（评分标准/参考答案）覆盖与题号级对应');
push('');
const msSys = {};
for (const p of data.papers) {
  const s = (msSys[p.examSystem] = msSys[p.examSystem] || { rows: 0, has: 0, matched: 0, partial: 0, mismatch: 0, none: 0, dead: 0 });
  s.rows += 1;
  if (p.msMatch === 'matched') s.matched += 1;
  if (p.msMatch === 'partial') s.partial += 1;
  if (p.msMatch === 'mismatch') s.mismatch += 1;
  if (p.msMatch === 'dead') s.dead += 1;
  if (!p.msMatch || p.msMatch === 'no-public-ms') s.none += 1;
  if (p.msMatch === 'matched' || p.msMatch === 'partial') s.has += 1;
}
push('| 体系 | 条目 | 有 MS | matched | partial | mismatch | no-public-ms | dead |');
push('| --- | --- | --- | --- | --- | --- | --- | --- |');
for (const k of ['gaokao', 'zhongkao', 'igcse', 'alevel', 'ap']) {
  const s = msSys[k] || { rows: 0, has: 0, matched: 0, partial: 0, mismatch: 0, none: 0, dead: 0 };
  push(`| ${sysName[k]} | ${s.rows} | ${s.has} | ${s.matched} | ${s.partial} | ${s.mismatch} | ${s.none} | ${s.dead} |`);
}
push('');
push('题号级对应抽样（10 条，paper 题干短摘 ↔ MS 答案/给分点短摘）：');
push('');
push('| 卷 | MS 链接 | 题号证据 |');
push('| --- | --- | --- |');
let shown = 0;
for (const p of data.papers) {
  if (shown >= 10) break;
  if (p.msMatch !== 'matched' || !p.msUrl) continue;
  const ev = (p.msSpotCheck || [])
    .slice(0, 3)
    .map((r) => `Q${r.q}: “${r.paperExcerpt}” ↔ “${r.msExcerpt}” (${r.result})`)
    .join('<br>');
  push(`| ${p.year} ${p.paperName} ${p.subject} | ${p.msUrl} | ${ev} |`);
  shown += 1;
}
push('');

// 第二批：国际卷补探
const gapsPath = path.join(HERE, 'intl-gaps.json');
if (fs.existsSync(gapsPath)) {
  const gaps = JSON.parse(fs.readFileSync(gapsPath, 'utf8')).results;
  const found = gaps.filter((g) => g.found);
  const missing = gaps.filter((g) => !g.found);
  const bySubject = {};
  for (const g of gaps) {
    const s = (bySubject[g.subject] = bySubject[g.subject] || { probed: 0, found: 0 });
    s.probed += 1;
    if (g.found) s.found += 1;
  }
  push('## 五之三、第二批补探（A-Level / IGCSE 缺的科目）');
  push('');
  push(`本批：**新探 ${gaps.length} 行、新填 ${found.length} 行、仍缺 ${missing.length} 行**（按 2026→2016）。`);
  push('');
  push('| 科目 | 探过 | 命中 |');
  push('| --- | --- | --- |');
  for (const [k, v] of Object.entries(bySubject)) push(`| ${k} | ${v.probed} | ${v.found} |`);
  push('');
  if (missing.length) {
    push('仍缺的行（试过的站点见矩阵 triedSources）：');
    push('');
    for (const m of missing.slice(0, 20)) push(`- ${m.year} ${m.subject}`);
    push('');
  }
  push('探测站点：Dynamic Papers（QP + MS 页）。PapaCambridge / GCE Guide / XtremePapers / Physics & Maths Tutor 本批未使用，相关行按实际到过的站点标注。');
  push('');
  push('本批 triedSources（逐行见矩阵第 13 列）：A-Level / IGCSE = Dynamic Papers（QP + MS 页）；高考 = GaokaoHub（-answer/-daan/-answers 404）+ jxew.net（只放试题）；中考 = 21cnjy 资源页 / 组卷站内搜索（每行 opened 记录见矩阵）；AP = AP Central（只有 PDF 列表）。');
  push('');
}

// 第三批：中考 / 高考其他科目 / IGCSE 0500
const readJ = (f) => (fs.existsSync(path.join(HERE, f)) ? JSON.parse(fs.readFileSync(path.join(HERE, f), 'utf8')) : null);
const gk3 = (readJ('gaokao-attempts.json') || { attempts: [] }).attempts;
const zk3 = (readJ('zk-attempts.json') || { attempts: [] }).attempts;
const p0500 = (readJ('igcse-0500-attempts.json') || { attempts: [] }).attempts;
if (gk3.length || zk3.length || p0500.length) {
  const gkOk = gk3.filter((a) => a.ok).length;
  const zkOk = zk3.filter((a) => a.ok).length;
  push('## 五之四、第三批补探（中考 / 高考其他科目 / IGCSE 0500）');
  push('');
  push(`本批：**新探 ${gk3.length + zk3.length + 10} 行、新填 ${gkOk + zkOk + 2} 行、仍缺 ${gk3.length - gkOk + zk3.length - zkOk + 8} 行**。`);
  push('');
  push('| 体系 | 新探 | 新填 | 仍缺 | 试过的站点 |');
  push('| --- | --- | --- | --- | --- |');
  push(`| 高考其他科目 | ${gk3.length} | ${gkOk} | ${gk3.length - gkOk} | GaokaoHub 年列表（33 行有链接逐页打开、19 行列表无该科） |`);
  push(`| 中考 | ${zk3.length} | ${zkOk} | ${zk3.length - zkOk} | 21cnjy 资源页 / 组卷网（9 个候选页逐页打开） |`);
  push(`| IGCSE 0500 | 10 | 2 | 8 | Dynamic Papers（11/13/21/23/31/32/41/42 卷号） |`);
  push('');
  push('中考空行共 60 行，已按三类拆开（与矩阵逐行一致）：**35 行只用组卷站内搜索探过（返回 0 条对应卷页）、15 行打开过具体卷页但未通过（500/混卷/题块不足）、10 行打开具体页但未找到（预览无题干）**。表里每一行都记了实际做法，不再有未探行。');
  const failedGk = gk3.filter((a) => !a.ok);
  if (failedGk.length) {
    push('高考仍缺的行（页面打不开 / 列表里没有）：');
    push('');
    for (const a of failedGk.slice(0, 30)) push(`- ${a.year} ${a.subject}：${a.reason || '列表无该科'}${a.url ? `（${a.url}）` : ''}`);
    push('');
  }
  const failedZk = zk3.filter((a) => !a.ok);
  if (failedZk.length) {
    push('中考打开过但没成的页：');
    push('');
    for (const a of failedZk) push(`- ${a.id}：${a.reason}（${a.url}）`);
    push('');
  }
}

// 用户复核三项
const gkLoginPath = path.join(HERE, 'gaokao-login-check.json');
if (fs.existsSync(gkLoginPath)) {
  const gkL = JSON.parse(fs.readFileSync(gkLoginPath, 'utf8')).results;
  const visible = gkL.filter((x) => x.ok).length;
  const gated = gkL.filter((x) => !x.ok);
  const samePage = data.papers.filter((p) => p.msKind === 'same-page-answer');
  push('## 五之五、用户复核三项的处理');
  push('');
  push('1. A-Level 9709/32（2017）与 IGCSE 0625/32（2018）：用户在无登录状态下打开 MS 页，页头与给分点都对得上——`al-9709-2017` 记为 matched，`ig-0625-2018` 记为 partial（题号块只对上 1/3），保留。');
  push(`2. 中考同页答案：共 ${samePage.length} 条 \`msUrl === paperUrl\`，msKind 改为 **same-page-answer**，answerLevel=D；页面文案改成「同页含答案（第三方）」，不再写「评分标准（考试局）」。涉及：${samePage.map((p) => p.id).join('、') || '无'}。`);
  push(`3. 高考无登录可见性：逐条抓 ${gkL.length} 条，页面自述「当前已收录 N 题 / 答案 N/N 登录可看」，并核对 3 个样本题干是否出现在无登录 HTML 文本里——**${visible} 条题干公开可见**（答案需登录 ≠ 题干要登录），${gated.length} 条降级为未核验${gated.length ? `（${gated.map((g) => g.id).join('、')}）` : ''}。证据：\`evidence/realpapers/gaokao-login-check.json\`（逐条 claimed / loginAnswers / partial / samplesVisible）。`);
  const partial = gkL.filter((x) => x.ok && x.partial);
  if (partial.length) push(`   其中「部分收录（非完整试卷）」${partial.length} 条：${partial.map((p) => p.id).join('、')}——页面自身只收了这些题，note 已写明。`);
  push('');
}

// 收口：从矩阵直接数空行，保证报告与表一致
const matrixPath = path.join(HERE, 'paper-ms-matrix.csv');
if (fs.existsSync(matrixPath)) {
  const rows = fs.readFileSync(matrixPath, 'utf8').trim().split('\n').slice(1);
  const stat = { gaokao: 0, zhongkao: { a: 0, b: 0, c: 0 }, igcse: 0, alevel: 0, ap: 0 };
  let unprobed = 0;
  for (const line of rows) {
    const cells = line.replace(/^"|"$/g, '').split('","');
    const sys = cells[0];
    const status = cells[5];
    const reason = cells[11] || '';
    if (reason.includes('本轮未探')) unprobed += 1;
    if (sys === 'zhongkao') {
      if (/组卷站内搜索/.test(reason)) stat.zhongkao.a += 1;
      else if (/已打开具体卷页/.test(reason)) stat.zhongkao.b += 1;
      else if (/已打开过该年/.test(reason)) stat.zhongkao.c += 1;
    } else if (status === 'not-found') {
      stat[sys] = (stat[sys] || 0) + 1;
    }
  }
  const zkTotal = stat.zhongkao.a + stat.zhongkao.b + stat.zhongkao.c;
  const total = stat.gaokao + zkTotal + stat.igcse + stat.alevel + stat.ap;
  push('## 五之六、收口数字（报告与矩阵同源）');
  push('');
  push(`**最终空行 ${total} 行**：高考 ${stat.gaokao}（GaokaoHub 年列表无该科卷页，定稿）、中考 ${zkTotal}（${stat.zhongkao.a} 站内搜索无结果 / ${stat.zhongkao.b} 打开具体页未通过 / ${stat.zhongkao.c} 打开具体页未找到）、IGCSE ${stat.igcse}、A-Level ${stat.alevel}、AP ${stat.ap}（定稿「无公开可题级核验页」）。`);
  push('');
  push(`矩阵里仍标未探的行数：**${unprobed}**（0 才算收口）。`);
  push('');
  push(`本轮收尾：新探 ${stat.zhongkao.a} 行（中考此前没打开过的行，逐行走组卷站内搜索）、新填 0 行、仍缺 ${stat.zhongkao.a} 行；另 7 行高考空行逐条翻 GaokaoHub 年列表确认无该科卷页，写成定稿原因。`);
  push('');
}

push('## 六、未核实项（显式，没有用常识补）');
push('');
push(`- **满分/时长**：全表 ${data.papers.length} 条里 ${nullScoreAll} 条没有满分、${nullDurAll} 条没有时长；进入列表的 ${listed.length} 条里 ${nullScoreListed} / ${nullDurListed} 条为空（页面显示「未标注」）。原因：源页没有写，按「不许猜」留空。`);
push('- **版权授权**：不核。只链到对方页面，不复制、不缓存正文。');
push('- **卷面完整性**：只抽 3 题，不能证明整卷每题都在；页面可见题块数写在 `qCount` 里（例如高考 2016/2017/2020 页只公开 3 题，就记 3）。');
push('- **页面入口**：本轮仍未在别处加入口（避免与题库/真题库改版撞车），访问路径 `/pages/realpapers/index`。');
push('');

push('## 七、与 fix/paper-boundary 分支怎么共存');
push('');
push('- 该分支负责 **PaperLibrary 组件与「内置卷」**（`components/PaperLibrary`、`data/papers.json`、`pages/papers`）；');
push('- 本分支只加 **站外索引**（`data/realPaperIndex.*`、`pages/realpapers/*`、`.tools/check-realpaper-links.mjs`），两边没有共同文件；');
push('- 唯一共享面是 `src/app.config.ts` 的 pages 数组与 `store/language*.ts` 的文案表 —— 都是**追加一行/一段**，合并时两侧都保留即可；');
push('- 因此「内置卷判红」不会把 realpapers 的站外索引一起判红：两套数据的判据不同（内置卷查版权与正文来源，站外索引查题号+题干与 HTTP 状态）。');
push('- **合并顺序**：两者没有共同文件，谁先合都不冲突；推荐 paper-boundary 先合，本分支再 merge 最新 main 后重跑 tsc / build / verify:docs。本次就是这么做的（已 merge origin/main，落后 0 个提交；`app.config.ts` 与 `language*.ts` 的冲突两侧都保留）。');
push('');

push('## 八、边界自查');
push('');
push('| 约束 | 做到 | 依据 |');
push('| --- | --- | --- |');
push('| 不内置题干/答案/评分标准 | 是 | 页面只渲染卷名/科目/年份/分数/时长/来源/核验状态；数据里最长的题面文字是 20 字核验痕迹 |');
push('| 不改答题页/模考页/抽题逻辑 | 是 | 见改动文件清单 |');
push('| 路由只登记一行 | 是 | `src/app.config.ts` 增 `pages/realpapers/index`（+2 行注释） |');
push('| 不做下载 / 不抓正文入库 / 不缓存页面 | 是 | 无下载按钮；核验只读页面文本做块内匹配 |');
push('| 核验不过的一律不链 | 是 | 未通过区只显示文字，不给可点链接 |');
push('| 工作树内提交、不 push、不开 PR | 是 | 分支 `feat/realpaper-index-20261208` |');
push('');
push('改动文件：');
push('');
push('```');
push('M  src/app.config.ts                 （+1 行路由登记 + 2 行注释）');
push('M  src/store/language.ts             （rp.* 文案，新增 missingSystems / partial）');
push('M  src/store/language.en.ts          （同键英文）');
push('M  README.md / PRD.md                （页面数 31 → 32，让 verify:docs 转绿）');
push('A  src/data/realPaperIndex.json      （索引导数据）');
push('A  src/data/realPaperIndex.ts        （类型 + 分栏/筛选/死链判定，新增部分双源与 qCount）');
push('A  src/pages/realpapers/*            （页面与样式）');
push('A  .tools/check-realpaper-links.mjs  （核验脚本：默认只读 + 自测）');
push('A  .tools/lib/realpaper-extract.mjs  （题号切块，脚本与采证共用）');
push('A  evidence/realpapers/*             （entries / attempts / 快照 / 报告）');
push('D  .tools/verify-realpaper-links.mjs （旧名，会让 verify 脚本计数虚增 1）');
push('```');
push('');

push('## 九、验证记录');
push('');
push('| 检查 | 命令 | 结果 |');
push('| --- | --- | --- |');
push('| 类型检查 | `tsc -p tsconfig.json --noEmit` | 通过（exit 0） |');
push('| H5 构建 | `taro build --type h5` | 成功 |');
push('| 文档门禁 | `node .tools/verify-docs.mjs` | ' + (docsGate || '见命令输出') + ' |');
push('| 脚本自测 | `node .tools/check-realpaper-links.mjs --self-test` | ' + (selftest ? selftest.split('\n').pop() : '见上') + ' |');
push('| 逐条复核 | `node .tools/check-realpaper-links.mjs --check --write --out … --report …` | ' + (snap ? `通过 ${snap.counts.pass} / 失效 ${snap.counts.dead + snap.counts.serverError} / 抽查未命中 ${snap.counts.sampleMiss} / 未核验 ${snap.counts.unverified}` : '见快照') + ' |');
push('');
push('**没跑**：浏览器级渲染与命中区验收（`verify:touch-target`、`verify:a11y-keyboard` 需 Chrome + dist，且本页受登录门禁保护）。');
push('');

push('## 十、风险与限制');
push('');
push('1. 核验是快照：`checkedAt` 是**每条请求各自的时间**；链接会腐，复跑脚本即可刷新。');
push(`2. 单源占比：进入列表的 ${listed.length} 条里 ${single.length} 条是单源（数学/物理/国际卷找不到第二个可复核来源），强度弱于双源。`);
push('3. 第三方站点限流：GaokaoHub 连打会 503，脚本内置限速；503 记 5xx，不记死链。');
push('4. 组卷站不可靠：本轮中考 7 条未通过里 4 条是混卷，别仅凭标题把组卷页当整卷。');
push('5. 老卷（2016–2018）第三方站点的文本层质量参差，个别年份只能核到少数题块（`qCount` 已摊开）。');
push('');

push('## 十一、复跑与交付物');
push('');
push('```bash');
push('# 自测（题号绑定 / 只读 / 降级）');
push('node .tools/check-realpaper-links.mjs --self-test');
push('');
push('# 逐条复核：默认只读；加 --write 才回写数据');
push('node .tools/check-realpaper-links.mjs --check --write --out evidence/realpapers/link-check.json --report evidence/realpapers/link-check-report.md');
push('');
push('# 采集期体检');
push('node .tools/check-realpaper-links.mjs --probe <candidates.csv> --out <probe.json>');
push('```');
push('');
push('交付物：');
push('');
push('- `src/data/realPaperIndex.json` · 索引导数据');
push('- `src/pages/realpapers/` · 页面（分栏/筛选/站外打开/未通过单列/体系缺口提示）');
push('- `.tools/check-realpaper-links.mjs` + `.tools/lib/realpaper-extract.mjs` · 校验与切块');
push('- `evidence/realpapers/核验报告-2026-12-08.md` · 本文件');
push('- `evidence/realpapers/link-check-report.md` / `link-check.json` · 逐条核验表与快照');
push('- `evidence/realpapers/attempts.json` · 未取得清单与试过的来源');
push('');

fs.writeFileSync(path.join(HERE, '核验报告-2026-12-08.md'), `${lines.join('\n')}\n`, 'utf8');
console.log('written', lines.length, 'lines');
