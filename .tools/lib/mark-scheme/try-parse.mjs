#!/usr/bin/env node
/**
 * try-parse.mjs —— 拿几何 JSON 试跑共享纯函数，打印解析结果（调试用）。
 *
 * 用法：node try-parse.mjs <geom.json> [--kind ms|qp] [--blocks] [--max 40]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const argv = process.argv.slice(2);
const file = argv[0];
const kind = (argv.find((a) => a.startsWith('--kind=')) || '--kind=ms').slice(7);
const showBlocks = argv.includes('--blocks');
const maxArg = argv.find((a) => a.startsWith('--max='));
const max = maxArg ? Number(maxArg.slice(6)) : 40;

const esbuild = (await import('esbuild')).default;
const built = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/utils/paperMarkSchemeFormat.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  logLevel: 'silent'
});
const requireRepo = createRequire(path.join(ROOT, 'package.json'));
const implPath = path.join(ROOT, '.tmp-verify/ms-format.cjs');
fs.writeFileSync(implPath, built.outputFiles[0].text);
const impl = requireRepo(implPath);

const doc = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

if (kind === 'qp') {
  const det = impl.detectMarkSchemeFormat(doc);
  const fmt = det.format === 'unknown' ? (argv.includes('--aqa') ? 'aqa' : 'edexcel') : det.format;
  const qp = impl.parseQuestionPaper(doc, fmt);
  console.log('format=%s questions=%d totalMark=%d', qp.format, qp.questions.length, qp.totalMark);
  for (const q of qp.questions.slice(0, max)) {
    console.log(
      '  Q%s mark=%s parts=%d stem=%r',
      q.no, q.mark, q.parts.length, q.stem.slice(0, 90)
    );
    for (const p of q.parts) console.log('      %s mark=%s %r', p.label, p.mark, p.text.slice(0, 70));
  }
} else {
  const det = impl.detectMarkSchemeFormat(doc);
  console.log('detect:', det.format, JSON.stringify(det.evidence), det.reason);
  const parse = impl.parseMarkScheme(doc);
  console.log(
    'format=%s degraded=%s blocks=%d questions=%d points=%d totalMark=%d',
    parse.format, parse.degraded, parse.blocks.length,
    parse.questions.length, parse.pointCount, parse.totalMark
  );
  for (const d of parse.diagnostics) console.log('  diag:', d);
  for (const q of parse.questions.slice(0, max)) {
    console.log('  Q%s total=%s points=%d %s', q.no, q.totalMark, q.points.length,
      q.diagnostics.length ? JSON.stringify(q.diagnostics) : '');
    for (const p of q.points.slice(0, 8)) console.log('      %s(%s) %r', p.code, p.mark, String(p.text).slice(0, 70));
  }
  if (showBlocks) {
    console.log('--- blocks ---');
    for (const b of parse.blocks.slice(0, max)) {
      console.log(
        '  [%s] q=%s part=%s declared=%s points=%d %s',
        b.label, b.question, b.part, b.declaredTotal, b.points.length,
        b.diagnostics.length ? JSON.stringify(b.diagnostics) : ''
      );
    }
  }
}
