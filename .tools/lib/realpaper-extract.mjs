/**
 * 真题索引：抓页 + 按题号切块（`.tools/check-realpaper-links.mjs` 与采证脚本共用）。
 *
 * 为什么必须「按题号切块」而不是整页搜字符串（2026-12-08 复核打回的原因）：
 *   整页 includes 只能证明「这句话出现在这页某处」——参考答案、解析、别年的题都可能让它命中。
 *   实测反例：某页只渲染了 11 个题块，sample 写第 23 题却照样「命中」；
 *   qCount=0 的页面也报 3/3。题号绑定后这两类假绿会当场变红。
 */

import http from 'node:http';
import https from 'node:https';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const TIMEOUT_MS = 25000;
const MAX_REDIRECTS = 5;

export function fetchText(url, redirects = 0) {
  return fetchImpl(url, redirects);
}

function fetchImpl(url, redirects) {
  if (redirects > MAX_REDIRECTS) {
    return Promise.resolve({ status: 0, finalUrl: url, bytes: 0, text: '', error: 'too many redirects' });
  }
  return new Promise((resolve) => {
    let req;
    try {
      const u = new URL(url);
      const mod = u.protocol === 'https:' ? https : http;
      req = mod.request(
        {
          protocol: u.protocol,
          hostname: u.hostname,
          port: u.port || undefined,
          path: `${u.pathname}${u.search}`,
          method: 'GET',
          headers: {
            'User-Agent': UA,
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Encoding': 'identity',
            Connection: 'close',
          },
        },
        (res) => {
          const status = res.statusCode || 0;
          if (status >= 300 && status < 400 && res.headers.location && redirects < MAX_REDIRECTS) {
            const next = new URL(res.headers.location, url).toString();
            res.resume();
            resolve(fetchImpl(next, redirects + 1));
            return;
          }
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const buf = Buffer.concat(chunks);
            resolve({
              status,
              finalUrl: url,
              bytes: buf.length,
              text: decodeBody(buf, String(res.headers['content-type'] || '')),
            });
          });
        }
      );
    } catch (err) {
      resolve({ status: 0, finalUrl: url, bytes: 0, text: '', error: String(err && err.message) });
      return;
    }
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error(`timeout ${TIMEOUT_MS}ms`)));
    req.on('error', (err) => resolve({ status: 0, finalUrl: url, bytes: 0, text: '', error: String(err && err.message) }));
    req.end();
  });
}

export function decodeBody(buf, contentType) {
  let charset = '';
  const m = /charset=["']?([\w-]+)/i.exec(contentType || '');
  if (m) charset = m[1];
  if (!charset) {
    const head = buf.subarray(0, 4096).toString('latin1');
    const m2 = /charset=["']?([\w-]+)/i.exec(head);
    if (m2) charset = m2[1];
  }
  charset = (charset || 'utf-8').toLowerCase();
  if (charset === 'gb2312' || charset === 'gbk') charset = 'gb18030';
  try {
    return new TextDecoder(charset).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

export function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

export function htmlToText(html) {
  let h = String(html || '');
  h = h.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  h = h.replace(/<style[\s\S]*?<\/style>/gi, ' ');
  h = h.replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  h = h.replace(/<!--[\s\S]*?-->/g, ' ');
  h = h.replace(/<br\s*\/?>/gi, '\n');
  h = h.replace(/<\/(p|div|li|h[1-6]|tr|section|article|td|dd|dt|blockquote|pre)>/gi, '\n');
  h = h.replace(/<[^>]+>/g, ' ');
  h = decodeEntities(h);
  h = h.replace(/[\u00a0\u3000]/g, ' ');
  h = h.replace(/[ \t\f\v]+/g, ' ');
  h = h.replace(/(\r?\n[ ]*){2,}/g, '\n');
  return h.trim();
}

/** 归一化：去空白与标点，用于「同一句」比对（两个站点排版/标点不同） */
export function norm(s) {
  return String(s)
    .replace(/[\s\u00a0\u3000]/g, '')
    .replace(/[，。、；：？！“”‘’（）【】《》〈〉…—－·,.;:?!"'()[\]{}<>/\\|`~@#$%^&*_+=]/g, '')
    .toLowerCase();
}

/**
 * 按题号切块：返回 Map<题号, 该题正文>。
 * 四类页面结构，命中一类即返回（少于 3 块视为没抽到，继续尝试下一类）：
 *   ① 卡片式（GaokaoHub 一类）：data-question-number + q-content
 *   ② 试卷文本页（Dynamic Papers 一类）：题号独占一段，取到下一个题号段
 *   ③ 组卷站：question-block 里的 q-tit 以「N.」开头
 *   ④ 兜底：按行首「N. / N、」切块
 */
export function extractByNumber(html) {
  const blocks = new Map();
  const put = (n, text) => {
    if (!Number.isFinite(n) || n < 1 || n > 60) return;
    if (!text || norm(text).length < 6) return;
    if (!blocks.has(n)) blocks.set(n, text);
  };

  if (/class="q-card/.test(html)) {
    for (const card of html.split(/class="q-card/).slice(1)) {
      const chunk = card.slice(0, 12000);
      const numM = /data-question-number="(\d{1,2})"/.exec(chunk);
      const contentM = /class="q-content"[^>]*>([\s\S]*?)<\/div>/.exec(chunk);
      if (!numM || !contentM) continue;
      put(Number(numM[1]), htmlToText(contentM[1]));
    }
    if (blocks.size >= 3) return blocks;
  }

  if (/dp-pv__text-in/.test(html)) {
    const body = html.split(/class="dp-pv__text-in"/)[1] || '';
    const paras = [...body.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((m) => htmlToText(m[1]));
    const marks = [];
    paras.forEach((p, i) => {
      // 老卷（2016–2018）的题号常与页码挤在同一段：`www.dynamicpapers.com\n2\n1`
      // → 取最后一行当候选题号；只认 1,2,3… 递增，页码不会误入。
      const lines = p.split('\n').map((x) => x.trim()).filter(Boolean);
      const last = lines[lines.length - 1] || '';
      const m = /^(?:Question\s*)?(\d{1,2})$/.exec(last);
      if (m) marks.push({ n: Number(m[1]), i });
    });
    const seq = [];
    let expect = 1;
    for (const mk of marks) {
      if (mk.n === expect) {
        seq.push(mk);
        expect += 1;
      }
    }
    for (let k = 0; k < seq.length; k++) {
      const start = seq[k].i + 1;
      const end = k + 1 < seq.length ? seq[k + 1].i : Math.min(paras.length, start + 14);
      put(seq[k].n, paras.slice(start, end).join(' '));
    }
    if (blocks.size >= 3) return blocks;
  }

  if (/class="question-block/.test(html)) {
    for (const blk of html.split(/class="question-block/).slice(1)) {
      const titM = /class="q-tit[^"]*"[^>]*>([\s\S]*?)<\/(?:div|p)>/.exec(blk);
      if (!titM) continue;
      const t = htmlToText(titM[1]);
      const m = /^(\d{1,2})[.．、]\s*(.+)$/.exec(t);
      if (m) put(Number(m[1]), m[2]);
    }
    if (blocks.size >= 3) return blocks;
  }

  // 兜底：行首题号切块
  const lines = htmlToText(html).split('\n');
  let curN = 0;
  let buf = [];
  const flush = () => {
    if (curN) put(curN, buf.join(' '));
    buf = [];
  };
  for (const raw of lines) {
    const s = raw.trim();
    const m = /^(?:第\s*)?(\d{1,2})\s*[.．、]\s*(.*)$/.exec(s);
    if (m) {
      flush();
      curN = Number(m[1]);
      buf = [m[2]];
    } else if (curN) {
      buf.push(s);
    }
  }
  flush();
  return blocks;
}

/**
 * 题号绑定 + 题干比对。返回每条样本的命中明细。
 * 判据：页面里必须有第 q 题的块，且该块**自身**包含题干开头 20 字。
 */
export function checkSamples(samples, blocks) {
  return (samples || []).map((s) => {
    const q = Number(s.q);
    const block = blocks.get(q);
    if (!block) return { q: String(s.q), head: s.head, found: false, reason: 'no-question-block' };
    const found = norm(block).includes(norm(s.head));
    return { q: String(s.q), head: s.head, found, reason: found ? 'ok' : 'stem-not-in-block' };
  });
}

/** 双源比对：备用页里「同题号块」是否含同一句题干 */
export function crossSourceHits(samples, backupBlocks) {
  let n = 0;
  for (const s of samples || []) {
    const block = backupBlocks.get(Number(s.q));
    if (block && norm(block).includes(norm(s.head))) n += 1;
  }
  return n;
}

/** 能进正常列表的判据（页面 `isListed` 与报告统计共用同一口径） */
export function listedByData(p) {
  if (p.verified === '失效' || p.httpStatus === 0 || p.httpStatus >= 400) return false;
  if (!p.spotCheck || p.spotCheck.result !== 'pass') return false;
  return p.verified === '双源' || p.verified === '单源' || p.verified === '部分双源';
}

/* ------------------------------------------------------------------ MS 侧 */

/** 4-gram 集合（归一化后）：判断「答案块」与「题面块」有没有词面重合 */
export function grams(s, n = 4) {
  const x = norm(s);
  const out = new Set();
  for (let i = 0; i + n <= x.length; i += 1) out.add(x.slice(i, i + n));
  return out;
}

export function gramOverlap(a, b) {
  let n = 0;
  for (const g of a) if (b.has(g)) n += 1;
  return n;
}

/**
 * Dynamic Papers 的 MS 页：按题号切块。
 *   · A-Level 数学页眉带 `Question 3`（有时写作 `Question / 3`）；
 *   · IGCSE 物理答案表用 `1(a)` 这种「题号(小问)」独占一段。
 * 只认 1,2,3… 递增序列，同一题的小问并进该题块。
 */
export function extractDpMsBlocks(html) {
  const block = (html.split('class="dp-pv__text-in"')[1] || '').slice(0, 500000);
  const paras = [...block.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((m) => htmlToText(m[1]));
  const map = new Map();
  const cands = [];
  paras.forEach((p, i) => {
    const t = p.replace(/\s+/g, ' ').trim();
    let m = /Question[\s/]*(\d{1,2})/i.exec(t);
    if (!m) m = /^(\d{1,2})(?:\([a-z]\))?$/.exec(t);
    if (m) cands.push({ n: Number(m[1]), i });
  });
  let expect = 1;
  let cur = null;
  for (const c of cands) {
    if (c.n === expect) {
      if (cur) map.set(cur.n, paras.slice(cur.i, c.i).join(' '));
      cur = { n: c.n, i: c.i };
      expect += 1;
    }
  }
  if (cur) map.set(cur.n, paras.slice(cur.i, Math.min(paras.length, cur.i + 60)).join(' '));
  return map;
}

/** 中考页内答案：按行首题号切段，段里取 `【答案】…` 那一段 */
export function extractInlineAnswerBlocks(html) {
  const text = htmlToText(html);
  const map = new Map();
  const re = /(?:^|\n)\s*(\d{1,2})\s*[.．、]\s*/g;
  const hits = [];
  let m;
  while ((m = re.exec(text))) hits.push({ n: Number(m[1]), i: m.index });
  for (let k = 0; k < hits.length; k += 1) {
    const seg = text.slice(hits[k].i, k + 1 < hits.length ? hits[k + 1].i : hits[k].i + 3000);
    const ansIdx = seg.indexOf('【答案】');
    if (ansIdx < 0) continue;
    if (!map.has(hits[k].n)) map.set(hits[k].n, seg.slice(ansIdx, ansIdx + 600));
  }
  return map;
}

/**
 * MS 对应核验：用条目已有的 3 个题号，去 MS 块里找同题号的答案/给分点。
 * 判据只看题号级证据：
 *   · MS 里没有该题块 → mismatch；
 *   · 有块且与纸面题块有 4-gram 重合、或块里带 M1/A1/B1 这类给分标记 → matched；
 *   · 有块但都没重合 → partial。
 */
export function checkMsSamples(samples, paperBlocks, msBlocks, kind) {
  return (samples || []).map((s) => {
    const q = Number(s.q);
    const ms = msBlocks.get(q);
    const paper = paperBlocks.get(q) || s.head || '';
    const paperExcerpt = norm(paper).slice(0, 40);
    if (!ms) return { q: s.q, paperExcerpt, msExcerpt: '', result: 'mismatch' };
    const msExcerpt = norm(ms).slice(0, 40);
    // 第三方「同页答案」：答案本身不会复述题干，判据改成「该题块里有明确答案标记」
    if (kind === 'third-party-answer' || kind === 'same-page-answer') {
      const hasAnswer = /【答案】|答案[:：]|参考答案/.test(ms);
      return { q: s.q, paperExcerpt, msExcerpt, result: hasAnswer ? 'matched' : 'partial' };
    }
    const ov = gramOverlap(grams(paper), grams(ms));
    const hasMark = /\b[ABM]\d\b|M1|A1|B1/.test(ms);
    return { q: s.q, paperExcerpt, msExcerpt, result: ov >= 1 || hasMark ? 'matched' : 'partial' };
  });
}

/** 3 题汇总：≥2 matched → matched；有 matched 或 partial → partial；全 mismatch → mismatch */
export function summarizeMsMatch(rows) {
  const matched = (rows || []).filter((r) => r.result === 'matched').length;
  const partial = (rows || []).filter((r) => r.result === 'partial').length;
  if (matched >= 2) return 'matched';
  if (matched === 1 || partial >= 1) return 'partial';
  return 'mismatch';
}
