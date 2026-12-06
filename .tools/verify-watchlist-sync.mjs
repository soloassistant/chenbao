/**
 * 自选股同步防回归（2026-11-03）。
 *
 * 背景：`cloud-sync-meta/confirm` 曾全局共享，换账号后远端较新的空数组
 * 会静默覆盖本地 watchlist，再由本机回推空数组，导致「自选股突然没了」。
 *
 * 这是静态不变量检查（不依赖浏览器/云环境）：一旦有人删掉下面任何一条保护，
 * 脚本立刻失败。真正的端到端验证仍需在 H5 上切换两个账号执行。
 */
import fs from 'node:fs';

const root = new URL('..', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8');

const sync = read('src/services/cloudSync.ts');
// 2026-12-06：A-01 把自选股从晨报下沉到 pages/trade（58544d8 只删未落）。
// 下述 4 条交互断言随之从晨报页改指向交易页；判据含义不变：
// 「自选列表能在云端恢复后重读、删除按钮可稳定选中、删一条会退出管理态」。
const trade = read('src/pages/trade/index.tsx');

const checks = [
  ['meta/confirm 按 owner 隔离', /ownerKey\(META_KEY\)/.test(sync) && /ownerKey\(CONFIRM_KEY\)/.test(sync)],
  ['迁移前备份旧全局元数据', /\$\{base\}-backup-\$\{next\}/.test(sync)],
  ['登录态变化时绑定 owner', /setSyncOwner\(session\?\.user\?\.id\)/.test(sync)],
  ['空数组不上推', /Array\.isArray\(v\) && v\.length === 0/.test(sync)],
  ['远端空数组不覆盖本地非空', /row\.value\.length === 0 && Array\.isArray\(localValue\)/.test(sync)],
  ['交易页等待云端恢复后再读自选', /cloudSyncReady\(\)/.test(trade) && /getWatchlist\(\)/.test(trade)],
  ['交易页 useDidShow 重读自选', /useDidShow[\s\S]{0,240}loadWatchlist/.test(trade)],
  // 2026-11-04：Taro 的 Text 不透传未知 props（与 tabIndex 同族），data-testid 在真实 DOM 里不落地。
  // 自动化改用稳定 className；这条断言防有人「顺手改回 data-testid」把选择器再次变成死选择器。
  ['删除按钮用稳定 className（勿回退 data-testid）', /className='watch-remove-btn'/.test(trade) && !/data-testid='watchlist-remove'/.test(trade)],
  // 交互事实：✕ 只在「管理」编辑态出现，删一条后自动退出编辑态。
  ['删除后自动退出管理态', /const handleRemoveWatch = [\s\S]{0,400}setWlOpen\(false\)/.test(trade)]
];

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed += 1;
}
if (failed > 0) {
  console.error(`\n[watchlist-sync] ${failed} 项保护缺失，疑似回退。`);
  process.exit(1);
}
console.log('\n[watchlist-sync] 全部通过。');
