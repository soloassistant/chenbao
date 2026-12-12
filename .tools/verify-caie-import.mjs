#!/usr/bin/env node
/**
 * verify-caie-import.mjs —— CAIE 双源客观题「入库」这条链路的行为门禁。
 *
 * ## 它守什么
 *
 * 站内真题正文从「只存外链」改成「站内可作答」后，走的是一条新链路：
 *
 *   两个 host 的 PDF → `.tools/lib/pdf_lines.py`（按坐标重建成视觉行）
 *   → `.tools/lib/caie-mc-extract.mjs`（纯函数）切题
 *   → `src/data/paperDualSource.ts`（共享判定）跑双源核验
 *   → merge 进 `src/data/paperStructures.json`
 *
 * 这条链路上最容易出错的不是「算错」，而是**把不该入库的东西放进去了**：
 *   · 题号被题干里的编号列表带偏（实测 9701 第 16 题题干里有 `2 NaOH(aq) …`）；
 *   · 卷首常量表（`1 u = 1.66 × 10–27 kg`）被当成题号；
 *   · 题干里的说明句（`A , B , C and D all have …`）被当成选项行；
 *   · 图题的选项在图上（文本层只有 `A B`）却被硬凑成选项；
 *   · 表格题选项是单元合并碎片（`good when solidreacts64`）却被当成可读选项；
 *   · 水印（`PapaCambridge · …`）混进题干；
 *   · 题干/选项是**文本层乱码**（源站字体编码问题，实测两类样本）却被当成可读内容入库；
 *   · 题干提到图却没有告诉用户「图在原卷第几页」。
 *
 * 分三组：
 *   A. 抽取模块可加载（导出齐全）
 *   B. **行为断言**（构造输入，直接打靶抽取逻辑）
 *   C. 真实数据一致性（`src/data/paperStructures.json` 里的 CAIE 卷）
 *
 * ## 为什么 B 组必须用构造输入
 *
 * 只读 JSON 声明的门禁是假绿温床。B 组用**构造出来的**行去调抽取函数，
 * 断言它的**行为**。配套变异用例在 `.tools/mutations-caie-import.mjs`。
 *
 * 末行打印 `PASS n / FAIL m`（verify-all 按这个正则读计数）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = '') {
  if (cond === true) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    failures.push(`${name}${detail ? ` —— ${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`);
  }
}

function section(title) {
  console.log(`\n── ${title} ──`);
}

function readJson(rel) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) return null;
  const raw = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/* ── A. 抽取模块 ─────────────────────────────────────────────────── */
section('A. 抽取模块（.tools/lib/caie-mc-extract.mjs）');

const mod = await import(pathToFileURL(path.join(ROOT, '.tools', 'lib', 'caie-mc-extract.mjs')).href);
for (const fn of ['cleanLine', 'cleanPages', 'splitOptionLine', 'findOptionBlocks', 'stemLooksReal', 'needsFigureNote', 'optionsLookMerged', 'textLooksGarbled', 'detectTextGarble', 'parseMcLayout']) {
  ok(`A ${fn} 导出存在且是函数`, typeof mod[fn] === 'function');
}

/* ── B. 行为断言（构造输入）─────────────────────────────────────── */
section('B. 抽取行为（构造输入，直接调抽取实现）');

ok('B1 水印行被清掉',
  mod.cleanLine('PapaCambridge · papacambridge.com 9702/11 Question Paper June 2026') === '');
ok('B2 页眉行被清掉',
  mod.cleanLine('© Cambridge University Press & Assessment 2026') === '');
ok('B3 正文行保留（且折叠空白）',
  mod.cleanLine('  What   is an SI base quantity? ') === 'What is an SI base quantity?');
ok('B4 考生号条被清掉',
  mod.cleanLine('* 0000800000002 *') === '');

{
  const opts = mod.splitOptionLine('A ± 1.0% B ± 1.5% C ± 3.0% D ± 6.0%');
  ok('B5 一行四个选项能切出来（9702 实测版式）',
    !!opts && opts.length === 4 && opts[0].text === '± 1.0%' && opts[3].text === '± 6.0%',
    JSON.stringify(opts));
}
ok('B6 题干里的说明句（`A , B , C and D all have …`）不是选项行（9701 第 6 题实测）',
  mod.splitOptionLine('A , B , C and D all have different types of structure.') === null);
ok('B7 选项字母顺序不对时不产生选项块',
  mod.findOptionBlocks([
    { page: 1, text: 'A first option here' },
    { page: 1, text: 'C third option here' },
    { page: 1, text: 'B second option here' },
    { page: 1, text: 'D fourth option here' }
  ]).length === 0);
ok('B8 卷首常量表不算题干（`1 u = 1.66 × 10–27 kg`）',
  mod.stemLooksReal('u = 1.66 × 10–27 kg') === false);
ok('B9 提到图 ⇒ 判为含图题',
  mod.needsFigureNote('The diagram shows four forces acting on a small object.') === true);
ok('B10 纯文字题 ⇒ 不判为含图题',
  mod.needsFigureNote('What is an SI base quantity?') === false);
ok('B20 复数形式也要判为含图题（`In the diagrams, …`）',
  mod.needsFigureNote('In the diagrams, the structures X, Y and Z are labelled.') === true);
ok('B11 表格单元合并碎片判为不可用（`good when solidreacts64`）',
  mod.optionsLookMerged(['good when solidreacts64', 'always poorinsoluble113']) === true);
ok('B12 同位素写法不误判为碎片（`C10 6` / `60Co`）',
  mod.optionsLookMerged(['B10 5', 'C10 6', '60Co']) === false);
ok('B11b 表格碎片另一种版式（数值列在最左）也判为不可用（9701 s26 第 6 题实测）',
  mod.optionsLookMerged(['64 reacts good when solid', '113 insoluble always poor']) === true);
ok('B11c 测量值不误判为碎片（`123 counts per second` / `1200 cm3`）',
  mod.optionsLookMerged(['44 counts per second', '123 counts per second', '1200 cm3']) === false);

{
  /* 表格碎片题不许入库（实测：9701 s26 第 6 题的选项是表格单元碎片） */
  const qs = mod.parseMcLayout([
    {
      page: 4,
      lines: [
        '6 Materials can be classified by their chemical structures.',
        'Which substance has a simple molecular structure?',
        'A 64 reacts good when solid',
        'B 113 insoluble always poor',
        'C 767 soluble good when solid',
        'D 1600 insoluble always poor'
      ]
    }
  ]);
  ok('B11d 表格碎片题判为不可用（options-merged-table-cells）',
    qs.length === 1 && qs[0].ok === false && qs[0].reason === 'options-merged-table-cells',
    JSON.stringify(qs.map((q) => [q.no, q.ok, q.reason])));
}

{
  const pages = [
    {
      page: 3,
      lines: [
        '3',
        '1 What is an SI base quantity?',
        'A ampere',
        'B charge',
        'C coulomb',
        'D current',
        '2 A ball is thrown across a flat field.',
        'Which statement describes the motion of the ball?',
        'A The ball lands with the same velocity at which it is thrown.',
        'B The horizontal component of acceleration is constant throughout the motion.',
        'C The horizontal and vertical components of acceleration are both zero at the highest point of',
        'the motion.',
        'D The horizontal and vertical components of velocity are both zero at the highest point of',
        'the motion.'
      ]
    }
  ];
  const qs = mod.parseMcLayout(pages);
  ok('B13 题号在行首的版式能切出题号与 4 个选项',
    qs.length === 2 && qs[0].no === '1' && qs[0].options.length === 4 && qs[1].no === '2',
    JSON.stringify(qs.map((q) => [q.no, q.options.length])));
  ok('B14 选项文字跨行时要并进上一个选项（9702 第 5 题实测）',
    qs.length === 2 && qs[1].options[2] === 'The horizontal and vertical components of acceleration are both zero at the highest point of the motion.',
    JSON.stringify(qs[1] ? qs[1].options : null));
}

{
  /* 题干里的编号列表不得被当成新题（9701 第 16 题实测：`2 NaOH(aq) reacts with …`） */
  const pages = [
    {
      page: 7,
      lines: [
        '16 Four different reactions occur.',
        '1N2(g) reacts with O2(g).',
        '2 NaOH(aq) reacts with NH4C l (aq).',
        '3NH3(aq) reacts with HNO3(aq).',
        '4SO2(g) reacts with O2(g).',
        'Which reactions produce a basic soluble gas?',
        'A 1, 3 and 4 B 1 and 4 only C 2 and 3 D 2 only'
      ]
    }
  ];
  const qs = mod.parseMcLayout(pages);
  ok('B15 题干里的编号列表不被当成新题（题号必须递增）',
    qs.length === 1 && qs[0].no === '16',
    JSON.stringify(qs.map((q) => q.no)));
  ok('B16 一行四个选项（`A 1, 3 and 4 B 1 and 4 only C 2 and 3 D 2 only`）能切出来',
    qs.length === 1 && qs[0].options.length === 4 && qs[0].options[1] === '1 and 4 only',
    JSON.stringify(qs[0] ? qs[0].options : null));
}

{
  /* 图题：选项在图上，文本层只有 `A B` / `C D` ⇒ 不许硬凑选项，也不许吞下一题的选项 */
  const pages = [
    {
      page: 2,
      lines: [
        '2',
        '1 Which diagram shows the trend in radius for the five species?',
        'A B',
        'radius radius',
        'C D',
        '2 Why is the first ionisation energy of sulfur lower than that of phosphorus?',
        'A Sulfur is more electronegative than phosphorus.',
        'B Sulfur forms anions more readily.',
        'C In sulfur, the electron lost is paired with another electron.',
        'D The sulfur atom is larger than the phosphorus atom.'
      ]
    }
  ];
  const qs = mod.parseMcLayout(pages);
  ok('B17 图题不产出选项（判为不可用）',
    qs.length === 2 && qs[0].no === '1' && qs[0].options.length === 0 && qs[0].ok === false,
    JSON.stringify(qs.map((q) => [q.no, q.options.length])));
  ok('B18 图题不吞掉下一题的选项',
    qs.length === 2 && qs[1].options.length === 4 && qs[1].options[2] === 'In sulfur, the electron lost is paired with another electron.',
    JSON.stringify(qs[1] ? qs[1].options : null));
}

{
  /* 页码是单独一行的裸数字 ⇒ 不是题号 */
  const qs = mod.parseMcLayout([{ page: 4, lines: ['4', 'A x', 'B y', 'C z', 'D w'] }]);
  ok('B19 单独成行的页码不被当成题号',
    qs.length === 0, JSON.stringify(qs.map((q) => q.no)));
}

/* ── 乱码检测（2026-12-09 新增）────────────────────────────────────
 * 两个**实测**样本：
 *   · Pearson 图形页：字母整体移位 +3 ⇒ `)LJXUH  VKRZV WKH SODQ RI D JDUGHQ`
 *   · CAIE 页脚：Latin-1 扩展区高位字符 ⇒ `Ĭ×Ċ®Ġ´íÈõÏĪÅĊÞù¸þ×`
 */
{
  const ROT = ')LJXUH  VKRZV WKH SODQ RI D JDUGHQ';
  const LATIN1 = 'Ĭ×Ċ®Ġ´íÈõÏĪÅĊÞù¸þ×';
  ok('B21 移位乱码样本被检出', mod.textLooksGarbled(ROT) === true);
  ok('B22 Latin-1 乱码样本被检出', mod.textLooksGarbled(LATIN1) === true);
  ok('B22b 含控制字符的文本判为乱码（文本层被切坏的直接证据）',
    mod.textLooksGarbled('What is an SI base quantity?\u0007') === true);
  ok('B23 正常题干不被误判为乱码（误判会把好题剔掉）',
    mod.textLooksGarbled('What is an SI base quantity?') === false);
}

{
  /* 乱码题干 ⇒ 这道题不许入库（判 stem-garbled） */
  const qs = mod.parseMcLayout([
    {
      page: 3,
      lines: [
        '1 )LJXUH  VKRZV WKH SODQ RI D JDUGHQ',
        'A first option here',
        'B second option here',
        'C third option here',
        'D fourth option here'
      ]
    }
  ]);
  ok('B24 乱码题干判为不可用（stem-garbled）',
    qs.length === 1 && qs[0].ok === false && qs[0].reason === 'stem-garbled',
    JSON.stringify(qs.map((q) => [q.no, q.ok, q.reason])));
}

{
  /* 乱码选项 ⇒ 这道题不许入库（判 options-garbled） */
  const qs = mod.parseMcLayout([
    {
      page: 3,
      lines: [
        '1 What is an SI base quantity?',
        'A Ĭ×Ċ®Ġ´íÈõÏĪÅĊÞù¸þ×',
        'B charge',
        'C coulomb',
        'D current'
      ]
    }
  ]);
  ok('B25 乱码选项判为不可用（options-garbled）',
    qs.length === 1 && qs[0].ok === false && qs[0].reason === 'options-garbled',
    JSON.stringify(qs.map((q) => [q.no, q.ok, q.reason])));
}

/* ── C. 真实数据 ─────────────────────────────────────────────────── */
section('C. 真实数据（paperStructures.json 里的 CAIE 卷）');

const structures = readJson('src/data/paperStructures.json');
const papersIndex = readJson('src/data/papers.json');
const pairsReg = readJson('src/data/paperSourcePairs.json');
const builtinReg = readJson('src/data/paperBuiltin.json');
/** 自托管的考试局官方原件登记（key 形态 `<code>_<season>_<role>_<component>`）。 */
const builtinByKey = new Map((builtinReg?.items || []).map((it) => [it.key, it]));
/** 登记过的双源 qp URL（`src/data/paperSourcePairs.json` 的 role=qp 配对里两侧的 URL）。 */
const registeredQpUrls = new Set(
  ((pairsReg?.pairs || []).filter((p) => p.role === 'qp').flatMap((p) => (p.sources || []).map((s) => s.url)))
);
const indexQpUrls = new Set();
if (papersIndex) {
  for (const board of papersIndex.boards || []) {
    for (const subject of board.subjects || []) {
      for (const unit of subject.units || []) {
        for (const session of unit.sessions || []) {
          if (session && typeof session.qp === 'string') indexQpUrls.add(session.qp);
        }
      }
    }
  }
}

if (!structures || !Array.isArray(structures.papers)) {
  ok('C1 paperStructures.json 可解析且 papers 是数组', false, '读不到或结构不对');
} else {
  const caie = structures.papers.filter((p) =>
    (p.verification?.sources || []).some((s) => /papacambridge|dynamicpapers/.test(s.host || ''))
  );
  ok('C1 至少有一份 CAIE 双源卷已入库（否则这条链路是空的）', caie.length > 0, `实际 ${caie.length} 份`);

  let statusBad = [];
  let sameHost = [];
  let nosNotInSources = [];
  let answerNotInOptions = [];
  let notInIndex = [];
  let titleNotHonest = [];
  let titleCountMismatch = [];
  let figureNotNoted = [];
  let watermarkInStem = [];
  let emptyStem = [];
  let answerNotMatchScheme = [];
  let garbledInStore = [];
  let primaryNotOfficial = [];
  let primaryShaMismatch = [];
  let shaMissing = [];
  let shaSame = [];

  for (const p of caie) {
    const v = p.verification || {};
    const sources = v.sources || [];
    const hosts = sources.map((s) => s.host);
    if (v.status !== 'dual-verified') statusBad.push(`${p.title}: status=${v.status}`);
    if (new Set(hosts).size < 2) sameHost.push(`${p.title}: hosts=${hosts.join(',')}`);

    /* 两个来源的 sha256 必须**都在**，且**互不相同** ——
     * 「跨站同哈希 = 同源转载」⇒ 同字节的两个托管不构成双源，
     * 这种情况不许标成 dual-verified。 */
    const shas = sources.map((s) => s.sha256 || '');
    if (shas.some((s) => !/^[0-9a-f]{64}$/.test(s))) {
      shaMissing.push(`${p.title}：来源缺 sha256（${hosts.join(',')}）`);
    } else if (shas[0] === shas[1]) {
      shaSame.push(`${p.title}：两个来源 sha256 相同（${shas[0].slice(0, 12)}…）⇒ 同源转载，不构成双源`);
    }

    /* 题面主来源：凡官方原件已自托管（`paperBuiltin.json` 有登记）的卷，
     * 主来源**必须**是考试局官方原件，且哈希与登记一致 ⇒
     * 「题面抽自站内自托管的官方原件」这句话是可被机器核对的。 */
    const builtinKey = (() => {
      const m = /\/(\d{4})_([smw])(\d{2})_qp_(\d{1,2})\.pdf/i.exec(p.qpUrl || '');
      return m ? `${m[1]}_${m[2]}${m[3]}_qp_${m[4]}` : null;
    })();
    const officialReg = builtinKey ? builtinByKey.get(builtinKey) : null;
    if (officialReg) {
      const primary = sources.find((s) => s.role === 'primary');
      if (!primary || primary.host !== 'www.cambridgeinternational.org') {
        primaryNotOfficial.push(`${p.title}：官方原件已自托管（${builtinKey}），但主来源是 ${primary?.host || '（无）'}`);
      } else if (primary.sha256 && primary.sha256 !== officialReg.sha256) {
        primaryShaMismatch.push(`${p.title}：主来源 sha256 ${primary.sha256.slice(0, 12)}… ≠ 自托管副本 ${officialReg.sha256.slice(0, 12)}…`);
      }
    }
    const paperNos = new Set((p.questions || []).map((q) => String(q.no)));
    for (const s of sources) {
      for (const item of s.questions || []) {
        if (!paperNos.has(String(item.no))) {
          nosNotInSources.push(`${p.title}（${s.host}）题号 ${item.no} 不在卷内`);
        }
      }
    }
    for (const q of p.questions || []) {
      if (q.kind !== 'mc') continue;
      if (!Array.isArray(q.options) || q.options.length < 2) {
        answerNotInOptions.push(`${p.title} 题号 ${q.no}：选项不足 2 项`);
        continue;
      }
      for (const a of q.answer || []) {
        if (!q.options.includes(a)) answerNotInOptions.push(`${p.title} 题号 ${q.no}：答案 ${JSON.stringify(a)} 不在选项里`);
      }
      if (!String(q.stem || '').trim()) emptyStem.push(`${p.title} 题号 ${q.no}：题干为空`);
      if (/PapaCambridge|Trace ID|Re-uploading/i.test(String(q.stem || ''))) {
        watermarkInStem.push(`${p.title} 题号 ${q.no}：题干里有水印/页脚`);
      }
      /* 乱码题不许入库（判定用共享实现 ⇒ 与抽取器同源） */
      if (mod.textLooksGarbled(q.stem || '')) {
        garbledInStore.push(`${p.title} 题号 ${q.no}：题干是乱码`);
      }
      for (const o of q.options || []) {
        if (mod.textLooksGarbled(String(o))) {
          garbledInStore.push(`${p.title} 题号 ${q.no}：选项是乱码`);
        }
      }
      /* 答案文本必须与评分标准里的**字母**对得上（markScheme 的 code 是 `ANSx`）：
       * 否则「答案」与「官方给的字母」会各说各话（C5 只验答案在选项里，验不了对错）。 */
      const msEntry = (p.markScheme || []).find((m) => String(m.no) === String(q.no));
      const code = (msEntry?.points || []).map((pt) => pt.code || '').find((c) => /^ANS[A-D]$/.test(c));
      if (code) {
        const idx = code.charCodeAt(3) - 65;
        const expect = (q.options || [])[idx];
        if (!expect || (q.answer || [])[0] !== expect) {
          answerNotMatchScheme.push(`${p.title} 题号 ${q.no}：评分标准是 ${code}（选项 ${JSON.stringify(expect)}）但答案是 ${JSON.stringify((q.answer || [])[0])}`);
        }
      }
    }
    if (!indexQpUrls.has(p.qpUrl)) notInIndex.push(`${p.title}：qpUrl 不在 papers.json 索引里 ⇒ 站内查不到`);
    // 索引里有很多同组件的卷（11/12/13…）⇒ 光「在索引里」不够：
    // 还必须是**登记过的双源 qp URL**（否则换个同组件的卷号照样能在索引里查到 ⇒ 假绿）。
    if (!registeredQpUrls.has(p.qpUrl)) {
      notInIndex.push(`${p.title}：qpUrl 不是登记过的双源 qp URL（${p.qpUrl}）`);
    }
    // 题数少于官方题数 ⇒ 标题必须写明「入库 N/M 题」（不能让人以为卷是完整的）
    const official = (v.sources || []).reduce((s, src) => s, 0);
    const m = /入库\s*(\d+)\s*\/\s*(\d+)\s*题/.exec(p.title || '');
    if (!m) {
      titleNotHonest.push(`${p.title}：标题没写明入库题数/官方题数`);
    } else if (Number(m[1]) !== (p.questions || []).length) {
      titleCountMismatch.push(`${p.title}：标题写「入库 ${m[1]} 题」但卷内实际 ${(p.questions || []).length} 题`);
    }
    // 题干提到图 ⇒ 题干里必须能看到「图见原卷第 N 页」的提示
    // （判定用**共享实现** mod.needsFigureNote ⇒ 流水线与门禁不会分叉）
    for (const q of p.questions || []) {
      if (mod.needsFigureNote(q.stem || '') && !/see page \d+ of the original paper/i.test(q.stem || '')) {
        figureNotNoted.push(`${p.title} 题号 ${q.no}：提到图但没标注原卷页码`);
      }
    }
  }

  ok('C2 CAIE 卷的核验状态必须是 dual-verified', statusBad.length === 0, statusBad.slice(0, 3).join(' | '));
  ok('C3 CAIE 卷必须有两个不同 host 的来源', sameHost.length === 0, sameHost.slice(0, 3).join(' | '));
  ok('C4 两个来源的题号必须都在卷内（题号齐全）', nosNotInSources.length === 0, nosNotInSources.slice(0, 3).join(' | '));
  ok('C5 客观题答案必须在选项里', answerNotInOptions.length === 0, answerNotInOptions.slice(0, 3).join(' | '));
  ok('C6 卷的 qpUrl 必须在 papers.json 索引里（否则站内查不到）', notInIndex.length === 0, notInIndex.slice(0, 3).join(' | '));
  ok('C7 题数不完整时标题必须写明「入库 N/M 题」', titleNotHonest.length === 0, titleNotHonest.slice(0, 3).join(' | '));
  ok('C8 提到图的题必须标注原卷页码', figureNotNoted.length === 0, figureNotNoted.slice(0, 3).join(' | '));
  ok('C9 标题里的入库题数必须等于卷内实际题数', titleCountMismatch.length === 0, titleCountMismatch.slice(0, 3).join(' | '));
  ok('C10 题干不得为空', emptyStem.length === 0, emptyStem.slice(0, 3).join(' | '));
  ok('C11 题干不得含水印/页脚', watermarkInStem.length === 0, watermarkInStem.slice(0, 3).join(' | '));
  ok('C12 答案文本必须与评分标准里的字母一致', answerNotMatchScheme.length === 0, answerNotMatchScheme.slice(0, 3).join(' | '));
  ok('C13 已入库的题干 / 选项不得是乱码', garbledInStore.length === 0, garbledInStore.slice(0, 3).join(' | '));
  ok('C14 两个来源都必须留 sha256 实测证据', shaMissing.length === 0, shaMissing.slice(0, 3).join(' | '));
  ok('C15 两个来源的 sha256 必须不同（同源转载不算双源）', shaSame.length === 0, shaSame.slice(0, 3).join(' | '));
  ok('C16 官方原件已自托管的卷，主来源必须是考试局官方原件', primaryNotOfficial.length === 0, primaryNotOfficial.slice(0, 3).join(' | '));
  ok('C17 主来源的 sha256 必须与自托管副本登记一致', primaryShaMismatch.length === 0, primaryShaMismatch.slice(0, 3).join(' | '));

  console.log(`  ℹ CAIE 双源入库卷：${caie.length} 份`);
  for (const p of caie) {
    console.log(`    · ${p.title}｜题 ${(p.questions || []).length} 道｜核验 ${p.verification?.status}`);
  }
}

console.log(`\nPASS ${pass} / FAIL ${fail}`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  · ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
