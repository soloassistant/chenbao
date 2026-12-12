// 变异用例：记账页面接线约定（harness: .tools/verify-ledger-pages.mjs）
// 守的是「调用方式」约定：页面不许绕过统一读侧、不许给内置分类渲染删除入口。
export default [
  {
    label: '报告页改回直读 storage 取记账（绕过统一读侧 ⇒ 拿到墓碑/脏数据）',
    file: 'src/pages/report/index.tsx',
    from: '      const entries = await apiLedgerEntries();',
    to: "      const entries = (Taro.getStorageSync('ledgerEntries') || []) as any;",
    cmd: 'node .tools/verify-ledger-pages.mjs'
  },
  {
    label: '记账页去掉内置分类判断（给必然失败的删除入口渲染按钮）',
    file: 'src/pages/ledger/index.tsx',
    from: '                      {apiLedgerIsBuiltinCategory(c.id) ? null : (',
    to: '                      {(() => true)() ? null : (',
    cmd: 'node .tools/verify-ledger-pages.mjs'
  },
  {
    label: 'api 门面把内置判定写死成 false（不再转发数据层）',
    file: 'src/services/api.ts',
    from: '  return ledgerIsBuiltinCategory(id);',
    to: '  return false;',
    cmd: 'node .tools/verify-ledger-pages.mjs'
  }
];
