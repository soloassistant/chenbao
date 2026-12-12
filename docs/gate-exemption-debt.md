# 门禁豁免欠账台账

> 每一条「这个门禁 CI 跑不了」的豁免，都必须在这里占一行：**门禁名 + 复核到期日 + 处置方向**。
>
> 机器判据（`.tools/verify-all.mjs --parity`，CI 跑的就是它）会检查四件事，缺任何一条即判红：
> ① 豁免条目本身带 `until`（YYYY-MM-DD）；
> ② 到期日已过（过期债务自动暴露，不靠人记得）；
> ③ 豁免理由里若声称「由某门禁覆盖」，那个门禁必须**真的在 CI 步骤里**（堵住空头覆盖声明）；
> ④ **本文件里有一行同时写着该门禁名与同一个到期日**（欠账要能追踪到人）。

## 台账（当前生效的豁免）

| 门禁 | 为什么 CI 跑不了 | 复核到期日 | 处置方向 |
|---|---|---|---|
| verify:all | 自身，CI 里没有递归跑的必要 | 2027-01-06 | 季度复核；若 CI 改跑全量套件则本行删除 |
| verify:boards | 需外网（9 个热榜源），CI 明确不跑 | 2027-01-06 | 季度复核；CI 网络策略放开即接进 CI |
| verify:deploy-fresh | 需 dist 产物，checks 不构建产物 | 2026-12-31 | 发布前必须跑；发布流程里加一步 |
| verify:publish-preflight | 需本机发布目录 D:\Agent\dist，CI 上不存在 | 2026-12-31 | 发布前必须跑；发布流程里加一步 |
| verify:touch-target:all | 全量命中区扫描约 20 分钟（156 次真 Chrome 探针） | 2027-01-06 | CI 只跑默认集 verify:touch-target；全量靠本地/夜间作业 |
| verify:ia-drift | 需外部工作区镜像路径 IA_MIRROR | 2026-12-20 | 会话侧加同步钩子；到期前要么自动化、要么改判据 |

## 2026-12-07 已清掉的欠账（留痕，不再豁免）

下列 5 条原先以「需真 Chrome，CI 不跑浏览器门禁」为由豁免 —— **该理由不成立**：
`checks.yml` 的 `contrast-render` job 已经在跑 6 条浏览器门禁（contrast-render / layout-pages /
touch-target / overlap / inputs / theme-dark），而且该 job **已经构建 dist**。

本机实测耗时（首轮 `--with-browser`）：layout 96.5s ／ visual 119.6s ／ compress 2.8s ／
hotkeys-live 18.0s ／ site-live 9.2s ⇒ **合计 246.1s ≈ 4.1 分钟**，而该 job 本身已跑 ~40 分钟
⇒ 接入成本可接受 ⇒ 已**全部接进 CI**，豁免条目删除。

- `verify:layout`（布局回归：多视口不塌/不白屏/不横向溢出）
- `verify:visual`（视觉巡检：对比度 + 固定元素遮挡 + console 异常）
- `verify:compress`（头像压缩：canvas 位图，jsdom 测不了）
- `verify:hotkeys-live`（真产物上按快捷键）
- `verify:site-live`（落地页计算样式）

> 注意：`verify:layout` 与 `verify:visual` **缺 Chrome 时会 exit 0 并打印 SKIP**，
> 而 `verify-all` 把 exit 0 记成通过 ⇒ 这两条在无 Chrome 的机器上「没跑也绿」。
> CI 侧已加**双保险**：① 本 job 前面的「确认 Chrome 可用」那一步；
> ② 新步骤里按输出里的 `SKIP verify:xxx` 显式判红（fail-closed）。
> 本机跑 `verify-all` 时仍需自己看输出里有没有 SKIP（N17 未销项）。
## 2026-12-06 已清掉的欠账（留痕，不再豁免）

下列 6 条原先也登记在豁免表里，理由是「由 verify:all 覆盖」—— 而 CI 从不跑 `verify:all`
⇒ 它们在 CI 里同样是 **0 次执行**。实测 6 条全是本地毫秒级纯静态 / esbuild 门禁
⇒ 接进 CI 的成本可忽略、豁免理由不成立 ⇒ 已**接进 CI**，豁免条目删除：

- `verify:account`（换账号隔离）
- `verify:sync-delete`（删除墓碑跨端生效）
- `verify:calendar-edit`（日程编辑落库 + 回读校验）
- `verify:local-write`（账本/购物/收藏写盘失败必须显式失败）
- `verify:account-purge`（v2 匿名收紧 / v3 注销清偿 SQL 与客户端接线）
- `verify:content-safety`（H5 AI 红线护栏 + 输入输出接线）

同类欠账还有一条已清：`verify:watchlist-sync` —— 它自 `58544d8`（2026-12-04 20:10）起**必然红**
（4 条页面级断言钉在晨报页，而该页在 A-01 收敛时已按设计移除自选股 UI），
却因为同一条「由 verify:all 覆盖」的理由在 CI 里 0 次执行 ⇒ **坏了整整两天没人看见**。
现断言已改指 `pages/trade`，并已接入 CI。

> 这三条合起来说明：**豁免表的沉默通道不是个案，是机制缺陷** ——
> 旧判据只查「豁免的门禁还在不在」，不查「豁免的理由是否成立」。
> 因此 2026-12-06 把它改成「必须带到期日 + 到期自动红 + 覆盖声明必须成立 + 必须有本台账条目」。
