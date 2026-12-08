/**
 * 校验第二批新增的国际卷条目：页头必须含「卷号/试卷号」与年份，且 3 个样本题号都在题块里。
 * 不合格的条目直接从索引里删掉（它们本来就没通过准入，不该占着列表）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchText, htmlToText, extractByNumber } from '../../.tools/lib/realpaper-extract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(HERE, '../../src/data/realPaperIndex.json');
const data = JSON.parse(fs.readFileSync(DATA, 'utf8'));
const onlyNew = data.papers.filter((p) => /^(alevel|igcse)-\d{4}-\d{4}$/.test(p.id));

let bad = 0;
let ok = 0;
const queue = [...onlyNew];
async function worker() {
  while (queue.length) {
    const p = queue.shift();
    const m = /^(\d{4})\/(\d{1,2})/.exec(p.paperName || '');
    const code = m ? `${m[1]}/${m[2]}` : '';
    const r = await fetchText(p.sourceUrl);
    const text = htmlToText(r.text || '');
    const blocks = extractByNumber(r.text || '');
    const headerOk = code ? text.includes(code) && text.includes(String(p.year)) : false;
    const samplesOk = (p.verifiedBy || []).every((q) => blocks.has(Number(q)));
    if (r.status === 200 && headerOk && samplesOk) {
      ok += 1;
    } else {
      bad += 1;
      p.__drop = true;
      console.log(`DROP ${p.id} status=${r.status} header=${headerOk} samples=${samplesOk} q=${blocks.size}`);
    }
    await new Promise((res) => setTimeout(res, 400));
  }
}
await Promise.all(Array.from({ length: 6 }, () => worker()));
data.papers = data.papers.filter((p) => !p.__drop);
fs.writeFileSync(DATA, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
console.log(`\n保留 ${ok}，删除 ${bad}，总计 ${data.papers.length}`);
