#!/usr/bin/env node
/**
 * verify-paper-source-pairs.mjs —— 双源来源配对登记的形状门禁。
 *
 * ## 它守什么
 *
 * `src/data/paperSourcePairs.json` 是「哪道题的真题能从哪两个独立站点取到」的登记。
 * 这份登记一旦写坏，症状很安静：入库流水线会去下载一个 403 的链接、或把
 * **同一份文件的两个镜像**当成双源（那不叫核验，叫左手打右手）。
 *
 * 所以这条门禁守四件事：
 *   A. 每条配对必须有**两个 host 不同**的来源；
 *   B. 每个来源的实测记录完整（status / contentType / bytes / sha256）；
 *   C. 独立性口径必须自洽：`independent-republish` ⇒ 两边 sha256 **必须不同**；
 *      `publisher-mirror` ⇒ 两边 sha256 **必须相同**（发布方 + 镜像，如实标注）；
 *   D. **镜像谱系**（同一 sha256 出现在多个 host）里的 host 不能被登记成彼此的双源。
 *
 * ## 为什么只守形状不守题面
 *
 * 题面比对要下载 PDF 并抽文本层，那是 `fetch-paper-sources.mjs` + 抽取流水线的活，
 * **需要外网** ⇒ 不能进 CI。CI 只能守「这份登记本身没有自相矛盾」。
 * 外网那部分由 `.tools/fetch-paper-sources.mjs` 跑，输出落盘可核对。
 *
 * 末行打印 `PASS n / FAIL m`。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  if (cond === true) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; failures.push(`${name}${detail ? ` —— ${detail}` : ''}`); console.log(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`); }
}
function section(t) { console.log(`\n── ${t} ──`); }

const file = path.join(ROOT, 'src/data/paperSourcePairs.json');
if (!fs.existsSync(file)) {
  console.log('  ✗ src/data/paperSourcePairs.json 不存在');
  console.log('\nPASS 0 / FAIL 1');
  process.exit(1);
}
const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

section('A. 登记本身');
ok('A1 version 存在且 ≥1', Number.isInteger(data.version) && data.version >= 1, `version=${data.version}`);
ok('A2 pairs 是数组且非空', Array.isArray(data.pairs) && data.pairs.length > 0, `pairs=${Array.isArray(data.pairs) ? data.pairs.length : '无'}`);
ok('A3 mirrorGroups 是数组', Array.isArray(data.mirrorGroups));

section('B. 每条配对的形状');
const HEX64 = /^[0-9a-f]{64}$/;
const badHost = [], badEvidence = [], badIndep = [], sameHost = [];
for (const p of data.pairs || []) {
  if (!p.key || !p.component || !p.session || !p.paper || !p.role) badHost.push(`${p.key}: 缺字段`);
  if (!Array.isArray(p.sources) || p.sources.length !== 2) { badEvidence.push(`${p.key}: 来源数 ≠ 2`); continue; }
  const [a, b] = p.sources;
  if (!a.host || !b.host || a.host === b.host) sameHost.push(`${p.key}: ${a.host} vs ${b.host}`);
  for (const s of p.sources) {
    const okStatus = s.status === 200 || s.status === 206;
    const okType = String(s.contentType || '').includes('application/pdf');
    const okBytes = Number.isFinite(s.bytes) && s.bytes > 0;
    const okSha = HEX64.test(String(s.sha256 || ''));
    if (!okStatus || !okType || !okBytes || !okSha) {
      badEvidence.push(`${p.key}/${s.host}: status=${s.status} type=${s.contentType} bytes=${s.bytes} sha=${String(s.sha256).slice(0, 12)}`);
    }
    if (!/^https:\/\//.test(String(s.url || ''))) badEvidence.push(`${p.key}/${s.host}: URL 不是 https`);
  }
  const sameSha = a.sha256 === b.sha256;
  if (p.independence !== 'independent-republish') badIndep.push(`${p.key}: independence 必须是 independent-republish，实际 ${p.independence}`);
  if (p.independence === 'independent-republish' && sameSha) badIndep.push(`${p.key}: 标成独立再发布但 sha256 相同`);
}
ok('B1 每条配对都有两个**不同 host** 的来源', sameHost.length === 0, sameHost.slice(0, 3).join(' | '));
ok('B2 每个来源的实测记录完整（status/pdf/bytes/sha256/https）', badEvidence.length === 0, badEvidence.slice(0, 3).join(' | '));
ok('B3 独立性口径与 sha256 自洽（双源配对的两边 sha256 必须不同）', badIndep.length === 0, badIndep.slice(0, 3).join(' | '));
ok('B4 配对的关键字段齐全', badHost.length === 0, badHost.slice(0, 3).join(' | '));

section('C. 发布方佐证：同一份文件的两个托管不算双源');
{
  const corrob = data.publisherCorroborations || [];
  const notSame = corrob.filter((c) => c.sources?.[0]?.sha256 !== c.sources?.[1]?.sha256);
  ok(`C1 发布方佐证的两边 sha256 相同（${corrob.length} 条）`, notSame.length === 0, notSame.slice(0, 2).map((c) => c.key).join(' | '));
  /* 判定按**host 组合**而不是 key：
   * 同一份卷可以同时有「papacambridge × dynamicpapers 的双源配对」（两边字节不同）
   * 和「官方原件 ≡ papacambridge 的发布方佐证」（两边字节相同）—— 两条都是**真事实**，
   * 断言的是「**同一对 host** 不得既当双源配对又当发布方佐证」。 */
  const pairHostSets = new Set(
    (data.pairs || []).map((p) => (p.sources || []).map((s) => s.host).sort().join('|'))
  );
  const leaked = corrob.filter((c) => pairHostSets.has((c.sources || []).map((s) => s.host).sort().join('|')));
  ok('C2 发布方佐证**没有**混进双源配对里', leaked.length === 0, leaked.map((c) => c.key).join(' | '));
  console.log(`  ℹ 发布方佐证 ${corrob.length} 条（能证明文件出处，但不是双源）`);
}

section('C. 镜像谱系：同一份文件的两个镜像不能互为双源');
{
  const groups = data.mirrorGroups || [];
  const offenders = [];
  for (const g of groups) {
    const hosts = new Set(g.hosts);
    for (const p of data.pairs || []) {
      const srcs = p.sources || [];
      if (srcs.length !== 2) continue;
      const hs = srcs.map((s) => s.host);
      /* ⚠️ 必须按 **sha256** 判定，不能只看 host 是否同组：
       * 同一个 host 在不同考季服务的是**不同文件**（实测：dynamicpapers 的 0610 s24
       * 与官方同字节，但它的 s26 文件与 papacambridge 的 s26 文件字节不同），
       * 只看 host 会把合法的独立再发布误判成镜像。 */
      const sameFile = srcs.some((s) => s.sha256 === g.sha256);
      if (sameFile && hosts.has(hs[0]) && hosts.has(hs[1])) {
        offenders.push(`${p.key}: ${hs.join(' vs ')} 属于同一镜像谱系（sha256 ${String(g.sha256).slice(0, 12)}）`);
      }
    }
  }
  ok(`C1 镜像谱系内的 host 没有被登记成彼此的双源（${groups.length} 组镜像）`, offenders.length === 0, offenders.slice(0, 3).join(' | '));
}

section('D. 五科覆盖');
{
  const want = ['数学', '物理', '化学', '生物', '英语'];
  const got = {};
  for (const p of data.pairs || []) {
    got[p.subject] = got[p.subject] || new Set();
    got[p.subject].add(`${p.session}_${p.role}`);
  }
  for (const s of want) {
    const set = got[s] || new Set();
    const hasQp = [...set].some((x) => x.endsWith('_qp'));
    const hasMs = [...set].some((x) => x.endsWith('_ms'));
    ok(`D ${s}：至少一份 qp 与一份 ms 的双源配对`, hasQp && hasMs, `实际=${[...set].sort().join(' ') || '无'}`);
  }
  const sessions = [...new Set((data.pairs || []).map((p) => p.session))].sort();
  console.log(`  ℹ 登记覆盖考季：${sessions.join('、')}；配对总数 ${(data.pairs || []).length}`);
}

section('E. 缺口登记：没拿到独立第二源的卷必须显式登记，且不得入库');
{
  const gaps = data.gaps || [];
  const pairKeys = new Set((data.pairs || []).map((p) => p.key));
  const structures = (() => {
    const p = path.join(ROOT, 'src/data/paperStructures.json');
    if (!fs.existsSync(p)) return null;
    try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
  })();
  /* 已入库卷的 qpUrl 文件名（`<code>_<session>_<role>_<paper>.pdf`） */
  const inStore = new Set(
    (structures?.papers || []).map((p) => {
      const m = /\/(\d{4})_([smw])(\d{2})_(qp|ms)_(\d{1,2})\.pdf/i.exec(p.qpUrl || '');
      return m ? `${m[1]}_${m[2]}${m[3]}_${m[4]}_${m[5]}` : null;
    }).filter(Boolean)
  );
  /* ⚠️ 缺口条目的字段形态是 `<code>_<session>_<paper>_<role>`（配对 key 形态），
   *    而 `inStore` 存的是**文件名字母序** `<code>_<session>_<role>_<paper>`
   *    ⇒ 比较时必须把缺口的 role/paper 位置换过来，否则这条断言**永远不触发**（假绿）。 */

  const leaked = gaps.filter((g) => pairKeys.has(g.key));
  ok(`E1 缺口里的卷不得同时被登记成双源配对（${gaps.length} 条缺口）`, leaked.length === 0, leaked.map((g) => g.key).join(' | '));

  const noReason = gaps.filter((g) => !g.reason || !/sha256|字节/.test(g.reason));
  ok('E2 每条缺口都必须写明理由（含实测依据：sha256 / 字节）', noReason.length === 0, noReason.map((g) => g.key).join(' | '));

  const badEvidence = gaps.filter((g) => {
    const e = g.evidence || {};
    const set = [e.officialSha256, e.papacambridgeSha256, e.secondSha256].filter(Boolean);
    return set.length < 2 || new Set(set).size !== 1;
  });
  ok('E3 缺口的实测依据必须显示几个 host 的 sha256 **完全相同**（同源转载）', badEvidence.length === 0, badEvidence.map((g) => g.key).join(' | '));

  const admitted = gaps.filter((g) => inStore.has(`${g.component}_${g.session}_${g.role}_${g.paper}`));
  ok('E4 缺口里的卷不得出现在已入库真题里（缺口 = 站内可读但不可作答）', admitted.length === 0, admitted.map((g) => g.key).join(' | '));

  console.log(`  ℹ 缺口 ${gaps.length} 条：${gaps.map((g) => g.key).join(', ') || '（无）'}`);
}

console.log(`\nPASS ${pass} / FAIL ${fail}`);
if (fail > 0) { console.log('\n失败明细：'); for (const f of failures) console.log(`  · ${f}`); }
process.exit(fail === 0 ? 0 : 1);
