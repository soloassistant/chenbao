#!/usr/bin/env node
/**
 * mutations-ui-states —— 「失败被伪装成空数据 / 界面状态缺失」门禁的变异用例（2026-11-29）
 *
 * 为什么要变异用例：一条断言如果**从来没变红过**，它等于没写
 * （见 .tools/verify-mutation-coverage.mjs 的注释：本项目多次「写坏判据却当场 PASS」）。
 * 这里的每一条都对应一个**实测确认过的缺陷**，变异后必须让
 * `node .tools/verify-ui-states.mjs` 变红。
 *
 * 两种跑法：
 *
 *   ① 标准仓流程（改动提交之后）：
 *      node .tools/mutation-verify.mjs .tools/mutations-ui-states.mjs
 *      ⚠️ 该工具要求「目标文件没有未提交改动」——本轮改动尚未提交时它会判 ERROR，
 *         属预期（AGENTS.md 6.1 的「有未提交改动时变异验证会拒绝变异」）。
 *
 *   ② 本轮自证（改动**未**提交时也能跑，脏树不拦）：
 *      node .tools/mutations-ui-states.mjs --run
 *      做法：把门禁要读的那几个文件复制到临时目录 → 在**副本**上变异 →
 *      跑 `node .tools/verify-ui-states.mjs --root=<临时目录>` → 期望退出码非 0（变异被抓住）。
 *      副本每次重建 ⇒ 工作区一个字节都不会被改（不需要恢复，也不会把仓库留在变异态）。
 *
 * 退出码：0 = 全部 CAUGHT 且基线绿；1 = 有 NOT-CAUGHT；2 = 有用例级 ERROR。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const GATE = '.tools/verify-ui-states.mjs';

/** 门禁会读到的文件（自证 runner 只需复制这些） */
const GATE_FILES = [
  'src/app.tsx',
  'src/pages/report/index.tsx',
  'src/pages/search/index.tsx',
  'src/pages/questionBankImport/index.tsx',
  'src/pages/ledgerImport/index.tsx',
  'src/pages/briefing/index.tsx',
  'src/pages/library/index.tsx',
  'src/pages/library/index.module.scss',
  'src/pages/inbox/index.tsx',
  'src/pages/sport/index.tsx',
  'src/components/IntelGroupCard/index.tsx',
  'src/components/AiAssistant/index.tsx',
  'src/components/Splash/index.tsx',
  'src/components/SafeImage/index.tsx',
  'src/components/EmptyState/index.tsx',
  'src/utils/intelGroups.ts',
  'src/utils/categoryLabel.ts',
  'src/data/learn.ts',
  'src/pages/learn/index.tsx',
  'src/store/language.ts',
  'src/store/language.en.ts',
  'src/services/cloudSync.ts'
];

const CASES = [
  {
    label: '① 删掉报告页的错误态分支（失败又变回「0 项」）',
    file: 'src/pages/report/index.tsx',
    from: 'loadError && rows === null ? (',
    to: 'false && rows === null ? (',
    cmd: `node ${GATE}`
  },
  {
    label: '② 报告页 catch 不再记录失败（setLoadError(true) 被删）',
    file: 'src/pages/report/index.tsx',
    from: 'setLoadError(true);',
    to: '',
    cmd: `node ${GATE}`
  },
  {
    label: '③ 去掉 briefing 搜索按钮的 aria-label（图标是无线稿文本，读屏就没有名字了）',
    file: 'src/pages/briefing/index.tsx',
    from: "aria-label={t('briefing.searchBtn')}",
    to: '',
    cmd: `node ${GATE}`
  },
  {
    label: '④ 文章图改回 widthFix 且不再挂固定尺寸类（CLS 回来了）',
    file: 'src/pages/library/index.tsx',
    from: "mode='aspectFill'\n            className={`${styles.articleImage} ${styles.newsImage}`}",
    to: "mode='widthFix'\n            className={styles.articleImage}",
    cmd: `node ${GATE}`
  },
  {
    label: '⑤ 删掉 ledgerImport 的失败计数（else failed.push 被删）',
    file: 'src/pages/ledgerImport/index.tsx',
    from:
      "        if (ok) written += 1;\n        else failed.push({ row: i + 1, note: t('ledgerImport.writeRejected'), entry: e });",
    to: '        if (ok) written += 1;',
    cmd: `node ${GATE}`
  },
  {
    label: '⑥ 删掉 ledgerImport 的「正在导入」渲染分支（没有进度了）',
    file: 'src/pages/ledgerImport/index.tsx',
    from: "{phase.kind === 'importing' ? (",
    to: '{false ? (',
    cmd: `node ${GATE}`
  },
  {
    label: '⑦ 删掉 search 的 loadError（失败只剩 toast）',
    file: 'src/pages/search/index.tsx',
    from: 'setLoadError(true);',
    to: '',
    cmd: `node ${GATE}`
  },
  {
    label: '⑧ 删掉 questionBankImport 的常驻错误行（只剩 toast）',
    file: 'src/pages/questionBankImport/index.tsx',
    from: '{stickyError ? (',
    to: '{false ? (',
    cmd: `node ${GATE}`
  },
  {
    label: '⑨ 删掉 briefing 刷新的 in-flight 守卫（可连点并发）',
    file: 'src/pages/briefing/index.tsx',
    from: 'if (refreshingRef.current) return;',
    to: '',
    cmd: `node ${GATE}`
  },
  {
    label: '⑩ 把 IntelGroupCard 的「来源：」硬编码改回来（英文界面漏中文）',
    file: 'src/components/IntelGroupCard/index.tsx',
    from: "{t('intel.sourceLabel', { source: item.source })}",
    to: '{`来源：${item.source}`}',
    cmd: `node ${GATE}`
  },
  {
    label: '⑪ 删掉 categoryLabel 的「热榜」映射（筛选 chip 漏中文）',
    file: 'src/utils/categoryLabel.ts',
    from: "  热榜: 'cat.hotTag',\n",
    to: '',
    cmd: `node ${GATE}`
  },
  {
    label: '⑫ 英文词典少一个键（两份词典键集不再对齐）',
    file: 'src/store/language.en.ts',
    from: "  'cat.hotTag': 'Hot list',\n",
    to: '',
    cmd: `node ${GATE}`
  },
  {
    // 登录门禁墙标题回退字面量 ⇒ en 模式又漏中文（H24/H28 应红）
    label: 'i18n① 门禁墙标题回退硬编码中文',
    file: 'src/app.tsx',
    from: "{t('auth.gateTitle')}",
    to: '请先登录后再使用',
    cmd: 'node .tools/verify-ui-states.mjs'
  },
  {
    // 启动失败文案回退模板串 ⇒ 英文界面在崩溃兜底时漏中文（H30 应红）
    label: 'i18n② 启动二次失败文案回退硬编码',
    file: 'src/app.tsx',
    from: "showBootFailure(t('boot.bailOut', { msg }));",
    to: 'showBootFailure(`二次失败，放弃自动重载：${msg}`);',
    cmd: 'node .tools/verify-ui-states.mjs'
  },
  {
    // 工作助手 chip 回退字面量 ⇒ 英文界面三个动作漏中文（H45 应红）
    label: 'i18n③ 收件箱工作助手 chip 回退硬编码',
    file: 'src/pages/inbox/index.tsx',
    from: "['summary', `✍️ ${t('inbox.workSummary')}`],",
    to: "['summary', '✍️ 总结'],",
    cmd: 'node .tools/verify-ui-states.mjs'
  },
  {
    // 英文词典删掉一个键 ⇒ tsc 会红，但门禁必须先抓住「en 缺键」（H52 应红）
    label: 'i18n④ 英文词典漏掉 auth.gateCta',
    file: 'src/store/language.en.ts',
    from: "  'auth.gateCta': 'Sign in',\n",
    to: '',
    cmd: 'node .tools/verify-ui-states.mjs'
  }

];

export default CASES;

/* ------------------------------------------------------------------ */
/* 自证 runner（--run）：在**副本**上变异，工作区一个字节都不改          */
/* ------------------------------------------------------------------ */

/** 把门禁要读的文件复制成一棵临时树 */
function makeTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-states-mut-'));
  for (const rel of GATE_FILES) {
    const src = path.join(REPO, rel);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(root, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
  return root;
}

/** 在临时树上应用一条变异（锚点必须正好出现 1 次） */
function applyMutation(root, c) {
  const file = path.join(root, c.file);
  if (!fs.existsSync(file)) return { ok: false, detail: `副本里没有 ${c.file}` };
  const raw = fs.readFileSync(file, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const norm = eol === '\n' ? raw : raw.replace(/\r\n/g, '\n');
  const FROM = c.from.replace(/\r\n/g, '\n');
  const TO = c.to.replace(/\r\n/g, '\n');
  const n = norm.split(FROM).length - 1;
  if (n !== 1) return { ok: false, detail: `锚点出现 ${n} 次（要求正好 1 次）` };
  const mutated = norm.replace(FROM, TO);
  if (mutated === norm) return { ok: false, detail: '变异没产生任何变化' };
  fs.writeFileSync(file, eol === '\n' ? mutated : mutated.replace(/\n/g, '\r\n'));
  return { ok: true, detail: '' };
}

/** 跑一次门禁（对着给定的 root） */
function runGate(root) {
  const r = spawnSync(process.execPath, [path.join(REPO, GATE), `--root=${root}`], {
    cwd: REPO,
    encoding: 'utf8',
    timeout: 120000
  });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

function tail(s, n = 14) {
  return String(s || '')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .slice(-n)
    .join('\n');
}

async function runSelf() {
  const cases = CASES;
  let caught = 0;
  let missed = 0;
  let errored = 0;

  // 基线：干净副本必须绿（否则「变异被抓到」没有意义）
  const baseRoot = makeTree();
  const base = runGate(baseRoot);
  if (base.status !== 0) {
    console.error(`ERROR  基线就是红的（exit=${base.status}）—— 先修好门禁本身`);
    console.error(tail(base.out));
    process.exit(2);
  }
  console.log(`BASELINE  干净副本 → 门禁退出码 0（${base.out.match(/PASS\s+\d+/)?.[0] || 'PASS'}`);
  fs.rmSync(baseRoot, { recursive: true, force: true });

  for (const c of cases) {
    const root = makeTree();
    const m = applyMutation(root, c);
    if (!m.ok) {
      errored++;
      console.log(`ERROR     ${c.label} —— ${m.detail}`);
      fs.rmSync(root, { recursive: true, force: true });
      continue;
    }
    const r = runGate(root);
    if (r.status !== 0) {
      caught++;
      const failed = (r.out.match(/FAIL\s+\d+/)?.[0] || '').trim();
      console.log(`CAUGHT    ${c.label} —— 门禁退出码 ${r.status}${failed ? `（${failed}）` : ''}`);
    } else {
      missed++;
      console.log(`NOT-CAUGHT ${c.label} —— 门禁仍然退出 0，这条断言没有判别力`);
      console.log(tail(r.out));
    }
    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log(
    `\n_RESULT caught=${caught} not_caught=${missed} error=${errored} total=${cases.length}`
  );
  process.exit(missed > 0 || errored > 0 ? (errored > 0 ? 2 : 1) : 0);
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly && process.argv.includes('--run')) {
  await runSelf();
}
