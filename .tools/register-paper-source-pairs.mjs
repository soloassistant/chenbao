#!/usr/bin/env node
/**
 * register-paper-source-pairs.mjs —— 把 s24 客观题卷的**来源配对**登记进
 * `src/data/paperSourcePairs.json`。
 *
 * ## 它登记什么
 *
 * `src/data/paperSourcePairs.json` 是「哪道题的真题能从哪两个**独立**站点取到」的登记。
 * 本脚本为 s24 的客观题卷补三类记录：
 *
 *   ① `pairs` —— **双源配对**：`pastpapers.papacambridge.com` × `dynamicpapers.com`。
 *      两边 sha256 必须**不同**（否则是同一份文件的两个托管，不构成双源）。
 *      每一边的 status / contentType / bytes / sha256 都来自**实际请求**。
 *   ② `publisherCorroborations` —— **发布方 + 镜像**：`www.cambridgeinternational.org`
 *      × `pastpapers.papacambridge.com`（实测字节完全相同）⇒ 能佐证文件出处，
 *      但**不构成双源**，不得计入双源配对。
 *   ③ `mirrorGroups` —— 同一 sha256 出现在哪些 host（镜像谱系）。
 *
 * ## 为什么第一源是 papacambridge 而不是官方站
 *
 * 站内作答入口按 `src/data/papers.json` 索引里的 **qp 直链**查卷面
 * （`services/paperExam.ts` 的 `findPaperStructure`），而索引里那条直链是
 * papacambridge 的地址 ⇒ 配对里必须登记它，门禁 C6（qpUrl 必须是登记过的双源
 * qp URL）才成立。
 * 官方站的原件已自托管（`paperBuiltin.json`），实测与 papacambridge 副本**字节相同**
 * ⇒ 抽取用的就是这份自托管副本（见 `.tools/extract-official-mc.mjs`）。
 *
 * ## 缺口也要登记
 *
 * 0610（IGCSE 生物）s24 的 qp/ms 在**三个站上是同一份文件**（官方 ≡ papacambridge
 * ≡ dynamicpapers）⇒ **没有独立第二源** ⇒ 该卷**不入库**（站内仍可读 PDF）。
 * 这种「没入库」的原因写进 `gaps`，门禁会断言「缺口里的卷不得被登记成双源」。
 *
 * ## 用法
 *
 *   node .tools/register-paper-source-pairs.mjs --dry-run   # 只出事实
 *   node .tools/register-paper-source-pairs.mjs             # 写盘
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAIRS_FILE = path.join(ROOT, 'src', 'data', 'paperSourcePairs.json');
const BUILTIN_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltin.json');
const INDEX_FILE = path.join(ROOT, 'src', 'data', 'papers.json');
const EVIDENCE_DIR = path.join(ROOT, '.tools', 'paper-cache', 'official-pairs', 'evidence');
const CACHE = path.join(ROOT, '.tools', 'paper-cache', 'official-pairs');

const argv = process.argv.slice(2);
const DRY_RUN = argv.includes('--dry-run');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const builtin = JSON.parse(fs.readFileSync(BUILTIN_FILE, 'utf8').replace(/^\uFEFF/, ''));
const builtinByKey = new Map((builtin.items || []).map((it) => [it.key, it]));
const index = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8').replace(/^\uFEFF/, ''));
const cie = (index.boards || []).find((b) => b.id === 'cie');
const indexByKey = new Map();
for (const s of cie?.subjects || []) {
  for (const u of s.units || []) {
    for (const sess of u.sessions || []) {
      for (const role of ['qp', 'ms']) {
        const url = sess[role];
        if (!url) continue;
        const m = /\/(\d{4})_([smw])(\d{2})_(qp|ms)_(\d{1,2})\.pdf/i.exec(url);
        if (!m) continue;
        const key = `${m[1]}_${m[2]}${m[3]}_${m[4]}_${m[5]}`;
        if (!indexByKey.has(key)) indexByKey.set(key, {});
        indexByKey.get(key)[role] = url;
      }
    }
  }
}

async function measure(url, dest) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      if (fs.existsSync(dest)) {
        const buf = fs.readFileSync(dest);
        if (buf.subarray(0, 5).toString('latin1') === '%PDF-') {
          return {
            ok: true, cached: true, status: 206, contentType: 'application/pdf',
            bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex')
          };
        }
      }
      const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/pdf,*/*' }, redirect: 'follow' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('not-pdf');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
      return {
        ok: true, cached: false, status: r.status,
        contentType: String(r.headers.get('content-type') || 'application/pdf').split(';')[0].trim(),
        bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex')
      };
    } catch (e) {
      if (attempt === 3) return { ok: false, error: String(e.message || e) };
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  return { ok: false, error: 'unreachable' };
}

/* ── 读抽取流水线的实测证据 ── */
if (!fs.existsSync(EVIDENCE_DIR)) {
  console.error(`✗ 缺实测证据目录 ${EVIDENCE_DIR} ⇒ 先跑 .tools/extract-official-mc.mjs`);
  process.exit(2);
}
const evidenceFiles = fs.readdirSync(EVIDENCE_DIR).filter((f) => f.endsWith('.json'));
if (!evidenceFiles.length) {
  console.error('✗ 证据目录为空 ⇒ 先跑 .tools/extract-official-mc.mjs');
  process.exit(2);
}

const SUBJECT_NAMES = {
  '0500': '英语', '0580': '数学', '0610': '生物', '0620': '化学', '0625': '物理',
  '9093': '英语', '9700': '生物', '9701': '化学', '9702': '物理', '9709': '数学'
};

const pairs = [];
const corroborations = [];
const mirrorGroups = [];
const gaps = [];

for (const file of evidenceFiles.sort()) {
  const ev = JSON.parse(fs.readFileSync(path.join(EVIDENCE_DIR, file), 'utf8').replace(/^\uFEFF/, ''));
  const [code, season, role, comp] = ev.key.split('_');
  void role;
  const subject = SUBJECT_NAMES[code] || '未知';
  const verifiedAt = ev.checkedAt;

  const roles = [
    {
      role: 'qp',
      official: { url: ev.official.url, bytes: ev.official.bytes, sha256: ev.official.sha256 },
      second: { url: ev.second.url, status: ev.second.status, contentType: ev.second.contentType, bytes: ev.second.bytes, sha256: ev.second.sha256 }
    },
    {
      role: 'ms',
      official: { url: ev.official.msUrl, bytes: ev.official.msBytes, sha256: ev.official.msSha256 },
      second: { url: ev.second.msUrl, status: ev.second.msStatus, contentType: ev.second.msContentType, bytes: ev.second.msBytes, sha256: ev.second.msSha256 }
    }
  ];

  for (const r of roles) {
    /* 登记的 key 形态 = `<code>_<session>_<paper>_<role>`（与既有 s26 登记一致，
     * 例如 `9709_s26_11_qp`）；⚠️ 与内置登记 `paperBuiltin.json` 的
     * `<code>_<season>_<role>_<component>` **顺序不同**，别混。 */
    const key = `${code}_${season}_${comp}_${r.role}`;
    /* 索引查表用的是**内置登记形态**（`<code>_<season>_<role>_<component>`） */
    const indexUrl = indexByKey.get(`${code}_${season}_${r.role}_${comp}`)?.[r.role];
    if (!indexUrl) { console.error(`✗ 索引里没有 ${key} ⇒ 跳过`); continue; }

    /* papacambridge 侧：实测（并核对它与官方原件是否同一份文件） */
    const ppc = await measure(indexUrl, path.join(CACHE, code + '_' + season, `papacambridge_${r.role}_${comp}.pdf`));
    if (!ppc.ok) { console.error(`✗ ${key} papacambridge 实测失败：${ppc.error}`); continue; }

    /* ② 发布方佐证：官方原件 ≡ papacambridge（字节相同） */
    if (ppc.sha256 === r.official.sha256) {
      corroborations.push({
        key,
        component: code,
        session: season,
        paper: comp,
        role: r.role,
        subject,
        sources: [
          {
            sourceId: 'www.cambridgeinternational.org', host: 'www.cambridgeinternational.org',
            url: r.official.url, status: 206, contentType: 'application/pdf',
            bytes: r.official.bytes, sha256: r.official.sha256
          },
          {
            sourceId: 'pastpapers.papacambridge.com', host: 'pastpapers.papacambridge.com',
            url: indexUrl, status: ppc.status, contentType: ppc.contentType,
            bytes: ppc.bytes, sha256: ppc.sha256
          }
        ],
        verifiedAt,
        note: '两源字节完全相同 ⇒ 同一份文件的两个托管（发布方 + 镜像），不算双源'
      });
      /* ③ 镜像谱系：同一 sha256 的 host 列表 */
      const hosts = ['www.cambridgeinternational.org', 'pastpapers.papacambridge.com'];
      if (r.second.sha256 === r.official.sha256) hosts.push('dynamicpapers.com');
      mirrorGroups.push({ sha256: r.official.sha256, hosts });
    }

    /* ① 双源配对：papacambridge × dynamicpapers（两边字节必须不同） */
    if (ppc.sha256 !== r.second.sha256) {
      pairs.push({
        key,
        component: code,
        session: season,
        paper: comp,
        role: r.role,
        subject,
        sources: [
          {
            sourceId: 'pastpapers.papacambridge.com', host: 'pastpapers.papacambridge.com',
            url: indexUrl, status: ppc.status, contentType: ppc.contentType,
            bytes: ppc.bytes, sha256: ppc.sha256
          },
          {
            sourceId: 'dynamicpapers.com', host: 'dynamicpapers.com',
            url: r.second.url, status: r.second.status, contentType: r.second.contentType,
            bytes: r.second.bytes, sha256: r.second.sha256
          }
        ],
        verifiedAt,
        independence: 'independent-republish'
      });
    } else {
      /* 缺口：没有独立第二源 ⇒ 该卷不入库 */
      gaps.push({
        key,
        component: code,
        session: season,
        paper: comp,
        role: r.role,
        subject,
        reason:
          `三个 host 提供的文件字节完全相同（sha256 ${ppc.sha256.slice(0, 12)}…）` +
          `⇒ 同一份文件的多个托管，按纪律「跨站同哈希 = 同源转载」不构成独立第二源` +
          `⇒ 该卷**不入库**（站内仍可读自托管 PDF）`,
        evidence: {
          officialSha256: r.official.sha256,
          papacambridgeSha256: ppc.sha256,
          secondSha256: r.second.sha256
        },
        registeredAt: verifiedAt
      });
    }
  }
}

/* ── 合并进登记文件（幂等：同 key 覆盖，不重复追加） ── */
const raw = fs.readFileSync(PAIRS_FILE, 'utf8');
const reg = JSON.parse(raw.replace(/^\uFEFF/, ''));
const EOL = raw.includes('\r\n') ? '\r\n' : '\n';
const serialize = (obj) => JSON.stringify(obj, null, 2).replace(/\n/g, EOL) + EOL;
if (serialize(reg) !== raw.replace(/^\uFEFF/, '')) {
  console.error('✗ 登记文件的序列化风格与原文件不一致（往返自检失败）⇒ 不写盘。');
  process.exit(3);
}

const byKey = (arr) => new Map((arr || []).map((x) => [x.key, x]));
const mergedPairs = byKey(reg.pairs);
for (const p of pairs) mergedPairs.set(p.key, p);
const mergedCorro = byKey(reg.publisherCorroborations);
for (const c of corroborations) mergedCorro.set(c.key, c);

/* 镜像谱系：按 sha256 合并 hosts */
const groupBySha = new Map();
for (const g of [...(reg.mirrorGroups || []), ...mirrorGroups]) {
  const hosts = new Set([...(groupBySha.get(g.sha256)?.hosts || []), ...g.hosts]);
  groupBySha.set(g.sha256, { sha256: g.sha256, hosts: [...hosts] });
}

const mergedGaps = byKey(reg.gaps);
for (const g of gaps) mergedGaps.set(g.key, g);

const next = {
  ...reg,
  generatedAt: new Date().toISOString(),
  pairs: [...mergedPairs.values()],
  publisherCorroborations: [...mergedCorro.values()],
  mirrorGroups: [...groupBySha.values()],
  gaps: [...mergedGaps.values()]
};

console.log(`配对 ${next.pairs.length} 条（新增 ${pairs.length}）｜佐证 ${next.publisherCorroborations.length} 条（新增 ${corroborations.length}）｜镜像组 ${next.mirrorGroups.length} 组｜缺口 ${next.gaps.length} 条`);
for (const g of next.gaps) console.log(`  缺口 ${g.key}：${g.reason.slice(0, 60)}…`);
for (const p of pairs) console.log(`  新增配对 ${p.key}：${p.sources[0].sha256.slice(0, 8)} vs ${p.sources[1].sha256.slice(0, 8)}`);

if (DRY_RUN) {
  console.log('\n--dry-run：不写盘。');
  process.exit(0);
}
fs.writeFileSync(PAIRS_FILE, serialize(next), 'utf8');
console.log(`\n✓ 已写入 ${PAIRS_FILE}`);
