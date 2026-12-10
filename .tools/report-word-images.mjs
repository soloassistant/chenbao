#!/usr/bin/env node
/**
 * 词图清单 + 文件校验（2026-12-10）
 *
 * 做三件事：
 *  ① 断言 WORD_IMAGES 里登记的每张图**文件存在**、是 WebP、尺寸正好 720×405；
 *  ② 断言 24 个闭环词**每个都有图**（缺一张就红）；
 *  ③ 生成许可清单 docs/wordbooks/image-licenses.md（文档里的表由它产出，不手抄）。
 *
 * 用法: node .tools/report-word-images.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';
import { createRequire } from 'node:module';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, '.tools', '.cache-word-images.cjs');
const REPORT = path.join(ROOT, 'docs', 'wordbooks', 'image-licenses.md');

let mod;
try {
  await esbuild.build({
    stdin: { contents: "export * from './src/data/wordImages.ts';", resolveDir: ROOT, loader: 'ts', sourcefile: 'word-images-entry.ts' },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    outfile: OUT,
    logLevel: 'silent'
  });
  mod = createRequire(import.meta.url)(OUT);
} catch (e) {
  console.error('编译失败:', e.message);
  process.exit(2);
}

const { WORD_IMAGES } = mod;
const PACK = [
  'umbrella', 'bicycle', 'coffee', 'airport', 'hospital', 'library', 'kitchen', 'garden',
  'bridge', 'camera', 'mountain', 'river', 'doctor', 'teacher', 'train', 'ticket',
  'window', 'breakfast', 'market', 'museum', 'restaurant', 'luggage', 'laptop', 'passport'
];

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) {
    pass += 1;
    console.log(`PASS ${name}`);
  } else {
    fail += 1;
    console.log(`FAIL ${name} ${detail}`);
  }
};

ok('I1 闭环 24 词全部登记了图', PACK.every((w) => !!WORD_IMAGES[w]), PACK.filter((w) => !WORD_IMAGES[w]).join(','));
ok('I2 登记表里没有多余/拼错的词', Object.keys(WORD_IMAGES).every((k) => PACK.includes(k)), Object.keys(WORD_IMAGES).filter((k) => !PACK.includes(k)).join(','));

const rows = [];
for (const term of PACK) {
  const meta = WORD_IMAGES[term];
  const file = path.join(ROOT, 'src', meta.src);
  const exists = fs.existsSync(file);
  let dims = null;
  let isWebp = false;
  if (exists) {
    const buf = fs.readFileSync(file);
    isWebp = buf.slice(8, 12).toString('ascii') === 'WEBP';
    // VP8X / VP8 / VP8L 三种块头的宽高位置不同，这里按 VP8X 与 VP8 两种解析
    if (buf.slice(12, 16).toString('ascii') === 'VP8X') {
      dims = [1 + buf.readUIntLE(24, 3), 1 + buf.readUIntLE(27, 3)];
    } else if (buf.slice(12, 16).toString('ascii') === 'VP8 ') {
      dims = [buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff];
    }
  }
  ok(`I3 ${term} 文件存在且为 720×405 WebP`, exists && isWebp && dims && dims[0] === 720 && dims[1] === 405, JSON.stringify({ exists, isWebp, dims }));
  rows.push({ term, meta, exists, dims, bytes: exists ? fs.statSync(file).size : 0 });
}

const total = rows.reduce((n, r) => n + r.bytes, 0);
ok('I4 24 张图合计 < 1.2 MB（主包友好）', total < 1.2 * 1024 * 1024, `${(total / 1024).toFixed(0)} KB`);

const lines = [];
lines.push('# 词图来源与许可清单（2026-12-10）');
lines.push('');
lines.push('> 由 `node .tools/report-word-images.mjs` 从 `src/data/wordImages.ts` 生成，不手抄。');
lines.push('> 统一规格：720×405 WebP（卡片显示 360×203，按 2 倍出图），懒加载，加载失败走纯文字兜底。');
lines.push('');
lines.push('| 单词 | 来源 | 许可 | 作者 / 资产号 | 原始页 | 文件 | 大小 |');
lines.push('|---|---|---|---|---|---|---|');
for (const r of rows) {
  lines.push(
    `| ${r.term} | ${r.meta.source === 'pexels' ? 'Pexels' : 'AI 生成'} | ${r.meta.license} | ${r.meta.credit} | ${r.meta.url || '—'} | ${r.meta.src.split('/').pop()} | ${(r.bytes / 1024).toFixed(0)} KB |`
  );
}
lines.push('');
lines.push(`合计 24 张，${(total / 1024).toFixed(0)} KB。`);
lines.push('');
lines.push('## 许可说明');
lines.push('');
lines.push('- **Pexels License**：可免费用于商业与非商业用途，无需署名（我们仍然逐张署名）；不可转售原始照片、不可暗示 Pexels 背书。原文见 https://www.pexels.com/license/');
lines.push('- **AI 生成（5 张）**：本任务用 MiniMax 图像模型生成，无第三方素材；文件随仓库保存。生成额度用尽后改用 Pexels，未再调用生成接口。');
lines.push('- 未使用：搜索引擎图片、任何商业词书配图、词库自带图。');

fs.mkdirSync(path.dirname(REPORT), { recursive: true });
fs.writeFileSync(REPORT, `${lines.join('\n')}\n`, 'utf8');
console.log(`\n清单 → ${path.relative(ROOT, REPORT)}`);
console.log(`通过 ${pass} · 失败 ${fail} · 合计 ${(total / 1024).toFixed(0)} KB`);
process.exit(fail === 0 ? 0 : 1);
