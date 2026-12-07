#!/usr/bin/env node
/**
 * verify-vault-import.mjs —— 数据保险箱导入回归（2026-12-07，P0-2）。
 *
 * 改前事故：导入入口是 PromptModal 的单行 Taro Input（默认 maxlength=140），
 * 真实备份 45 键 / ~3.4KB，一粘贴就截断；随后 JSON.parse 失败却被报成
 * 「不是有效的晨报备份」—— 唯一的恢复通道等于坏的。
 *
 * 本门禁守三件事：
 *   1. 3.4KB / 45 键的真实形状能完整读取（bytes + keyCount 可核对）；
 *   2. 失败分流：空 / JSON 语法错 / 版本不兼容 / 结构错 / 超限，不再一句「无效备份」；
 *   3. 导出 → 清空 → 导入 的纯链路往返，数据逐键一致。
 *
 * 用法：node .tools/verify-vault-import.mjs [--json]
 * 退出码：0 全绿；1 有断言失败；2 harness 自身出错。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert';
import esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const asJson = process.argv.includes('--json');
let pass = 0;
let fail = 0;
const out = (s) => process.stdout.write(s + '\n');

function check(name, cond, detail = '') {
  if (cond === true) {
    pass += 1;
    if (!asJson) out(`  PASS  ${name}${detail ? '  ' + detail : ''}`);
  } else {
    fail += 1;
    out(`  FAIL  ${name}${detail ? '  ' + detail : ''}`);
  }
}

async function loadTs(rel, names) {
  const file = path.join(ROOT, rel);
  const source = readFileSync(file, 'utf8');
  const tail = `\nglobalThis.__m = { ${names.map((n) => `${n}: (typeof ${n} !== 'undefined' ? ${n} : undefined)`).join(', ')} };\n`;
  const built = await esbuild.build({
    stdin: { contents: source + tail, resolveDir: path.dirname(file), sourcefile: path.basename(file), loader: 'ts' },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    logLevel: 'silent'
  });
  const sandbox = { console, JSON, Date, Math, Number, String, Array, Object, RegExp, Set, Map, Error, TypeError, Infinity, NaN, isFinite, isNaN };
  sandbox.globalThis = sandbox;
  sandbox.module = { exports: {} };
  sandbox.exports = sandbox.module.exports;
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: rel });
  return sandbox.__m || sandbox.module.exports;
}

const vault = await loadTs('src/utils/dataVault.ts', [
  'VAULT_APP', 'VAULT_VERSION', 'VAULT_MAX_BYTES', 'utf8Bytes', 'collectVault', 'validateVault',
  'pickVaultKeys', 'readVaultText', 'buildVaultFilename'
]);
const merge = await loadTs('src/utils/mergeItems.ts', ['planVaultImport']);

out(`\n── 读取分流：空 / JSON 错 / 结构错 / 超限 ──`);
check('V1 utf8Bytes 按码点计（晨报 = 6 字节）', vault.utf8Bytes('晨报') === 6, String(vault.utf8Bytes('晨报')));
check('V2 空串 → empty', vault.readVaultText('').kind === 'empty');
check('V3 纯空白 → empty', vault.readVaultText('  \n\t ').kind === 'empty');
{
  const r = vault.readVaultText('{not json');
  check('V4 坏 JSON → json-error（不是「不是晨报备份」）', r.kind === 'json-error', r.kind === 'json-error' ? r.detail : r.kind);
  check('V5 JSON 错带行/列定位', r.kind === 'json-error' && /第 \d+ 行第 \d+ 列/.test(r.detail), r.kind === 'json-error' ? r.detail : '');
}
{
  const r = vault.readVaultText(JSON.stringify({ app: 'someone-else', version: 1, exportedAt: new Date().toISOString(), keys: {} }));
  check('V6 别家 app → not-our-app', r.kind === 'schema-error' && r.error === 'not-our-app', r.kind === 'schema-error' ? `${r.error}/${r.detail}` : r.kind);
}
{
  const r = vault.readVaultText(JSON.stringify({ app: 'morning-brief', version: 2, exportedAt: new Date().toISOString(), keys: {} }));
  check('V7 版本 2 → version-unsupported（带实际版本号）',
    r.kind === 'schema-error' && r.error === 'version-unsupported' && r.detail === '2',
    r.kind === 'schema-error' ? `${r.error}/${r.detail}` : r.kind);
}
{
  const r = vault.readVaultText(JSON.stringify({ app: 'morning-brief', version: 1, exportedAt: 'not-a-date', keys: {} }));
  check('V8 导出时间非法 → bad-exportedAt', r.kind === 'schema-error' && r.error === 'bad-exportedAt');
}
{
  const r = vault.readVaultText(JSON.stringify({ app: 'morning-brief', version: 1, exportedAt: new Date().toISOString(), keys: [] }));
  check('V9 keys 不是对象 → bad-keys', r.kind === 'schema-error' && r.error === 'bad-keys');
}
{
  const r = vault.readVaultText('x'.repeat(vault.VAULT_MAX_BYTES + 1));
  check('V10 超过 2MB → too-large（不是 JSON 错）', r.kind === 'too-large', r.kind === 'too-large' ? `${r.bytes} bytes` : r.kind);
}

out(`\n── 真实备份形状：45 键 / > 3.4KB 能完整读取 ──`);
// 45 个键：4 个真实业务键 + 41 个填充键；值里放长文本，保证体量超过旧 140 字符上限一个数量级
const allowed = [
  'shoppingList', 'collectionStore', 'dailyPlanStore', 'user-city',
  ...Array.from({ length: 41 }, (_, i) => `key-${String(i + 1).padStart(2, '0')}`)
];
const entries = {
  shoppingList: [
    { id: 'shop_seed_1', name: '空气净化器滤芯', bought: false, prices: [{ platform: '京东', price: 199, at: 1796389408170 }], targetPrice: 180, createTime: 1795784608170 },
    { id: 'shop_seed_2', name: '咖啡豆 1kg', bought: false, prices: [], createTime: 1796216608170 }
  ],
  collectionStore: [
    { id: 'col_seed_1', title: '一份关于预算口径的说明', summary: '预算按签约额计，不含税。', tags: ['预算'], sourceType: 'message', createTime: '2026-12-06 09:00' },
    { id: 'col_seed_2', title: '装修报价对比', summary: '三家装修公司报价与增项说明。', tags: ['装修'], sourceType: 'message', createTime: '2026-12-05 09:00' }
  ],
  dailyPlanStore: {
    events: [
      { id: 'evt_seed_1', title: '与供应商对账', startTime: '2026-12-08 10:00', endTime: '2026-12-08 11:00', location: '线上', status: 'confirmed' },
      { id: 'evt_seed_2', title: '产品周会', startTime: '2026-12-09 14:00', endTime: '2026-12-09 15:00', status: 'confirmed' }
    ],
    todos: [
      { id: 'todo_seed_1', title: '续签域名', dueDate: '2026-12-08 18:00', status: 'confirmed' },
      { id: 'todo_seed_2', title: '报销十二月打车费', status: 'confirmed' }
    ],
    updatedAt: 1796648608170
  },
  'user-city': '北京'
};
for (let i = 1; i <= 41; i++) {
  entries[`key-${String(i).padStart(2, '0')}`] =
    i % 3 === 0
      ? `长文本 ${i}：` + '这是一段用于验证导入不被单行输入截断的内容。'.repeat(6)
      : i % 3 === 1
        ? { id: `obj-${i}`, value: `对象值 ${i}`, nested: { ok: true, list: [i, i + 1, i + 2] } }
        : [`数组-${i}`, { v: i }, `尾项-${i}`];
}
const collected = vault.collectVault(entries, new Date('2026-12-07T13:03:31.276Z'));
check('V11 collectVault 没有丢弃键', collected.dropped.length === 0 && Object.keys(collected.payload.keys).length === 45,
  `keys=${Object.keys(collected.payload.keys).length} dropped=${collected.dropped.length}`);
const backupJson = JSON.stringify(collected.payload, null, 2);
const backupBytes = vault.utf8Bytes(backupJson);
check('V12 备份体量 > 3.4KB（旧 140 字符上限必截断）', backupBytes > 3400, `${backupBytes} bytes`);
{
  const r = vault.readVaultText(backupJson);
  check('V13 完整备份 → ok', r.kind === 'ok', r.kind);
  check('V14 读到 45 个键', r.kind === 'ok' && r.keyCount === 45, r.kind === 'ok' ? String(r.keyCount) : '');
  check('V15 读到字节数与实际一致', r.kind === 'ok' && r.bytes === backupBytes, r.kind === 'ok' ? `${r.bytes}` : '');
  check('V16 导出时间可回显', r.kind === 'ok' && r.payload.exportedAt === '2026-12-07T13:03:31.276Z', r.kind === 'ok' ? r.payload.exportedAt : '');
}
{
  // 旧入口的真实后果：140 字符处被截断 → 必须是 json-error，不是「不是晨报备份」
  const truncated = backupJson.slice(0, 140);
  const r = vault.readVaultText(truncated);
  check('V17 截断到 140 字符 → json-error（明确是 JSON 不完整）', r.kind === 'json-error', r.kind);
  check('V18 同一份内容完整时 ok、截断后 json-error（唯一变量是长度）',
    vault.readVaultText(backupJson).kind === 'ok' && r.kind === 'json-error' && truncated !== backupJson,
    `full=${vault.readVaultText(backupJson).kind} truncated=${r.kind} len=${truncated.length}`);
}

out(`\n── 导出 → 清空 → 导入：纯链路往返，逐键一致 ──`);
{
  // 清空：模拟新机器 —— locals 为空、没有任何「未改动」记录
  const { accepted } = vault.pickVaultKeys(collected.payload.keys, allowed);
  check('V19 白名单接受全部 45 键', Object.keys(accepted).length === 45, String(Object.keys(accepted).length));
  const plan = merge.planVaultImport({ backup: accepted, locals: {}, untouched: () => true });
  check('V20 空本机 → 全部采用备份值', Object.keys(plan.values).length === 45, String(Object.keys(plan.values).length));
  const fakeStorage = {};
  let writeFailed = 0;
  for (const [k, v] of Object.entries(plan.values)) {
    try {
      fakeStorage[k] = JSON.parse(JSON.stringify(v));
    } catch {
      writeFailed += 1;
    }
  }
  check('V21 45 键全部写入（无失败）', writeFailed === 0 && Object.keys(fakeStorage).length === 45, `written=${Object.keys(fakeStorage).length}`);
  const expected = vault.collectVault(entries).payload.keys; // 与导出同一套 JSON 安全化
  try {
    assert.deepStrictEqual(Object.keys(fakeStorage).sort(), Object.keys(expected).sort());
    for (const k of Object.keys(expected)) assert.deepStrictEqual(fakeStorage[k], expected[k]);
    check('V22 往返后每个键的值与导出前一致', true, 'deepStrictEqual 45/45');
  } catch (err) {
    check('V22 往返后每个键的值与导出前一致', false, err.message);
  }
}

out(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
