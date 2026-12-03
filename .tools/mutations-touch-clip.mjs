/**
 * 变异用例：证明「有效命中区」门禁**有判别力**（2026-11-28）。
 *
 * 这条门禁守的是两件事：① 控件的命中区够大（<44 记违规）；② 两个控件的有效命中区不重叠
 * （重叠 >2px ⇒「点侧边会命中隔壁」）。2026-11-28 把「尺寸」与「相交」拆成**两套框**之后，
 * 必须证明两条判据**都真的在起作用**，否则这扇门会退化成「只数、不判」：
 *   ① 「相交」用**绘制区**（可滚祖先按 scrollport 裁）—— 去掉它就退回布局盒
 *      ⇒ 热点页分类 chip × 「来源 ⚙」那 8 对**假阳性**会重新冒出来（门禁必须红）。
 *   ② 「尺寸」用**完整布局盒**（可滚祖先不收缩）—— 去掉它就退回绘制区
 *      ⇒ 首屏之下、.taro_page 纵向可滚的控件会被裁成 <44
 *      （2026-11-27 修过的假阳性回归：学习页路径卡真实 93px 被裁成 31.9px）。
 *
 * ⚠️ cmd 用 `node -e` 包一层，只量 2 页 × 1 档（library@768 + learn@768）：
 *   mutation-verify 的单条命令超时是 120s，而门禁默认集要 ~26 分钟。
 *   这两档刚好各自能抓住下面两条变异（library@768 有 1 对 chip×来源、learn@768 有 1 处 <44）。
 *   env 变量写在 `node -e` 里（而不是 `TOUCH_PAGES=... node ...`）⇒ Windows/Linux 都能跑。
 *
 * ⚠️⚠️ 入库前必读（2026-11-28）：本文件一旦入库，`npm run verify:mutation-coverage` 的
 *   **C1 会红**：verify-touch-target.mjs 目前登记在那个检查器的 BROWSER 豁免表里，而 C1 的规则是
 *   「豁免表里不许有**已被变异覆盖**的残留条目」⇒ 必须**同一提交**里把
 *   `.tools/verify-mutation-coverage.mjs` 第 67 行那条豁免登记删掉：
 *     -  ['verify-touch-target.mjs', 'CDP 驱动真 Chrome 量有效命中区（::before 伪元素外扩，Node 里造不出来）'],
 *   （本次改动的授权范围只有 verify-touch-target.mjs + 本文件，故没有代改那个检查器。）
 *   另外：mutation-verify 要求被改文件**没有未提交改动**才能跑 ⇒ 本次工作区里
 *   verify-touch-target.mjs 正是待提交状态 ⇒ 现在跑本文件只会得到
 *   「目标文件有未提交改动，拒绝变异」⇒ 提交后再跑即可。
 */
const CMD = 'node -e "process.env.TOUCH_PAGES=\'pages/library/index,pages/learn/index\';process.env.TOUCH_WIDTHS=\'768\';const{spawnSync}=require(\'child_process\');process.exit(spawnSync(process.execPath,[\'.tools/verify-touch-target.mjs\'],{stdio:\'inherit\'}).status)"';

export default [
  {
    // 相交判定退回布局盒 ⇒ chip 的布局盒（伸出 scrollport 292px）又和「来源 ⚙」量出相交
    label: '相交判定退回布局盒（跨滚动容器也不按 scrollport 裁）',
    file: '.tools/verify-touch-target.mjs',
    from: '      const sameCtx = A.ctx === B.ctx;',
    to: '      const sameCtx = true; /* MUT: 一律用布局盒 */',
    cmd: CMD,
  },
  {
    // 尺寸判定也用绘制区 ⇒ 可滚祖先把尺寸裁小 ⇒ 首屏之下的控件被误判成 <44
    label: '尺寸判定也用绘制区（可滚祖先把尺寸裁小）',
    file: '.tools/verify-touch-target.mjs',
    from: '      size: rect(Math.max(l, sz.l), Math.max(t, sz.t), Math.min(rr, sz.r), Math.min(b, sz.b)),',
    to: '      size: rect(Math.max(l, pt.l), Math.max(t, pt.t), Math.min(rr, pt.r), Math.min(b, pt.b)), /* MUT */',
    cmd: CMD,
  },
];
