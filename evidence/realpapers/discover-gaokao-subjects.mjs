/** 一次性：按年抓 GaokaoHub 卷库列表，抽出各科卷页链接，供矩阵填 paperUrl。 */
import fs from 'node:fs';
import { fetchText } from '../../.tools/lib/realpaper-extract.mjs';

const out = {};
const years = [];
for (let y = 2016; y <= 2026; y += 1) years.push(y);

async function getYear(y) {
  const url = `https://gaokaohub.com/exam/?year=${y}`;
  for (let i = 0; i < 4; i += 1) {
    const r = await fetchText(url);
    if (r.status === 200 && r.bytes > 100000) {
      const links = [...new Set([...r.text.matchAll(/href="(\/paper\/[^"]+)"/g)].map((m) => m[1]))]
        .filter((l) => !l.includes('-test'))
        .filter((l) => l.includes(String(y)));
      return { status: r.status, links };
    }
    await new Promise((res) => setTimeout(res, 5000 * (i + 1)));
  }
  return { status: 0, links: [] };
}

for (const y of years) {
  const { status, links } = await getYear(y);
  out[y] = { status, links };
  console.log(y, status, links.length, links.filter((l) => /chinese|math|english|physics|chemistry|biology/.test(l)).slice(0, 8).join(' '));
  await new Promise((r) => setTimeout(r, 2500));
}
fs.writeFileSync('evidence/realpapers/gaokao-year-links.json', JSON.stringify(out, null, 2), 'utf8');
console.log('written');
