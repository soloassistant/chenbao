/**
 * 远端变更到达时，当前页面该不该立刻重读（2026-11-05，SY-03）。
 *
 * 抽成纯函数是为了能跑断言（不需要 React / 真机）：`utils/syncRefresh.ts` 无任何运行时依赖，
 * 可以被门禁脚本直接打包调用。判定口径：
 *   · 本页不关心的 key → ignore（避免全站每次拉取后都重读）
 *   · 命中且用户正在编辑既有数据 → defer（storage 已更新，退出编辑后由页面自身/useDidShow 补上）
 *   · 命中且不在编辑 → refresh
 *
 * 注意 `editing` 指的是「正在编辑既有条目」，不是「输入框里有字」：
 * 新建输入态允许刷新，因为刷新只重读列表，不碰表单 state，输入内容不会丢。
 */
export type SyncRefreshDecision = 'refresh' | 'defer' | 'ignore';

/**
 * 某个变更键是否命中「订阅的键」。
 *
 * 2026-12-02：支持**通配前缀**（`'ledgerEntries*'` 命中 `ledgerEntries#2026-12`）。
 * 记账账本改成按月分片后，变化的是**动态键**（ledgerEntries#2026-12），
 * 而精确匹配根本列不全 ⇒ 另一台设备改了账目，本机页面不重读 ⇒ 用户看到旧数据。
 */
function matchesWatched(key: string, watched: readonly string[]): boolean {
  for (const w of watched) {
    if (!w) continue;
    if (w.endsWith('*')) {
      if (key.startsWith(w.slice(0, -1))) return true;
    } else if (w === key) return true;
  }
  return false;
}

export function decideSyncRefresh(input: {
  changed: readonly string[];
  watched: readonly string[];
  editing: boolean;
}): SyncRefreshDecision {
  if (!input.changed.some((k) => matchesWatched(k, input.watched))) return 'ignore';
  if (input.editing) return 'defer';
  return 'refresh';
}
