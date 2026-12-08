#!/usr/bin/env node
/**
 * paper-structure.mjs —— 真题 PDF → 结构化题目/评分标准 JSON 的离线流水线。
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 一、这条流水线解决什么
 * ══════════════════════════════════════════════════════════════════════════
 * 题目文本**必须**来自视觉模型读渲染页图，不能来自 PDF 文本层 —— 已实测：
 * Edexcel 数学卷的文本层里 `∫(3x + 2/x)²dx` 被抽成 `(cid:24)(cid:30)`，符号全丢；
 * 而 150 DPI 渲染成页图后，视觉模型能完整读出公式与分值 `(5)`。
 * 视觉理解是**一次性昂贵**的（现在免费），所以：
 *   ① 脚本负责「下载 + 渲染 + 产出视觉批次清单」；
 *   ② **视觉理解由调用方（主控）用会话工具 qwenwork_media_read 执行**；
 *   ③ 视觉输出用 `merge` 合进 `src/data/paperStructures.json`（幂等，可缓存复用）。
 * 以后用户点开真题卷直接读缓存 ⇒ 不再产生 AI 成本。
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 二、命令
 * ══════════════════════════════════════════════════════════════════════════
 *   node .tools/paper-structure.mjs plan --board=edexcel --subject=maths \
 *        --unit=P1 --limit=3 [--year=2019 --month=6] [--out=plan.json]
 *     → stdout 输出**视觉批次清单** JSON（见 §三）。会下载 PDF、渲染页图（都有缓存）。
 *
 *   node .tools/paper-structure.mjs merge --input=<视觉输出.json>
 *     → 把视觉模型返回的 JSON 合进 `src/data/paperStructures.json`（按 qpUrl 覆盖，幂等），
 *       并更新 `.tools/paper-cache/manifest.json`（记哪些卷已结构化，避免重复烧 AI）。
 *       **任一份卷子校验不过 → 整批不写**（宁可少写不可写脏）。
 *
 *   node .tools/paper-structure.mjs status [--board=..] [--subject=..] [--unit=..] [--limit=N]
 *     → 打印「已缓存 / 已结构化 / 待处理」三张清单。
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 二·b、主控跑一遍的完整步骤（**照这个顺序**）
 * ══════════════════════════════════════════════════════════════════════════
 *   1) node .tools/paper-structure.mjs plan --board=edexcel --subject=maths --unit=P1 --limit=2
 *      → stdout 是批次清单。每份卷子的 images[] 是要喂给视觉模型的页图**绝对路径**
 *        （清单里给的是仓库相对路径，media_read 要绝对路径，自己拼 ROOT）。
 *   2) 用 qwenwork_media_read 分两批读（每批 ≤20 张；qp 一批、ms 一批）：
 *        · qp 批 → 按 §四的 questions 形态产出；
 *        · ms 批 → 按 §四的 markScheme 形态产出。
 *      ⚠️ media_read 只吃**会话工作目录内**的绝对路径：D:\Agent\晨报 在工作目录外，
 *         要先把页图复制到会话工作目录再读（实测：本仓页图复制后读完全正常）。
 *   3) 把两批结果组装成 §四 的 {papers:[{...,pages:[...]}]} 写成一个 JSON 文件。
 *   4) node .tools/paper-structure.mjs merge --input=<那个文件>
 *      → 校验通过才写进 src/data/paperStructures.json；不通过会打印具体原因并整批不写。
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 三、plan 的输出（视觉批次清单）
 * ══════════════════════════════════════════════════════════════════════════
 * {
 *   "papers": [
 *     { "key": "<sha1(qpUrl)>",
 *       "qpUrl": "https://...",
 *       "msUrl": "https://...",
 *       "title": "Edexcel 数学 · 纯数 1 · 2019-06",
 *       "images": [ { "role": "qp", "page": 1, "path": ".tools/paper-cache/<key>/qp-001.jpg" } ],
 *       "visionTasks": { "qp": "<提取题目与分值的指令要点>", "ms": "<提取给分点的指令要点>" },
 *       "hints": { "totalMarks": 75, "durationMin": 90, "questions": [ { "no": "1", "mark": 6 } ] }
 *     }
 *   ]
 * }
 *
 * `images` 只含**有内容的页**（封面/目录/纯答题区空白页被跳过；定位不准时全渲染，宁多勿漏）。
 * `hints` 来自**文本层里可靠的纯 ASCII 字段**（总分、总时长、每题总分），
 * 用来在 merge 阶段交叉校验视觉输出 —— 文本层能可靠给出的只有这些「数字」，
 * 公式/题干一律以视觉读出的为准。
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 四、merge 的输入（= 视觉模型返回的 JSON，**主控照这个格式产出**）
 * ══════════════════════════════════════════════════════════════════════════
 * 视觉模型对每张页图返回的是**该页的题目/给分点**，按页装进 fragments：
 * {
 *   "papers": [
 *     { "key": "<sha1(qpUrl)>", "qpUrl": "...", "msUrl": "...", "title": "...",
 *       "totalMarks": 75, "durationMin": 90,
 *       "pages": [
 *         { "role": "qp", "page": 1,
 *           "questions": [ { "no": "1", "mark": 6, "kind": "written",
 *                            "stem": "题干全文，公式照抄（可 LaTeX），分值写 (3)",
 *                            "options": [], "answer": [], "command": "题目里的指令原文",
 *                            "pageIndex": 1 } ] },
 *         { "role": "ms", "page": 8,
 *           "markScheme": [ { "no": "1", "totalMark": 6,
 *                             "points": [ { "code": "M1", "mark": 1, "text": "给分说明原文" } ] } ] }
 *       ]
 *     }
 *   ]
 * }
 * · `role` ∈ qp|ms；`page` 是该 PDF 里的 **1 基**页码；`pageIndex` 是 qp PDF 的 **0 基**页号。
 * · 也接受已经合好的形态（paper 里直接给 questions[] / markScheme[]），merge 会跳过组装步骤。
 * · `kind` ∈ mc|multi|numeric|written：
 *     mc/multi → options ≥ 2 项、answer 非空且每项都在 options 里；
 *     numeric  → answer 非空（可接受答案字符串数组）；
 *     written  → answer 必须是空数组（按 ms 批改，不存标准答案）。
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 五、渲染实现选型（**为什么是 Python，不是纯 Node**）
 * ══════════════════════════════════════════════════════════════════════════
 * 选 **python + pypdfium2**（本机已装 pypdfium2 5.15.2 / Pillow 13.0.0 / pypdf 7.2.0）：
 *   · pypdfium2 是 PDFium 的绑定，渲染保真、零新增依赖、不用 npm i 新包；
 *   · pypdf 的**文本层**足够回答「这一页是不是空白答题区」这个问题，
 *     而**不**用它提取题干（数学公式在文本层里是坏的）；
 *   · 纯 JS 方案（pdfjs-dist）要新装依赖且渲染质量/字体覆盖不如 PDFium，
 *     对「给视觉模型读」的页图来说字体覆盖是硬指标（数学符号字体丢失 = 题干读错）。
 * **CI 风险与降级**：CI（Linux、无 python）不跑这条流水线，只跑静态门禁
 *   `verify:paper-structures`（纯 Node，只读 JSON）。本脚本在缺 python 时
 *   优雅报错（打印可执行的安装提示、退出码 2），不会硬崩。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = path.join(ROOT, '.tools', 'paper-cache');
const MANIFEST = path.join(CACHE_DIR, 'manifest.json');
const PAPERS_JSON = path.join(ROOT, 'src', 'data', 'papers.json');
const STORE = path.join(ROOT, 'src', 'data', 'paperStructures.json');
const RENDER_DPI = 150;
/**
 * 渲染/抽取算法的版本号。
 * ⚠️ 改了解析逻辑**必须** +1：否则 manifest 里缓存的旧结果会被当命中复用，
 *    改了代码却看不到效果（最容易被误读成「改了没用」的坑）。
 */
const ALGO_VERSION = 2;

const { validatePaper, validateStore, STORE_VERSION } = await import('./lib/paper-structure-schema.mjs');

// ── 内嵌的 Python 渲染器（用 stdin 喂给 `python -`，不落临时文件）────────────
// 职责：① 用 pypdf 文本层判断「哪些页有内容」；② 用 pypdfium2 把这些页渲染成 150 DPI JPEG。
// ⚠️ 文本层只用于**定位**，不用于提取题干 —— 数学公式在文本层里是坏的。
const PY_HELPER = String.raw`
import argparse, json, logging, os, re, sys
logging.disable(logging.CRITICAL)
try:
    import warnings; warnings.filterwarnings("ignore")
except Exception: pass
from pypdf import PdfReader
import pypdfium2 as pdfium

# ── 版面噪声（只用来判断「这一页有没有内容」，不用于提取题干）───────────────
# ⚠️ 必须**先把换行折成空格再匹配**：文本层里 "Leave \nblank" 是跨行的，
#    先匹配再折行会漏掉它 ⇒ 纯答题区页被判成「有内容」⇒ 白渲染一堆空白页。
BOIL = [
    r'DO NOT WRITE IN THIS AREA', r'Leave blank', r'Turn over',
    r'Please check the examination details', r'before entering your candidate information',
    r'Candidate surname', r'Other names', r'Total Marks', r'Centre Number', r'Candidate Number',
    r'You must have', r'Write your answers in the spaces provided', r'Answer all questions',
    r'Mathematical Formulae and Statistical Tables', r'International Advanced Subsidiary/Advanced Level',
    r'Pearson Edexcel', r'Candidates may use any calculator', r'Calculators must not have',
    r'Use black ink', r'If pencil is used', r'Fill in the boxes',
    r'Answer the questions in the spaces provided', r'You should show sufficient working',
    r'Inexact answers should be given', r'A booklet', r'\*[A-Za-z0-9]{6,}\*',
    r'Edexcel and BTEC qualifications are awarded', r'Pearson Education Limited',
    r'Registered company number \d+', r'General Marking Guidance',
    r'General Instructions for Marking', r'General Principles for Core Mathematics Marking',
]
BOIL_RE = re.compile('|'.join(BOIL), re.I)
UNDER_RE = re.compile(r'[_\s]+')
MARKCODE_RE = re.compile(r'\b(?:M|A|B|C)\d\b')
NMARKS_RE = re.compile(r'\(\d+\s*marks?\)', re.I)
QN_RE = re.compile(r'Question Number', re.I)
QSTART_RE = re.compile(r'(?m)^\s*(\d{1,2})\.\s')
CONT_RE = re.compile(r'Question\s+\d+\s*continued', re.I)
QTOT_RE = re.compile(r'Q\d+\s*\(\s*Total\s*\d+\s*marks\s*\)', re.I)
# 2026 起的新排版：题末写「(Total for Question 1 is 5 marks)」，2019 写「Q1 (Total 6 marks)」。
# 两种都要剥 —— 否则「纯答题区」页被当成有内容页渲染（2026 一份卷子多渲 9 页）。
QTOT2_RE = re.compile(r'\(\s*Total\s+for\s+Question\s+\d+\s+is\s*\d+\s*marks?\s*\)', re.I)
END_RE = re.compile(r'\bEND\b')
PAPERTOT_RE = re.compile(r'TOTAL FOR PAPER IS\s+\d+\s*MARKS', re.I)
WORD_RE = re.compile(r'[A-Za-z]{3,}')

def clean(t):
    t = UNDER_RE.sub(' ', t)          # 先折行/下划线，再匹配版面噪声
    t = BOIL_RE.sub(' ', t)
    return ' '.join(t.split())

def residual_qp(c):
    """剥掉「只有 continued / Total 标记」的残留物，剩下的才是真内容。"""
    for rx in (CONT_RE, QTOT_RE, QTOT2_RE, END_RE, PAPERTOT_RE):
        c = rx.sub(' ', c)
    return c

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--pdf', required=True)
    ap.add_argument('--role', required=True, choices=['qp','ms'])
    ap.add_argument('--out-dir', required=True)
    ap.add_argument('--dpi', type=int, default=150)
    ap.add_argument('--quality', type=int, default=88)
    a = ap.parse_args()
    reader = PdfReader(a.pdf)
    texts = [(p.extract_text() or '') for p in reader.pages]
    dec = []
    for i, txt in enumerate(texts):
        c = clean(txt)
        # ⚠️ 封面判定必须用**原始文本**：clean() 已经把 'Please check the examination
        # details' 当版面噪声删掉了，再用它判封面会失效 ⇒ 封面被当正文渲染。
        if re.search(r'Please check the examination details', txt, re.I):
            dec.append((i,'skip','封面/考生信息页')); continue
        if a.role == 'qp':
            if not txt.strip():
                # 文本层完全为空 ⇒ 可能是纯图页（矢量图/扫描件）⇒ 宁多勿漏，渲染
                dec.append((i,'render','文本层为空（可能是纯图页）→ 渲染')); continue
            r = residual_qp(c)
            if not WORD_RE.search(r):
                dec.append((i,'skip','纯答题区（仅 continued/Total 标记）')); continue
            nos = sorted(set(int(x) for x in QSTART_RE.findall(txt)))
            dec.append((i,'render','含题干/图/分值文本' + (('，题号 %s' % ','.join(map(str,nos))) if nos else '')))
        else:
            if re.search(r'Edexcel and BTEC qualifications are awarded|Pearson Education Limited|'
                         r'Registered company number', c, re.I):
                dec.append((i,'skip','通用声明页')); continue
            if re.search(r'General Marking Guidance|General Instructions for Marking|'
                         r'General Principles for Core Mathematics Marking', c, re.I):
                dec.append((i,'skip','通用评分说明页')); continue
            if not txt.strip():
                dec.append((i,'render','文本层为空（可能是纯图页）→ 渲染')); continue
            codes = set(MARKCODE_RE.findall(c))
            if QN_RE.search(c) or len(codes) >= 2 or NMARKS_RE.search(c):
                dec.append((i,'render','含给分点（%d 个标记码）' % len(codes)))
            else:
                dec.append((i,'skip','无给分点标记'))
    if sum(1 for d in dec if d[1]=='render') == 0:
        dec = [(i,'render','判定失效 → 全渲染兜底') for i in range(len(texts))]
    os.makedirs(a.out_dir, exist_ok=True)
    pdf = pdfium.PdfDocument(a.pdf)
    pages = []
    for idx, decision, reason in dec:
        pno = idx + 1
        if decision == 'skip':
            pages.append({'page':pno,'pageIndex':idx,'path':None,'decision':'skip','reason':reason})
            continue
        out = os.path.join(a.out_dir, '%s-%03d.jpg' % (a.role, pno))
        page = pdf[idx]
        bitmap = page.render(scale=a.dpi/72.0)
        pil = bitmap.to_pil()
        pil.save(out, format='JPEG', quality=a.quality)
        pil.close()
        pages.append({'page':pno,'pageIndex':idx,'path':out,'decision':'render','reason':reason})
    pdf.close()
    json.dump({'pdf':os.path.abspath(a.pdf),'role':a.role,'dpi':a.dpi,
               'totalPages':len(texts),'pages':pages}, sys.stdout, ensure_ascii=False)

main()
`;

// ── 小工具 ─────────────────────────────────────────────────────────────────
const sha1 = (s) => crypto.createHash('sha1').update(s, 'utf8').digest('hex');
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const log = (...a) => console.error(...a);
const die = (msg, code = 1) => { console.error(`✗ ${msg}`); process.exit(code); };

function parseArgs(argv) {
  const cmd = argv[0];
  const flags = {};
  for (const a of argv.slice(1)) {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    if (m) flags[m[1]] = m[2] === undefined ? 'true' : m[2];
  }
  return { cmd, flags };
}

function readJson(file, fallback = null) {
  if (!fs.existsSync(file)) return fallback;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    die(`JSON 解析失败 ${rel(file)}: ${e.message}`);
  }
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

// ── papers.json 选卷 ───────────────────────────────────────────────────────
function loadPapers() {
  const data = readJson(PAPERS_JSON);
  if (!data || !Array.isArray(data.boards)) die(`读不到 ${rel(PAPERS_JSON)}`);
  return data;
}

/**
 * 选出目标卷。
 * unit 匹配规则：先按 `code` 精确匹配（如 P1A）；没有命中再按 `base` 匹配（如 P1 → P1/P1A/P1R）。
 * `--unit` **可省略**（= 该科目全部单元）—— 验收命令 `plan --board=edexcel --subject=maths --limit=2`
 * 就是这种用法。
 */
function selectPapers(data, flags) {
  const board = data.boards.find((b) => b.id === flags.board);
  if (!board) die(`board 不存在：${flags.board}（可用：${data.boards.map((b) => b.id).join(', ')}）`);
  const subject = board.subjects.find((s) => s.id === flags.subject);
  if (!subject) die(`subject 不存在：${flags.subject}（可用：${board.subjects.map((s) => s.id).join(', ')}）`);

  let units = subject.units;
  if (flags.unit) {
    units = subject.units.filter((u) => u.code === flags.unit);
    if (!units.length) units = subject.units.filter((u) => u.base === flags.unit);
    if (!units.length) die(`unit 不存在：${flags.unit}（可用：${subject.units.map((u) => u.code).join(', ')}）`);
  }

  const out = [];
  for (const unit of units) {
    for (const s of unit.sessions) {
      if (!s.qp) continue;
      if (flags.year && String(s.y) !== String(flags.year)) continue;
      if (flags.month && String(s.m) !== String(flags.month)) continue;
      out.push({
        board, subject, unit, session: s,
        title: `${board.name} ${subject.name} · ${unit.label} · ${s.y}-${String(s.m).padStart(2, '0')}`,
      });
    }
  }
  const limit = flags.limit ? Number(flags.limit) : out.length;
  return out.slice(0, limit);
}

// ── PDF 下载（带缓存：已存在且大小一致就跳过）──────────────────────────────
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

function remoteSize(url) {
  try {
    const r = spawnSync(process.execPath, ['-e', `
      const u = process.argv[1];
      fetch(u, { method: 'HEAD', headers: { 'User-Agent': ${JSON.stringify(UA)} } })
        .then(res => { const n = res.headers.get('content-length'); process.stdout.write(n || ''); })
        .catch(() => process.stdout.write(''));
    `, url], { encoding: 'utf8', timeout: 30000 });
    const n = Number((r.stdout || '').trim());
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch { return null; }
}

async function download(url, dest) {
  if (fs.existsSync(dest)) {
    const local = fs.statSync(dest).size;
    const remote = remoteSize(url);
    if (remote === null || remote === local) {
      return { file: dest, bytes: local, cached: true };
    }
    log(`  · 缓存大小与远端不一致（${local} ≠ ${remote}），重新下载`);
  }
  // 重试：转存站偶尔抖一下（403/5xx/连接重置）。一次失败就整批 abort
  // 太脆 —— 20 份卷子里第 7 份的链接抽风，不该让前 6 份白跑。
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length) throw new Error('空响应');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
      return { file: dest, bytes: buf.length, cached: false };
    } catch (e) {
      lastErr = e;
      log(`  · 下载失败（第 ${attempt}/3 次）：${e.message} ${url}`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw new Error(`下载失败（重试 3 次）：${url} —— ${lastErr && lastErr.message}`);
}

// ── 渲染 ───────────────────────────────────────────────────────────────────
/**
 * 找 python3。
 * `PAPER_PYTHON` 可显式指定（便于 CI 固定解释器，也便于**测**缺 python 的降级路径）。
 */
function findPython() {
  const forced = process.env.PAPER_PYTHON;
  if (forced) {
    const r = spawnSync(forced, ['-c', 'import sys;print(sys.version_info[0])'], { encoding: 'utf8' });
    if (!r.error && r.status === 0 && String(r.stdout).trim().startsWith('3')) return [forced, []];
    return null;
  }
  for (const [cmd, args] of [['python', []], ['python3', []], ['py', ['-3']]]) {
    const r = spawnSync(cmd, [...args, '-c', 'import sys;print(sys.version_info[0])'], { encoding: 'utf8' });
    if (!r.error && r.status === 0 && String(r.stdout).trim().startsWith('3')) return [cmd, args];
  }
  return null;
}

/** 渲染一份 PDF 的「有内容的页」→ JPEG。缺 python 时优雅报错（exit 2）。 */
function renderPdf(pdfPath, role, outDir) {
  const py = findPython();
  if (!py) {
    console.error('✗ 缺 python3，无法渲染 PDF。');
    console.error('  装依赖：pip install pypdfium2 pypdf pillow');
    console.error('  （CI 不跑本流水线，只跑静态门禁 verify:paper-structures）');
    process.exit(2);
  }
  const r = spawnSync(py[0], [...py[1], '-', '--pdf', pdfPath, '--role', role, '--out-dir', outDir, '--dpi', String(RENDER_DPI)], {
    input: PY_HELPER, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 300000,
  });
  if (r.error) die(`渲染失败（${role}）：${r.error.message}`);
  if (r.status !== 0) die(`渲染失败（${role}，退出码 ${r.status}）：${String(r.stderr || '').slice(0, 800)}`);
  try { return JSON.parse(r.stdout); } catch (e) {
    die(`渲染输出不是 JSON：${e.message}\n${String(r.stdout).slice(0, 400)}`);
  }
}

// ── 文本层里**可靠**的数字（总分 / 时长 / 每题总分）────────────────────────
/**
 * 只取纯 ASCII 的数字字段：数学公式在文本层里是坏的，但「Q1 (Total 6 marks)」
 * 「TOTAL FOR PAPER IS 75 MARKS」「(Time: 1 hour 30 minutes)」是可靠的。
 *
 * ⚠️ 排版**每个考季都不一样**（实测）：
 *   2019-06：题末写「Q1 (Total 6 marks)」
 *   2026-06：题末写「(Total for Question 1 is 5 marks)」
 *   ⇒ 两种都要认，只认一种会让另一批卷子的 hints 变成空（校验形同虚设）。
 */
function extractHints(qpText, msText) {
  const hints = { totalMarks: null, durationMin: null, questions: [] };
  const pt = (qpText.match(/TOTAL FOR PAPER IS\s*(\d+)\s*MARKS/i) || [])[1]
    || (qpText.match(/total mark for this paper is\s*(\d+)/i) || [])[1];
  const mt = (msText.match(/total number of marks for the paper is\s*(\d+)/i) || [])[1]
    || (msText.match(/total mark for this paper is\s*(\d+)/i) || [])[1];
  if (pt && mt && pt !== mt) die(`文本层自相矛盾：QP 总分 ${pt} ≠ MS 总分 ${mt}`);
  hints.totalMarks = pt ? Number(pt) : (mt ? Number(mt) : null);

  const dur = (qpText.match(/\(Time:\s*([^)]*)\)/) || [])[1];
  if (dur) {
    const h = /(\d+)\s*hour/i.exec(dur);
    const m = /(\d+)\s*min/i.exec(dur);
    if (h || m) hints.durationMin = Number(h ? h[1] : 0) * 60 + Number(m ? m[1] : 0);
  }
  const qm = new Map();
  for (const m of qpText.matchAll(/Q(\d+)\s*\(\s*Total\s*(\d+)\s*marks\s*\)/gi)) qm.set(m[1], Number(m[2]));
  for (const m of qpText.matchAll(/Total\s+for\s+Question\s+(\d+)\s+is\s*(\d+)\s*marks?/gi)) qm.set(m[1], Number(m[2]));
  hints.questions = [...qm.entries()].sort((a, b) => Number(a[0]) - Number(b[0])).map(([no, mark]) => ({ no, mark }));
  return hints;
}

/** 重新读 PDF 文本层（只在需要 hints 时用）。python 不可用时返回空 hints。 */
function pdfTextLayer(pdfPath) {
  const py = findPython();
  if (!py) return '';
  const code = `
import sys, json, logging, warnings
logging.disable(logging.CRITICAL)
try: import warnings; warnings.filterwarnings("ignore")
except Exception: pass
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
sys.stdout.write("\\n".join((p.extract_text() or "") for p in r.pages))
`;
  const r = spawnSync(py[0], [...py[1], '-c', code, pdfPath], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000 });
  return r.status === 0 ? (r.stdout || '') : '';
}

// ── manifest ───────────────────────────────────────────────────────────────
function loadManifest() {
  return readJson(MANIFEST, { version: 1, papers: {} });
}
function saveManifest(m) {
  writeJson(MANIFEST, m);
}

// ── plan ───────────────────────────────────────────────────────────────────
async function cmdPlan(flags) {
  if (!flags.board || !flags.subject) die('用法：plan --board=<id> --subject=<id> [--unit=<code>] [--limit=N]');
  const data = loadPapers();
  const targets = selectPapers(data, flags);
  if (!targets.length) die('没有匹配的卷子（检查 --board/--subject/--unit/--year/--month）');

  const manifest = loadManifest();
  const out = { papers: [] };
  const failures = [];

  for (const t of targets) {
    const key = sha1(t.session.qp);
    const dir = path.join(CACHE_DIR, key);
    log(`· ${t.title}`);
    log(`  key=${key}`);

    // ⚠️ 单份卷子失败**不许整批 abort**：20 份里第 7 份的链接抽风，
    //    不该让前 6 份的下载+渲染白跑。失败的记下来，最后统一报。
    let qp, ms = null;
    try {
      qp = await download(t.session.qp, path.join(CACHE_DIR, `${key}.qp.pdf`));
      log(`  qp: ${rel(qp.file)} ${qp.bytes}B ${qp.cached ? '(缓存)' : '(新下载)'}`);
      if (t.session.ms) {
        ms = await download(t.session.ms, path.join(CACHE_DIR, `${key}.ms.pdf`));
        log(`  ms: ${rel(ms.file)} ${ms.bytes}B ${ms.cached ? '(缓存)' : '(新下载)'}`);
      }
    } catch (e) {
      log(`  ✗ 跳过：${e.message}`);
      failures.push({ title: t.title, reason: e.message });
      continue;
    }

    // 渲染（有缓存就不重渲染）
    const rendered = {};
    for (const [role, pdf] of [['qp', qp], ['ms', ms]]) {
      if (!pdf) continue;
      const outDir = path.join(dir, role);
      const done = manifest.papers[key]?.rendered?.[role];
      if (done && done.dpi === RENDER_DPI && done.algo === ALGO_VERSION
          && done.pages.every((p) => fs.existsSync(path.join(outDir, `${role}-${String(p.page).padStart(3, '0')}.jpg`)))) {
        rendered[role] = done;
        log(`  ${role}: 复用已渲染的 ${done.pages.length} 页`);
        continue;
      }
      const r = renderPdf(pdf.file, role, outDir);
      rendered[role] = { dpi: r.dpi, algo: ALGO_VERSION, totalPages: r.totalPages, pages: r.pages.filter((p) => p.decision === 'render') };
      log(`  ${role}: 渲染 ${rendered[role].pages.length}/${r.totalPages} 页`);
    }

    // hints（文本层里可靠的数字）
    let hints = manifest.papers[key]?.hints || null;
    if (!hints || hints.algo !== ALGO_VERSION) {
      hints = extractHints(pdfTextLayer(qp.file), ms ? pdfTextLayer(ms.file) : '');
      hints.algo = ALGO_VERSION;
      if (!hints.totalMarks && !hints.questions.length) hints = null;
    }
    if (hints) log(`  hints: 总分 ${hints.totalMarks} / 时长 ${hints.durationMin}min / 题数 ${hints.questions.length}`);

    const images = [];
    for (const role of ['qp', 'ms']) {
      if (!rendered[role]) continue;
      for (const p of rendered[role].pages) {
        images.push({ role, page: p.page, path: rel(p.path) });
      }
    }

    manifest.papers[key] = {
      ...(manifest.papers[key] || {}),
      key, qpUrl: t.session.qp, msUrl: t.session.ms || '',
      title: t.title,
      board: t.board.id, subject: t.subject.id, unit: t.unit.code,
      year: t.session.y, month: t.session.m,
      qp: { file: rel(qp.file), bytes: qp.bytes },
      ms: ms ? { file: rel(ms.file), bytes: ms.bytes } : null,
      rendered, hints: hints || null,
    };
    saveManifest(manifest);

    out.papers.push({
      key, qpUrl: t.session.qp, msUrl: t.session.ms || '', title: t.title,
      images, visionTasks: VISION_TASKS, hints: hints || undefined,
    });
  }

  saveManifest(manifest);
  if (failures.length) {
    log(`\n⚠ ${failures.length} 份卷子没拿到（其余 ${out.papers.length} 份已就绪）：`);
    for (const f of failures) log(`  · ${f.title} —— ${f.reason}`);
  }
  const json = JSON.stringify(out, null, 2);
  if (flags.out) {
    writeJson(path.resolve(ROOT, flags.out), out);
    log(`\n✓ 批次清单已写入 ${flags.out}`);
  }
  process.stdout.write(json + '\n');
}

/** 视觉指令要点（主控照此调用 qwenwork_media_read） */
const VISION_TASKS = {
  qp: [
    '这是 A-level 数学**试题**（Question Paper）的一页渲染图。只输出 JSON，不要解释。',
    '提取本页出现的每一道**新题**（题号以 “1.” “2.” 这类行首题号为准；同一题的续页不要重复输出）：',
    '{"no":"题号(字符串)","mark":该题总分(数字，取题目末尾 (N) 或各小问分值之和),"kind":"mc|multi|numeric|written","stem":"题干全文，公式照抄（可 LaTeX），小问分值写成 (3)","options":["选项原文"],"answer":["正确选项原文"],"command":"题目里的指令原文(如 Answer this question showing each stage of your working)"}',
    '· kind=mc（单选）/multi（多选）→ options 至少 2 项，answer 填正确选项原文；',
    '· kind=numeric → options 留空数组，answer 填可接受的答案字符串数组；',
    '· kind=written → options 与 answer 都留空数组（靠评分标准批改）。',
    '本页没有新题号 → 输出 {"questions":[]}。',
  ].join('\n'),
  ms: [
    '这是 A-level 数学**评分标准**（Mark Scheme）的一页渲染图。只输出 JSON，不要解释。',
    '提取本页出现的每一个题号的给分点：',
    '{"no":"题号(字符串)","totalMark":该题总分(数字),"points":[{"code":"M1/A1/B1/M2 等标记码","mark":该给分点分值(数字),"text":"给分说明原文"}]}',
    '· code 必填且**不能为空**（没有标记码的说明性续行请并进上一条 points 的 text 里，不要单独成条）；',
    '· 没有给分点的题号不要输出；同一题跨页时，把本页出现的给分点都列出来（可与别页同号，合并时会拼接）。',
    '本页没有给分点 → 输出 {"markScheme":[]}。',
  ].join('\n'),
};

// ── merge ──────────────────────────────────────────────────────────────────
function assemblePaper(paper) {
  // 已经是合好的形态 → 直接用
  if (Array.isArray(paper.questions) && Array.isArray(paper.markScheme)) {
    return { ...paper, questions: paper.questions, markScheme: paper.markScheme };
  }
  const pages = Array.isArray(paper.pages) ? paper.pages : [];
  const qMap = new Map();
  const msMap = new Map();
  for (const pg of pages) {
    if (!pg || typeof pg !== 'object') continue;
    for (const q of pg.questions || []) {
      if (!q || !q.no) continue;
      // pageIndex（qp PDF 的 0 基页号）优先取视觉给的显式值，
      // 否则由片段的 1 基页码推导 —— 少一个让模型填错的字段。
      const pageIndex = q.pageIndex != null ? q.pageIndex
        : (pg.role === 'qp' && Number.isInteger(pg.page) ? pg.page - 1 : 0);
      const cur = qMap.get(q.no) || { no: q.no, mark: 0, kind: q.kind, stem: '', options: [], answer: [], command: '', pageIndex };
      if (q.stem) cur.stem = (cur.stem ? cur.stem + '\n' : '') + q.stem;
      if (q.mark != null && q.mark > cur.mark) cur.mark = q.mark;
      if (!cur.kind && q.kind) cur.kind = q.kind;
      if (!cur.command && q.command) cur.command = q.command;
      for (const o of q.options || []) if (!cur.options.includes(o)) cur.options.push(o);
      for (const a of q.answer || []) if (!cur.answer.includes(a)) cur.answer.push(a);
      if (cur.pageIndex == null && pageIndex != null) cur.pageIndex = pageIndex;
      qMap.set(q.no, cur);
    }
    for (const m of pg.markScheme || []) {
      if (!m || !m.no) continue;
      const cur = msMap.get(m.no) || { no: m.no, totalMark: 0, points: [] };
      if (m.totalMark != null && m.totalMark > cur.totalMark) cur.totalMark = m.totalMark;
      // ⚠️ **不做静默过滤**：给分点的 `code` 是必填字段，缺了就该**整份拒绝**
      // （见 .tools/lib/paper-structure-schema.mjs 的「code 必须是非空字符串」）。
      // 曾经在这里静默丢掉 code="" 的行 ⇒ 一份「少了一个给分点」的卷子被当成合法的写进库，
      // 而门禁只看得到剩下的点 —— 这正是「宁可少写不可写脏」要防的事。
      for (const p of m.points || []) {
        if (!p) continue;
        cur.points.push(p);
      }
      msMap.set(m.no, cur);
    }
  }
  const out = {
    ...paper,
    questions: [...qMap.values()].sort((a, b) => Number(a.no) - Number(b.no)),
    markScheme: [...msMap.values()].sort((a, b) => Number(a.no) - Number(b.no)),
  };
  // `pages` 是**中间形态**（视觉模型的逐页输出），不入库 —— 存进去会让
  // paperStructures.json 体积翻倍且两处内容可能不一致（真相在 questions/markScheme）。
  delete out.pages;
  return out;
}

function cmdMerge(flags) {
  if (!flags.input) die('用法：merge --input=<视觉输出.json>');
  const inputPath = path.resolve(ROOT, flags.input);
  const input = readJson(inputPath);
  if (!input) die(`读不到输入文件 ${flags.input}`);
  const raw = Array.isArray(input) ? input : (Array.isArray(input.papers) ? input.papers : [input]);
  if (!raw.length) die('输入里没有任何卷子');

  const manifest = loadManifest();
  const prepared = [];
  const errors = [];

  for (const [i, item] of raw.entries()) {
    const label = item?.title || item?.key || `papers[${i}]`;
    const key = item.key || (item.qpUrl ? sha1(item.qpUrl) : '');
    if (!key || !item.qpUrl) { errors.push(`${label}: 缺 key/qpUrl`); continue; }
    if (item.key && item.qpUrl && sha1(item.qpUrl) !== item.key) {
      errors.push(`${label}: key 与 sha1(qpUrl) 不一致（${item.key} ≠ ${sha1(item.qpUrl)}）`);
      continue;
    }
    const paper = assemblePaper({ ...item, key });
    const man = manifest.papers[key];
    const hints = man?.hints || null;
    // 交叉校验：文本层可靠的数字 vs 视觉读出的数字
    if (hints) {
      const total = Number(paper.totalMarks);
      if (!Number.isFinite(total) || total <= 0) errors.push(`${label}: totalMarks 缺失或非正数`);
      else if (hints.totalMarks && hints.totalMarks !== total) {
        errors.push(`${label}: totalMarks(${total}) 与试卷文本层(${hints.totalMarks}) 不一致`);
      }
      if (hints.durationMin && paper.durationMin != null && Number(paper.durationMin) !== hints.durationMin) {
        errors.push(`${label}: durationMin(${paper.durationMin}) 与试卷文本层(${hints.durationMin}) 不一致`);
      }
      const hq = new Map(hints.questions.map((q) => [String(q.no), q.mark]));
      /* ⚠️ 逐题交叉校验**只在文本层真的给出了逐题分值时**才有基准可比。
       *
       * 2026-12-08 实测：CAIE 的卷面**不写** "Q1 (Total 6 marks)" 或
       * "Total for Question 1 is 6 marks" 这类逐题标注（它的总分写在
       * "total mark for this paper is 50."），文本层抽出来的 `hints.questions` 是**空的**。
       * 原写法把「文本层里没有这个题号」当成「这个题号不存在于试卷里」⇒
       * CAIE 的卷子**一道题都合不进去**（每题都会报「题号 N 不在试卷里（已知题号：无）」）。
       *
       * ⇒ 基准为空时**跳过**逐题交叉校验（不是放过错，是没有基准可比），
       *    并如实记一行「本卷无法做逐题交叉校验」；基准非空时行为不变，
       *    缺题号仍然判失败（那才是真·对不上）。 */
      const crossCheckable = hq.size > 0;
      if (!crossCheckable) {
        console.error(`  ⚠ ${label}: 试卷文本层没有逐题分值标注 ⇒ 本卷不做逐题交叉校验（总分与时长仍会核对）`);
      }
      for (const q of paper.questions || []) {
        if (!crossCheckable) break;
        const no = String(q.no);
        if (!hq.has(no)) { errors.push(`${label}: 题号 ${no} 不在试卷里（已知题号：${[...hq.keys()].join(',') || '无'}）`); continue; }
        if (q.mark != null && Number(q.mark) !== hq.get(no)) {
          errors.push(`${label}: 题号 ${no} 分值(${q.mark}) 与试卷标注(${hq.get(no)}) 不一致`);
        }
      }
      for (const m of paper.markScheme || []) {
        if (!crossCheckable) break;
        const no = String(m.no);
        if (hq.has(no) && m.totalMark != null && Number(m.totalMark) !== hq.get(no)) {
          errors.push(`${label}: 题号 ${no} 给分点总分(${m.totalMark}) 与试卷标注(${hq.get(no)}) 不一致`);
        }
      }
    }

    const errs = validatePaper(paper, { label });
    if (errs.length) errors.push(...errs);
    prepared.push({ key, paper, man });
  }

  if (errors.length) {
    console.error(`✗ ${errors.length} 处校验不过 —— 整批不写（宁可少写不可写脏）：`);
    for (const e of errors.slice(0, 80)) console.error(`  · ${e}`);
    if (errors.length > 80) console.error(`  … 另有 ${errors.length - 80} 处`);
    process.exit(1);
  }

  // 校验整份 store（含「key 必须在 papers.json 里能找到对应 qp URL」）
  const store = readJson(STORE, { version: STORE_VERSION, papers: [] });
  const byUrl = new Map((store.papers || []).map((p) => [p.qpUrl, p]));
  for (const { paper } of prepared) byUrl.set(paper.qpUrl, paper);
  const nextStore = { version: STORE_VERSION, papers: [...byUrl.values()] };
  const storeErrs = validateStore(nextStore, crossCheckAgainstPapers);
  if (storeErrs.length) {
    console.error(`✗ 合并后的 store 校验不过 —— 不写：`);
    for (const e of storeErrs.slice(0, 40)) console.error(`  · ${e}`);
    process.exit(1);
  }

  writeJson(STORE, nextStore);
  for (const { key, paper, man } of prepared) {
    manifest.papers[key] = {
      ...(man || {}),
      key, qpUrl: paper.qpUrl, msUrl: paper.msUrl || (man?.msUrl ?? ''),
      title: paper.title || man?.title || '',
      structured: true,
      structuredAt: new Date().toISOString(),
      stats: {
        questions: (paper.questions || []).length,
        markScheme: (paper.markScheme || []).length,
        points: (paper.markScheme || []).reduce((s, m) => s + (m.points?.length || 0), 0),
        totalMarks: paper.totalMarks,
      },
    };
  }
  saveManifest(manifest);
  console.error(`✓ 已写入 ${rel(STORE)}（共 ${nextStore.papers.length} 份卷子，本次 ${prepared.length} 份）`);
  console.log(JSON.stringify({ ok: true, papers: prepared.map((p) => ({ key: p.key, qpUrl: p.paper.qpUrl, title: p.paper.title })) }, null, 2));
}

/** store 交叉校验：每个卷子的 qpUrl 必须能在 papers.json 里找到（防止指向已删除的卷） */
function crossCheckAgainstPapers(paper) {
  const errs = [];
  const data = loadPapers();
  const urls = new Set();
  for (const b of data.boards) for (const s of b.subjects) for (const u of s.units) for (const ss of u.sessions) {
    if (ss.qp) urls.add(ss.qp);
    if (ss.ms) urls.add(ss.ms);
  }
  if (!urls.has(paper.qpUrl)) errs.push(`qpUrl 不在 papers.json 里：${paper.qpUrl}`);
  if (paper.msUrl && !urls.has(paper.msUrl)) errs.push(`msUrl 不在 papers.json 里：${paper.msUrl}`);
  if (paper.key && paper.qpUrl && sha1(paper.qpUrl) !== paper.key) errs.push(`key 与 sha1(qpUrl) 不一致`);
  return errs;
}

// ── status ─────────────────────────────────────────────────────────────────
function cmdStatus(flags) {
  const manifest = loadManifest();
  const store = readJson(STORE, { version: STORE_VERSION, papers: [] });
  const structured = new Map((store.papers || []).map((p) => [p.qpUrl, p]));

  const cached = Object.values(manifest.papers);
  console.log('── 已缓存（PDF + 页图已下载/渲染，可直接送视觉）──');
  if (!cached.length) console.log('  （空）');
  for (const p of cached) {
    const n = Object.values(p.rendered || {}).reduce((s, r) => s + (r.pages?.length || 0), 0);
    console.log(`  ${p.structured ? '✓' : '·'} ${p.title}  key=${p.key} 页图 ${n} 张${p.hints ? ` 总分 ${p.hints.totalMarks}` : ''}`);
  }
  console.log('\n── 已结构化（写进 src/data/paperStructures.json）──');
  if (!structured.size) console.log('  （空）');
  for (const p of structured.values()) {
    console.log(`  ✓ ${p.title}  ${p.questions?.length ?? 0} 题 / ${p.markScheme?.length ?? 0} 给分点组 / 总分 ${p.totalMarks}`);
  }

  console.log('\n── 待处理（papers.json 里有、但还没结构化）──');
  const data = loadPapers();
  const done = new Set(structured.keys());
  const pending = [];
  for (const b of data.boards) {
    if (flags.board && b.id !== flags.board) continue;
    for (const s of b.subjects) {
      if (flags.subject && s.id !== flags.subject) continue;
      for (const u of s.units) {
        if (flags.unit && u.code !== flags.unit && u.base !== flags.unit) continue;
        for (const ss of u.sessions) {
          if (!ss.qp || done.has(ss.qp)) continue;
          pending.push(`${b.name} ${s.name} · ${u.label} · ${ss.y}-${String(ss.m).padStart(2, '0')}`);
        }
      }
    }
  }
  const scope = [flags.board, flags.subject, flags.unit].filter(Boolean).join('/');
  console.log(`  ${scope ? `范围 ${scope}：` : '全站：'}共 ${pending.length} 份`);
  const limit = flags.limit ? Number(flags.limit) : 20;
  for (const p of pending.slice(0, limit)) console.log(`  · ${p}`);
  if (pending.length > limit) console.log(`  … 另有 ${pending.length - limit} 份（用 --limit 调整显示条数）`);
}

// ── 入口 ───────────────────────────────────────────────────────────────────
const { cmd, flags } = parseArgs(process.argv.slice(2));
if (!cmd || cmd === 'help' || cmd === '--help') {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 40).join('\n'));
  process.exit(0);
}
if (cmd === 'plan') await cmdPlan(flags);
else if (cmd === 'merge') cmdMerge(flags);
else if (cmd === 'status') cmdStatus(flags);
else die(`未知命令：${cmd}（可用：plan / merge / status）`);
