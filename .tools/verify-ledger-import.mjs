/**
 * 验证「记账导入管线」（2026-11-27）。
 *
 * 为什么导入要有门禁：导入是**最容易静默算错账**的一段（日期口径、金额正负、分类方向、
 * 去重、脏数据）。静态断言证明不了「导出的文件能被自己导回来」，所以这里**真跑**：
 *   A. 纯逻辑（utils/ledgerImport.ts + utils/ledgerExport.ts）：编译后真调一遍；
 *      关键往返 = **本机导出的 JSON/CSV 能被自己导回来**（导出→导入闭环）。
 *   B. 接线：页面有「导入」入口、路由已注册、授权记录是设备级（不进云同步）。
 *
 * 运行：node .tools/verify-ledger-import.mjs
 * 退出码 0 = 全 PASS；1 = 有 FAIL。
 */
import * as esbuild from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HERE = path.join(REPO, '.tools');
const entry = path.join(HERE, 'verify-ledger-import-entry.ts');

const cases = [];
const t = (name, ok, detail) => cases.push({ name, ok: ok === true, detail });
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');

let d = null;
try {
  const built = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: 'iife',
    write: false,
    alias: {
      // ⚠️ 顺序有意义：esbuild 的 alias 是「先匹配先用」，
      //    '@/utils/ledgerImport' 会把子路径 '@/utils/ledgerImport/decode' 也替换掉
      //    （变成 src/utils/ledgerImport.ts/decode）⇒ 更具体的必须排在前面。
      '@/utils/ledgerImport/decode': path.join(REPO, 'src/utils/ledgerImport/decode.ts'),
      '@/utils/ledgerImport/xlsx': path.join(REPO, 'src/utils/ledgerImport/xlsx.ts'),
      '@/utils/ledgerImport': path.join(REPO, 'src/utils/ledgerImport.ts'),
      '@/utils/ledgerExport': path.join(REPO, 'src/utils/ledgerExport.ts')
    },
    logLevel: 'silent'
  });
  const logs = [];
  const sandbox = {
    console: { log: (...a) => logs.push(a.join(' ')) },
    process: { env: {} },
    // xlsx 读取要用 TextDecoder（vm 沙箱里没有 JS 内建 ⇒ 要显式注入）
    TextDecoder,
    TextEncoder,
    Uint8Array,
    ArrayBuffer,
    Date,
    Math,
    JSON
  };
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'entry.iife.js' });
  d = JSON.parse(logs.join('\n'));
} catch (err) {
  t('编译求值 ledgerImport', false, String(err));
}

if (d) {
  // 归一化
  t('日期：2026/1/5 ⇒ 2026-01-05', d.dateSlash === '2026-01-05', String(d.dateSlash));
  t('日期：2026年1月5日 ⇒ 2026-01-05', d.dateCn === '2026-01-05', String(d.dateCn));
  t('日期：2026-02-30（不存在）⇒ null', d.dateBad === null, String(d.dateBad));
  t('日期：非日期文本 ⇒ null', d.dateGarbage === null, String(d.dateGarbage));
  t('金额：¥12.30 ⇒ 12.3', d.amountYuan === 12.3, String(d.amountYuan));
  t('金额：1,234.50 ⇒ 1234.5', d.amountComma === 1234.5, String(d.amountComma));
  t('金额：-45 ⇒ -45（符号保留，方向另判）', d.amountNeg === -45, String(d.amountNeg));
  t('金额：非数字 ⇒ null', d.amountBad === null, String(d.amountBad));
  t('金额：0 ⇒ null（0 元不是一笔账）', d.amountZero === null, String(d.amountZero));

  // 分类解析：方向必须一致
  t('分类：餐饮(支出) ⇒ cat_food', d.catMatched === 'cat_food', String(d.catMatched));
  t('分类：本机没有的「医疗」⇒ 兜底 cat_other_exp', d.catUnknown === 'cat_other_exp', String(d.catUnknown));
  t('分类：工资用在**支出**方向 ⇒ 不匹配收入类（落兜底）', d.catWrongKind === 'cat_other_exp', String(d.catWrongKind));
  t('分类：工资用在收入方向 ⇒ cat_salary', d.catIncome === 'cat_salary', String(d.catIncome));

  // 格式识别
  t('格式：导出 JSON ⇒ app-json', d.fmtJson === 'app-json', String(d.fmtJson));
  t('格式：导出 CSV ⇒ app-csv', d.fmtAppCsv === 'app-csv', String(d.fmtAppCsv));
  t('格式：通用账单 CSV ⇒ bill-csv', d.fmtBillCsv === 'bill-csv', String(d.fmtBillCsv));
  t('格式：无关文本 ⇒ unknown', d.fmtGarbage === 'unknown', String(d.fmtGarbage));

  // 往返（本机导出 → 自己导回来）
  t('往返：导出 JSON → 导入，条目数一致', d.roundTripJson.count === 2, JSON.stringify(d.roundTripJson));
  t('往返：金额与分类原样回来',
    d.roundTripJson.summary === '2026-11-20|expense|12.5|cat_food;2026-11-21|income|8000|cat_salary',
    JSON.stringify(d.roundTripJson));
  t('往返：导出 JSON 不产生拒收', d.roundTripJson.rejected === 0, String(d.roundTripJson.rejected));
  t('往返：导出 CSV → 导入，条目数一致', d.roundTripCsv.count === 2, JSON.stringify(d.roundTripCsv));
  t('往返：CSV 往返金额一致', d.roundTripCsv.amounts === '12.5,8000', String(d.roundTripCsv.amounts));
  t('往返：CSV 往返方向一致', d.roundTripCsv.kinds === 'expense,income', String(d.roundTripCsv.kinds));
  t('往返：CSV 往返不产生拒收', d.roundTripCsv.rejected === 0, String(d.roundTripCsv.rejected));

  // 通用账单
  t('账单：3 行解析出 3 条', d.bill.count === 3, JSON.stringify(d.bill));
  t('账单：不产生拒收', d.bill.rejected === 0, String(d.bill.rejected));
  t('账单：方向按「收/支」列（支出,收入,支出）', d.bill.kinds === 'expense,income,expense', String(d.bill.kinds));
  t('账单：本机没有的分类被回报（医疗）', d.bill.unknown === '医疗', String(d.bill.unknown));
  t('账单：分类落到兜底/已有分类', d.bill.cats === 'cat_food,cat_salary,cat_other_exp', String(d.bill.cats));
  t('账单：日期归一（三种写法都认）', d.bill.dates === '2026-11-20,2026-11-21,2026-11-22', String(d.bill.dates));

  // 去重
  t('去重：与本机已有 + 批内重复都跳过', d.dedupe.count === 1 && d.dedupe.duplicates === 2, JSON.stringify(d.dedupe));

  // 拒收分层
  t('拒收：列数不一致 ⇒ structure', d.rejectStructure.count === 1 && d.rejectStructure.reason === 'structure', JSON.stringify(d.rejectStructure));
  t('拒收：日期认不出 ⇒ semantic', d.rejectSemantic.count === 1 && d.rejectSemantic.reason === 'semantic', JSON.stringify(d.rejectSemantic));
  t('拒收：整份文件认不出 ⇒ batch', d.rejectBatch.count === 1 && d.rejectBatch.reason === 'batch', JSON.stringify(d.rejectBatch));

  // 编码判定（支付宝账单是 GBK —— 按 UTF-8 硬读会整批拒收）
  t('编码：非 UTF-8 字节 ⇒ 走 GBK 分支', d.gbk.encoding === 'gbk' && d.gbk.ok === true, JSON.stringify(d.gbk));
  t('编码：先试 UTF-8 再试 GBK', d.gbk.tried === 'utf-8>gbk', String(d.gbk.tried));
  t('编码：环境不支持 GBK ⇒ 如实判失败（不给乱码）', d.gbkUnsupported.ok === false && d.gbkUnsupported.encoding === 'unknown', JSON.stringify(d.gbkUnsupported));
  t('编码：乱码特征可识别', d.mojibake === true, String(d.mojibake));

  // xlsx（微信账单）
  t('xlsx：zip 容器识别', d.xlsx.isZip === true, String(d.xlsx.isZip));
  t('xlsx：读出全部行', d.xlsx.rowCount === 7, String(d.xlsx.rowCount));
  t('xlsx：表头行自动定位（微信账单前面有 4 行说明）', d.xlsx.headerIdx === 4, String(d.xlsx.headerIdx));
  t('xlsx：格式判为 bill-xlsx', d.xlsx.format === 'bill-xlsx', String(d.xlsx.format));
  t('xlsx：解析出 2 条且不拒收', d.xlsx.count === 2 && d.xlsx.rejected === 0, JSON.stringify(d.xlsx));
  t('xlsx：金额与方向正确', d.xlsx.firstAmount === 12.5 && d.xlsx.firstKind === 'expense' && d.xlsx.secondKind === 'income', JSON.stringify(d.xlsx));
  t('xlsx：交易单号被保留（首选去重键）', d.xlsx.firstExternalId === '4200001234567890', String(d.xlsx.firstExternalId));

  // 交易单号去重
  t('去重：同一天同额但交易单号不同 ⇒ 两条都留', d.extIdDedupe.count === 2 && d.extIdDedupe.duplicates === 0, JSON.stringify(d.extIdDedupe));
  t('去重：交易单号相同 ⇒ 跳过一条', d.extIdSame.count === 1 && d.extIdSame.duplicates === 1, JSON.stringify(d.extIdSame));
  t('Excel 日期序列号可转日期', d.excelSerial === '2025-11-27' || /^\d{4}-\d{2}-\d{2}$/.test(String(d.excelSerial)), String(d.excelSerial));

  /* ---------------- 2026-12-10：真实账单形状 ---------------- */
  // 银行流水：没有单一「金额」列，收入/支出分两列；日期取「交易日」（不是只含时刻的「交易时间」）
  t('银行流水：收入/支出分列 ⇒ 3 条全部导入且不拒收',
    d.bankSplit.count === 3 && d.bankSplit.rejected === 0 && d.bankSplit.skipped === 0, JSON.stringify(d.bankSplit));
  t('银行流水：方向按「哪一列有值」定，不是靠猜符号',
    d.bankSplit.kinds === 'expense|income|expense' && d.bankSplit.inferred === 0, JSON.stringify(d.bankSplit));
  t('银行流水：日期取「交易日」（表里另有一列只含时刻的「交易时间」）',
    d.bankSplit.dates === '2026-11-02|2026-11-10|2026-11-12', String(d.bankSplit.dates));
  t('银行流水：金额取分列那一格（不把「余额」当金额）',
    d.bankSplit.amounts === '12.5|8000|1500', String(d.bankSplit.amounts));
  t('银行流水：备注列（交易备注）被认出来',
    d.bankSplit.notes === '早餐|11月工资|房租', String(d.bankSplit.notes));
  t('分列金额与「收/支」列矛盾 ⇒ 拒收并说明（不猜哪边对）',
    d.bankContradiction.count === 0 && d.bankContradiction.rejected === 1 && /矛盾/.test(d.bankContradiction.detail),
    JSON.stringify(d.bankContradiction));
  // 微信账单：收/支 是「/」，交易类型是零钱提现 ⇒ 跳过（不计收支），不是「方向认不出」的报错
  t('微信账单：收/支「/」+ 零钱提现 ⇒ 跳过而不是拒收',
    d.wechatPlaceholder.count === 1 && d.wechatPlaceholder.rejected === 0 && d.wechatPlaceholder.skipped === 1,
    JSON.stringify(d.wechatPlaceholder));
  t('微信账单：备注取「对方 · 商品」，不取占位符「/」',
    d.wechatPlaceholder.note === '全家便利店 · 早餐' && d.wechatPlaceholder.amount === 9.5, String(d.wechatPlaceholder.note));
  t('微信账单：收/支「/」但交易类型看不出转账类 ⇒ 拒收并说清',
    d.wechatSlashUnknown.count === 0 && d.wechatSlashUnknown.rejected === 1 && /未导入/.test(d.wechatSlashUnknown.detail),
    JSON.stringify(d.wechatSlashUnknown));
  // 支付宝：前置 4 行说明 + 末尾分隔线（旧版把分隔线报成「列数与表头不一致」）
  t('支付宝账单：前置说明行之后的表头能被找到，格式判为 bill-csv',
    d.alipayShape.format === 'bill-csv' && d.alipayShape.count === 1, JSON.stringify(d.alipayShape));
  t('支付宝账单：末尾分隔线归入「非数据行」，不算拒收',
    d.alipayShape.rejected === 0 && d.alipayShape.skipped === 2 && /非数据行/.test(d.alipayShape.skippedDetail),
    JSON.stringify(d.alipayShape));
  t('支付宝账单：备注「对方 · 商品」且交易号被保留',
    d.alipayShape.note === '老王早餐铺 · 豆浆油条' && d.alipayShape.extId === '2026110110000000000001',
    JSON.stringify(d.alipayShape));
  t('银行流水重复导入：没有交易号也靠「日期+方向+金额+分类+备注」去重',
    d.bankReimport.first === 2 && d.bankReimport.again === 0 && d.bankReimport.duplicates === 2,
    JSON.stringify(d.bankReimport));
}

// ---- B. 接线（读源码）----
const pageSrc = read('src/pages/ledgerImport/index.tsx');
t('导入页路由已注册', read('src/app.config.ts').includes("'pages/ledgerImport/index'"), 'app.config');
t('记账页有导入入口', read('src/pages/ledger/index.tsx').includes('/pages/ledgerImport/index'), 'ledger page');
t('导入页先预览再写入（确认前不写账）',
  pageSrc.includes('kind: \'confirm\'') && pageSrc.includes('apiLedgerAdd') && /preview[\s\S]*?setPhase\(\{ kind: 'confirm'/.test(pageSrc), 'phase machine');
t('导入页支持选文件与粘贴两条路', pageSrc.includes('chooseMessageFile') && pageSrc.includes('createElement') && pageSrc.includes('Textarea'), 'pick file');
/**
 * ★ 2026-12-10：删掉「数据来源授权」区块后，这条接线断言改成**反向**的：
 *   页面上不许再出现「授权 / 撤回 / 数据来源」这类承诺 —— 那条通道对个人开发者不存在
 *   （支付宝/微信支付/银行的账单接口只对商户开放），点了按钮只是写一条本地记录，
 *   却会弹「已授权」。所以现在守的是「不许再长回来」。
 */
t('导入页不再承诺「授权」（那条通道对个人不存在）',
  !pageSrc.includes('ledgerAuth') && !pageSrc.includes('grantLedgerSource') &&
    !pageSrc.includes('ledgerImport.grant') && !pageSrc.includes('ledgerImport.sourceTitle') &&
    !fs.existsSync(path.join(REPO, 'src/utils/ledgerAuth.ts')), 'no fake authorization');
t('导入页如实说明文件从哪导出（支付宝/微信/银行 + 不会替你登录）',
  pageSrc.includes('ledgerImport.guideAlipay') && pageSrc.includes('ledgerImport.guideWechat') &&
    pageSrc.includes('ledgerImport.guideBank') && pageSrc.includes('ledgerImport.guideNoAuth'), 'export guide');
// 2026-11-27：真实账单文件必须走**字节**（xlsx 是 zip、支付宝是 GBK）⇒ 只读字符串一定导不进来。
t('导入页读的是字节（支持 xlsx / GBK），不是只读字符串',
  pageSrc.includes('arrayBuffer') && pageSrc.includes('.xlsx') && pageSrc.includes('Uint8Array'), 'bytes path');
/**
 * ★ 2026-12-10 返工补的回归点：**同一份文件再选一次必须能再读**。
 *
 * 为什么要有这条：这个能力完全依赖「每次点选择文件都新建一个 <input>」——
 *   浏览器对同一个 file input **不会**在两次选同一文件时都触发 change（值没变）。
 *   一旦有人为了「省事」把 input 缓存起来复用（或复用后不清 value），
 *   用户第二次选同一份账单就会被读成空内容。它不是假设：本轮 E2E 的第二轮
 *   就是因为测试钩子留下了旧的 input 而命中了旧节点，`preview` 解析空字符串 ⇒
 *   报「第 0 行 · 找不到账单表头」，而**看起来像**「去重成功」。
 * 静态断言只能守住「创建方式」，真正的行为验证在 E2E（.tmp-verify/ledger-bill）。
 */
t('选文件入口每次点击都新建 <input>（重选同一份文件仍能触发 change）',
  /const input = document\.createElement\('input'\)/.test(pageSrc) &&
    pageSrc.includes('input.onchange = () =>') &&
    pageSrc.includes('input.click()') &&
    // 不能复用同一个 input 再清 value（那是"看起来一样、行为不同"的写法）
    !/reuseInput|fileInputRef/.test(pageSrc),
  'fresh input per click');
t('解析入口同时接受字符串与字节',
  read('src/utils/ledgerImport.ts').includes('input: string | Uint8Array'), 'parse input');
t('GBK / xlsx 判定有独立模块且被门禁覆盖',
  read('src/utils/ledgerImport/decode.ts').includes('gbk') && read('src/utils/ledgerImport/xlsx.ts').includes('parseXlsxRows'), 'modules');

const failed = cases.filter((c) => !c.ok);
for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok || !c.detail ? '' : '  |  ' + c.detail}`);
console.log(`\n_RESULT pass=${cases.length - failed.length} fail=${failed.length}`);
process.exit(failed.length ? 1 : 0);
