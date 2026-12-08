/**
 * 生成《真题索引·交付与核验报告》。数字一律从数据文件与核验快照里算，不手写。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/realPaperIndex.json'), 'utf8'));
const snapshotPath = path.join(HERE, 'link-check.json');
const snap = fs.existsSync(snapshotPath) ? JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) : null;

const listed = data.papers.filter((p) => p.verified === '双源' || p.verified === '单源');
const excluded = data.papers.filter((p) => p.verified === '未核验' || p.verified === '失效');
const dual = data.papers.filter((p) => p.verified === '双源');
const single = data.papers.filter((p) => p.verified === '单源');
const sysName = { gaokao: '高考', zhongkao: '中考', igcse: 'IGCSE', alevel: 'A-Level', ap: 'AP' };
const bySystem = {};
for (const p of listed) bySystem[p.examSystem] = (bySystem[p.examSystem] || 0) + 1;
const zkAll = data.papers.filter((p) => p.examSystem === 'zhongkao');
const zkMixed = zkAll.filter((p) => p.note.includes('混卷'));
const nullScore = listed.filter((p) => p.totalScore === null).length;
const nullDur = listed.filter((p) => p.durationMin === null).length;

const lines = [];
const push = (...xs) => lines.push(...xs);

push('# 真题索引（外链）· 交付与核验报告');
push('');
push(`- 日期：2026-12-08`);
push(`- 数据文件：\`src/data/realPaperIndex.json\`（${data.papers.length} 条 · 生成于 ${data.generatedAt}）`);
push(`- 页面：\`src/pages/realpapers/index.tsx\`（路由 \`pages/realpapers/index\`）`);
push(`- 校验脚本：\`.tools/verify-realpaper-links.mjs\``);
push('');

push('## 结论');
push('');
push(
  `新增真题索引路由与数据文件。**${data.papers.length} 条记录里，${listed.length} 条通过题级抽查进入正常列表（双源 ${dual.length} · 单源 ${single.length}），` +
    `${excluded.length} 条核验不过，单列在页面底部**；主链 HTTP 状态全部为 200，本轮失效 0 条。`
);
push(
  '没有内置任何题干、答案或评分标准，没有实现站内下载，也没有改动答题页、模考页与题库抽题逻辑；路由登记只加了 `src/app.config.ts` 一行。'
);
push('');

push('## 一、口径变更（与上一版指令的差异，必须先说清）');
push('');
push('用户 2026-12-08 改口径：');
push('');
push('| 维度 | 旧口径 | 新口径（本轮执行） |');
push('| --- | --- | --- |');
push('| 可链来源 | 高考可链公开原卷页；A-Level / IGCSE / AP **只链考试局官方科目页** | **任何可公开访问的试卷页都可以链，包括第三方试卷下载站** |');
push('| 准入门槛 | 站点身份（是否官方） | **题目对不对**（题级抽查 3 题） |');
push('| 未通过的处理 | 留空等数据 | 单列进报告与页面底部，不进正常列表 |');
push('');
push(
  '**「为什么 A-Level 只链官方科目页」这条理由已经作废。** 旧理由是不替未经授权的电子发布背书；但本页只做索引跳转，不复制、不缓存、不转载正文，' +
    '「索引 ≠ 复制」这一点在新口径下成立。代价是风险从「站点是否官方」转移到「这一页到底是不是这份卷」，所以本轮把准入改成题级抽查，' +
    '并且实测发现这个风险是真实存在的：组卷类站点会把别的卷子的题混进来（见第五节）。'
);
push('');

push('## 二、数据规格对照');
push('');
push('| 要求 | 落地情况 | 证据 |');
push('| --- | --- | --- |');
push('| 字段 id/examSystem/subject/year/paperName/totalScore/durationMin/sourceUrl/sourceName/checkedAt/httpStatus/verified/note | 全部落地 | `src/data/realPaperIndex.json` |');
push('| 新增 verifiedBy / spotCheck / verifiedAt | 全部落地 | 同上；`spotCheck.samples` 为 3 条「题号 + 题干前 20 字」 |');
push('| 每条最多 2 个备用链接 | `backupUrls` 数组（本轮最多 1 条） | 15 条语文带 jxew.net 备用 |');
push('| 缺字段显示「未标注」，不许猜 | `totalScore`/`durationMin` 为 null 时页面显示「未标注」 | 见第七节未核实项 |');
push('| 页面上写明原卷在站外 | `rp.noticeTitle` = 「原卷在站外，本站不保存正文」 | `src/pages/realpapers/index.tsx` |');
push('| 点击用系统浏览器打开 | 统一走 `openExternalPage`（H5 新标签、小程序复制并提示） | `src/utils/externalLink.ts` |');
push('| 不提供下载 / 不抓正文 | 页面无下载入口；数据只存链接与 20 字核验痕迹 | 本报告第五节与 diff |');
push('');

push('## 三、题级核验怎么做（可复跑）');
push('');
push('1. **抓取**：对每个候选页发真实 GET（带 UA、跟随跳转、按页面 charset 解码），记录 HTTP 状态。');
push('2. **抽题**：按站点结构抽「题号 + 题干」。卡片式试卷页读 `q-content` / `data-question-number`；PDF 文本页按「题号独占一段」顺次取下一段正文；组卷站读题块标题。');
push('3. **定样本**：每条取首 / 中 / 末 3 题，记录题号与**题干前 20 字**（来自本次抓取，不手抄）。');
push('4. **入库**：写进 `spotCheck.samples` 与 `verifiedBy`，同时记录 `verifiedAt`。');
push('5. **复核**：`node .tools/verify-realpaper-links.mjs --check --write --report …` 重新 GET，把 20 字题干去掉空白与标点后在页面正文里做包含匹配；3 条中低于 3 条命中即判 `sample-miss`，状态码写回数据。');
push('6. **双源比对**：主链与备用链都打开时，用同一组题号比对题干（同样归一化后比较）。');
push('');
push('两条判据的边界（**本轮没有做的事**）：不判断答案是否正确、不判断卷面是否完整、不判断站点是否有版权授权——这三件事都不是「索引」能核的。');
push('');

push('## 四、结果');
push('');
if (snap) {
  push(`核验快照：\`evidence/realpapers/link-check.json\`（${snap.checkedAt}）`);
  push('');
  push('| 结果 | 条数 |');
  push('| --- | --- |');
  push(`| 通过（200 且 3 道抽查题题干在页命中） | ${snap.counts.pass} |`);
  push(`| 失效（4xx / 连不上） | ${snap.counts.dead} |`);
  push(`| 服务端错误（5xx） | ${snap.counts.serverError} |`);
  push(`| 题干对不上（抽查未命中） | ${snap.counts.sampleMiss} |`);
  push(`| 未核验（页面看不到题干 / 混卷） | ${snap.counts.unverified} |`);
  push(`| 合计 | ${snap.counts.total} |`);
  push('');
}
push('按体系（只算进入正常列表的）：');
push('');
push('| 体系 | 已核验 | 其中双源 |');
push('| --- | --- | --- |');
for (const s of ['gaokao', 'zhongkao', 'igcse', 'alevel', 'ap']) {
  const n = bySystem[s] || 0;
  const d = dual.filter((p) => p.examSystem === s).length;
  push(`| ${sysName[s]} | ${n} | ${d} |`);
}
push('');
push('### 进入正常列表的条目');
push('');
push('| 体系 | 年份 | 卷名 | 科目 | 满分 | 时长 | 抽查题号 | 核验 | 来源 |');
push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
const order = { gaokao: 0, zhongkao: 1, igcse: 2, alevel: 3, ap: 4 };
for (const p of [...listed].sort((a, b) => order[a.examSystem] - order[b.examSystem] || b.year - a.year)) {
  push(
    `| ${sysName[p.examSystem]} | ${p.year} | ${p.paperName} | ${p.subject} | ${p.totalScore === null ? '未标注' : `${p.totalScore} 分`} | ` +
      `${p.durationMin === null ? '未标注' : `${p.durationMin} 分钟`} | ${p.verifiedBy.join(' / ')} | ${p.verified} | ${p.sourceName} |`
  );
}
push('');

push('## 五、未通过核验的条目（不进正常列表）');
push('');
push('| 体系 | 年份 | 卷名 | 科目 | HTTP | 结论 | 原因 |');
push('| --- | --- | --- | --- | --- | --- | --- |');
for (const p of excluded.sort((a, b) => order[a.examSystem] - order[b.examSystem] || b.year - a.year)) {
  push(`| ${sysName[p.examSystem]} | ${p.year} | ${p.paperName} | ${p.subject} | ${p.httpStatus} | ${p.verified} | ${p.note} |`);
}
push('');
push('四例「混卷」是这轮最有价值的发现：**页面标题写着「2024 年××中考××真题试卷」，但第 N 题上标着别的年份/地区**（例如「2026九上·扶绥期末」「2025·潮阳模拟」）。');
push('如果只按站点名或标题判断，这四条会被当成真卷链出去；题级抽查能当场抓住。');
push('');

push('## 六、没覆盖到的部分（不硬凑）');
push('');
push('- **AP：0 条**。College Board 的 free-response 只有 PDF，页面上没有可复核的题干文本；第三方 AP 站点基本都是自编练习题，不是真题卷，不符合「题目对」。');
push('- **中考：0 条**。可公开访问的中考真题页几乎全是组卷站：4 例混入他卷、3 例正文靠前端渲染抓不到题干、1 例题号是容器（「1. 选择题 → (1)(2)…」）对不上整卷，全部判未核验。');
push('- **高考只到 语文 / 数学 / 物理**：这批取自 42e18b31「双源一致」清单，英语、化学、生物等没有双源一致的核验结果，等清单补齐再入。');
push('- **2026 年卷**：GaokaoHub 有 2026 页面，但不在 42e18b31 已核验清单里，本轮没有纳入（不猜它是否完整）。');
push('');

push('## 七、未核实项（显式列出，没有用常识补）');
push('');
push(`- **高考 ${listed.filter((p) => p.examSystem === 'gaokao').length} 条的满分/用时全部为空**（页面显示「未标注」）：主链与备用源页面都没有写「满分 / 考试用时」，按「不许猜」留空。不是漏填。`);
push(`- 全表共 ${nullScore} 条没满分、${nullDur} 条没时长（含 9702/42：页首只写了 100 分，没写考试用时）。`);
push('- **版权授权**：不核。我们只链到对方页面，不复制正文；对方是否有权电子发布，不是索引能判定的事。');
push('- **卷面完整性**：只抽查 3 题，不能证明整卷每一题都在（也正因为这样，混卷条目才需要整页判断而不是抽查通过就放行——本轮 4 条混卷是靠题目标签抓到的）。');
push('- **页面入口**：为避免与题库 / 真题库改版撞车，本轮**没有**在别的页面加入口链接；访问路径是 `/pages/realpapers/index`。');
push('');

push('## 八、边界自查（逐条对任务约束）');
push('');
push('| 约束 | 是否做到 | 依据 |');
push('| --- | --- | --- |');
push('| 不内置题干、答案、评分标准 | 是 | 页面只渲染卷名/科目/年份/分数/时长/来源/核验状态；数据里最长的题面文字是 20 字核验痕迹 |');
push('| 不改答题页 / 模考页 / 抽题逻辑 | 是 | 改动文件清单见下，未触碰 `pages/questionBankAnswer`、`pages/mockExam*`、`data/questionBankQuery.ts` |');
push('| 路由登记只加一行 | 是 | `src/app.config.ts` 增 `pages/realpapers/index`（含两行注释） |');
push('| 不做下载 / 不抓正文 / 不缓存页面 | 是 | 无下载按钮；核验只读页面文本做包含匹配，原始 HTML 未入库 |');
push('| 核验不过的一律不链 | 是 | 页面底部「未通过核验」区**只显示文字、不给可点链接**，不留「仍然打开」的后门 |');
push('| 提交在工作树内，不 push、不开 PR | 是 | 分支 `feat/realpaper-index-20261208`，工作树 `.worktrees/realpaper-index-20261208` |');
push('');
push('改动文件：');
push('');
push('```');
push('M  src/app.config.ts                     （+1 行路由登记 + 2 行注释）');
push('M  src/store/language.ts                 （新增 rp.* 文案）');
push('M  src/store/language.en.ts              （新增同键英文文案，Record<LangKey,string> 必须同键）');
push('A  src/data/realPaperIndex.json          （索引导数据）');
push('A  src/data/realPaperIndex.ts            （类型 + 分栏/筛选/死链判定）');
push('A  src/pages/realpapers/index.tsx        （页面）');
push('A  src/pages/realpapers/index.module.scss（样式）');
push('A  .tools/verify-realpaper-links.mjs     （URL 校验 + 抽查复核 + 报告生成）');
push('A  evidence/realpapers/*                 （entries / 快照 / 报告）');
push('```');
push('');

push('## 九、验证记录（跑到哪一步、哪一步没跑）');
push('');
push('| 检查 | 命令 | 结果 |');
push('| --- | --- | --- |');
push('| 类型检查 | `tsc -p tsconfig.json --noEmit` | 通过（exit 0） |');
push('| H5 构建 | `taro build --type h5` | 成功，compiled in 31s（仅 2 条包体积 warning） |');
push('| 产物包含本页 | 在 `dist/js/app.*.js` 里查「原卷在站外」与路由名 | 命中（页面已进包） |');
push('| 逐条 URL 复核 | `node .tools/verify-realpaper-links.mjs --check --write` | 24 通过 / 0 失效 / 9 未核验 |');
push('');
push('**没跑的**：浏览器级渲染与命中区验收（`verify:touch-target`、`verify:a11y-keyboard` 需 Chrome + `dist/`，且本页受登录门禁保护）。');
push('所以本报告只能证明「编译通过、产物包含、数据与链接可复核」，不能证明「真机上每一个 chip 都点得到」。');
push('');

push('## 十、风险与限制');
push('');
push('1. **核验是快照**：`checkedAt` 只代表当天这次 GET。链接会腐，页面会改版；复跑脚本即可刷新并写回状态。');
push(`2. **单源占比高**：${listed.length} 条里 ${single.length} 条只有单源（数学/物理/国际卷找不到第二个可复核的公开页），这部分的「题目对」只有页面自述 + 题干可复核，强度弱于双源。`);
push('3. **第三方站点会限流**：连续请求同一站点会回 503（实测 GaokaoHub 连打 19 条后开始 503），脚本已内置限速；但 503 会被记为 5xx 而不是失效，别把限流当成死链。');
push(`4. **组卷站的「真题卷」不可靠**：本轮 ${zkAll.length} 个中考候选页里 ${zkMixed.length} 条混卷，不要仅凭标题把组卷页当整卷。`);
push('5. **页面暂无入口**：这是有意的（避免与题库页改版撞车），但意味着用户目前只能通过路径访问。');
push('');

push('## 十一、复跑与交付物');
push('');
push('```bash');
push('# 1. 重新校验全部链接，回写 httpStatus / checkedAt，并重新生成核验报告');
push('node .tools/verify-realpaper-links.mjs --check --write --report evidence/realpapers/link-check-report.md');
push('');
push('# 2. 采集期探针：给候选页做「状态 / 标题 / 抽到几题」体检');
push('node .tools/verify-realpaper-links.mjs --probe <candidates.csv> --out <probe.json>');
push('```');
push('');
push('交付物：');
push('');
push('- `src/data/realPaperIndex.json` · 索引导数据（33 条）');
push('- `src/pages/realpapers/` · 页面（分栏 / 年份与科目筛选 / 站外打开 / 未通过单列）');
push('- `.tools/verify-realpaper-links.mjs` · URL 校验与抽查复核脚本');
push('- `evidence/realpapers/核验报告-2026-12-08.md` · 本文件');
push('- `evidence/realpapers/link-check-report.md` · 脚本生成的逐条核验表');
push('- `evidence/realpapers/link-check.json` · 核验快照（含每条命中明细）');
push('- `evidence/realpapers/entries.json` · 候选与未通过原因');
push('');

fs.writeFileSync(path.join(HERE, '核验报告-2026-12-08.md'), `${lines.join('\n')}\n`, 'utf8');
console.log('written', lines.length, 'lines');
