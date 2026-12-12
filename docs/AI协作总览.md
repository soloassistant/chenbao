# 晨报 · AI 协作总览

> 本文件是项目的总入口。任何 AI 进入本仓，先读这一页，再按需读它引用的原文。
> 最后更新：2026-12-05 · 依据 `report/ia-target.json`（v4.0）与 `probe/cap/data/` 实测采集。

---

## 1. 一句话现状

| 维度 | 现状 | 依据 |
|---|---|---|
| 代码 · 主工作区 | `docs/a01-prd-gate` @ `317c4fc`，30 个未提交改动；`interaction` / `docs` 门禁仍有红项，**不得对外说「门禁全绿」** | `report/HANDOFF-并行会话交接-2026-12-05.md` §7.2 |
| 代码 · release | `release/2026-12` @ `5cb448e`：底栏已改为「晨报 / 学习 / 热点 / 日程 / 我的」；本轮本地实跑关键 7 组门禁 **7/7 全绿**（learn-ia / interaction 343 / page-density / flow-links / docs 18 / layout / routes）。旧基线 `82f2d75` 的自查 7 项「未达到」仅作历史，不能当当前结论 | 2026-12-05 本地 `verify:all` 子集；`review/v4-IA实施自查-逐条判定-2026-12-05.md` §8 |
| IA | 目标从 **28 页收到 26 页**（`usage → membership`、`blocklist → prefs` 两处合并）；但 `gateManifest` 当前仍按 **28 页**校准（34 断言 / 35 变异），26 页尚未回写门禁 | `review/28页重判-按R1R10-2026-12-05.md` §3.5 / §4.2；`report/ia-target.json` |
| 设计 | `design/morning-brief` 已到 **v6，共 13 页**（5 个主 Tab + 登录/验证码 + 6 个账号安全/设置页），校验通过，剩 2 条底栏 safe-area 软告警 | `design/morning-brief/morning-brief.design`（`version: 6`）；`generation-tree.json`；`validation-report.json` |

---

## 2. 文档索引

> 路径前缀约定：
> - `[仓]` = 仓库内相对路径，根目录 `D:\Agent\晨报`
> - `[评]` = 评审侧原文，位于会话 workspace：`C:\Users\geral\.minimax\sessions\mvs_ebff8b8b06824c94a5b8f6f47f4d8e1a\workspace\report\` 或 `...\review\`
> - `[探]` = 探针脚本，位于 `...\workspace\probe\`
> - `[设]` = 设计侧原文，位于 `...\workspace\design\morning-brief\`

### 2.1 IA 与产品

| 文档 | 一句话说明 | 路径 |
|---|---|---|
| 最终IA方案-定稿-2026-12-05.md | v4 定稿：底栏 5 项、28 页、学习线 6 页、晨报首页减负、日程唯一编辑入口 | `[评] report/最终IA方案-定稿-2026-12-05.md` |
| 28页重判-按R1R10-2026-12-05.md | 按 R1–R10 逐页重判，给出 **26 页目标树**（usage/blocklist 两处合并） | `[评] review/28页重判-按R1R10-2026-12-05.md` |
| 功能到页面层级-成熟产品对标与晨报IA重排-2026-12-05.md | 从功能层级推导页面层级：五 Tab、收件箱/账本/题库等归属 | `[评] review/功能到页面层级-成熟产品对标与晨报IA重排-2026-12-05.md` |
| 功能即小软件-设计与互联规范-2026-12-05.md | 把每个功能当小软件做，定义功能之间的联通与首屏规范 | `[评] report/功能即小软件-设计与互联规范-2026-12-05.md` |
| 功能与页面对照-逐功能审核-2026-12-05.md | 31 条功能问题逐条判定：由「修功能」还是「修页面」承担 | `[评] report/功能与页面对照-逐功能审核-2026-12-05.md` |
| 页面分布对标与加面方案.html | 页面分布可视化与加面候选 | `[评] report/页面分布对标与加面方案.html` |
| IA一页纸-2026-12-05.html | IA 一页纸总览（可视化） | `[评] review/IA一页纸-2026-12-05.html` |
| 最终IA方案-v3-5Tab-2026-12-04.md | 历史版本 v3（已被 v4 取代，仅留档） | `[评] report/最终IA方案-v3-5Tab-2026-12-04.md` |
| 最终IA方案-v1-7Tab-已作废-2026-12-04.md | 已作废的 7 Tab / 40 页方案（历史证据） | `[评] report/最终IA方案-v1-7Tab-已作废-2026-12-04.md` |
| 加面方案-可评审清单-2026-12-04.md | 已被 v3 取代的加面候选清单（历史证据） | `[评] report/加面方案-可评审清单-2026-12-04.md` |
| IA定稿-独立取舍评审-2026-12-04.md | 对 7 Tab / 40 页方案的独立取舍评审（历史） | `[评] review/IA定稿-独立取舍评审-2026-12-04.md` |
| IA定稿-收尾独立复核-2026-12-05.md | v3.2 定稿收尾复核（只验证） | `[评] review/IA定稿-收尾独立复核-2026-12-05.md` |
| IA定稿v4-复原与口径回填-独立复核-2026-12-05.md | v4 复原与口径回填的独立复核 | `[评] review/IA定稿v4-复原与口径回填-独立复核-2026-12-05.md` |
| v4-IA实施自查-逐条判定-2026-12-05.md | release 分支逐条实施自查（旧基线 `82f2d75`，7 项均未达到） | `[评] review/v4-IA实施自查-逐条判定-2026-12-05.md` |
| PRD.md | 产品主 PRD v3.0 | `[仓] PRD.md` |
| docs/PRD.md | 文档目录内的 PRD 副本 | `[仓] docs/PRD.md` |
| docs/A-01-晨报首页收敛清单.md | 晨报首页「保留 / 下沉 / 删除」逐行收敛清单 | `[仓] docs/A-01-晨报首页收敛清单.md` |

### 2.2 竞品与调研

| 文档 | 一句话说明 | 路径 |
|---|---|---|
| 晨报功能对标与更正呈报-v2-2026-12-04.md | 功能级全量对标 v2（现行，基准 `14b7a14`） | `[评] report/晨报功能对标与更正呈报-v2-2026-12-04.md` |
| 晨报功能对标与更正呈报-2026-12-04.md | v1 历史版（基准 `709334a`） | `[评] report/晨报功能对标与更正呈报-2026-12-04.md` |
| 晨报视觉与闭环审核报告-2026-12-04.md | 视觉与闭环深度审核 | `[评] report/晨报视觉与闭环审核报告-2026-12-04.md` |
| 竞品首屏纵向对比-2026-12-05.md | 只比首屏：个人数据聚合 / 每日简报类竞品 | `[评] review/竞品首屏纵向对比-2026-12-05.md` |
| 成熟产品主导航对标-35页晨报学习App-2026-12-05.md | 多邻国深挖 + 9 个成熟产品主导航横评 | `[评] review/成熟产品主导航对标-35页晨报学习App-2026-12-05.md` |
| 扩展对标与五Tab结论-2026-12-05.md | 21 个样本扩展对标，收敛出五 Tab 结论 | `[评] review/扩展对标与五Tab结论-2026-12-05.md` |
| 外部对标-晨报IA-7Tab评审-2026-12-04.md | 7 Tab 方案的外部对标评审（历史） | `[评] review/外部对标-晨报IA-7Tab评审-2026-12-04.md` |
| 分功能审查-逐功能对标与优化-2026-12-05.md | 31 页逐页功能对标与优化清单 | `[评] review/分功能审查-逐功能对标与优化-2026-12-05.md` |

### 2.3 质量与门禁

| 文档 | 一句话说明 | 路径 |
|---|---|---|
| HANDOFF-并行会话交接-2026-12-05.md | 并行会话交接：本轮改动、断言/变异联动、并发覆盖事故、阻断项 | `[评] report/HANDOFF-并行会话交接-2026-12-05.md` |
| 本轮改动质量审核-与竞品对比-2026-12-05.md | 主工作区本轮改动质量审核；记录密度门禁 N-1 假绿 / N-2 静默跳过 | `[评] report/本轮改动质量审核-与竞品对比-2026-12-05.md` |
| 密度超标收敛方案-2026-12-05.md | 13 页首屏密度超标逐页归因与收敛顺序 | `[评] review/密度超标收敛方案-2026-12-05.md` |
| 需同步文档-基线重采-2026-12-05.md | 基线重采后必须同步的 10 处文档位置与统一口径 | `[评] review/需同步文档-基线重采-2026-12-05.md` |
| U19-天气卡修复复测-2026-12-05.md | 天气卡修复复测与基线对比 | `[评] review/U19-天气卡修复复测-2026-12-05.md` |
| U19-天气卡修复复测-对比-2026-12-05.json | 上述复测的对比数据 | `[评] review/U19-天气卡修复复测-对比-2026-12-05.json` |
| 天气卡不渲染-定位报告-2026-12-05.md | 天气卡不渲染的根因定位 | `[评] review/天气卡不渲染-定位报告-2026-12-05.md` |
| 主工作区还原影响核查-2026-12-05.md | 「还原三份 P0 文件」的影响核查 | `[评] review/主工作区还原影响核查-2026-12-05.md` |
| P0修复清单-2026-12-05.md | 6 个 P0 的精确改动点、代码片段与验证方式 | `[评] report/P0修复清单-2026-12-05.md` |
| p0-dup 三份补丁 | inbox / ledger / trade 三个 P0 修复的整文件重写备份（工作树被并发还原后的唯一副本） | `[评] review/p0-dup-src_pages_{inbox,ledger,trade}_index.tsx-20261205-141643.patch` |
| density-b1 补丁组 | 密度第一批的增量补丁与 SHA256SUMS（基线 `317c4fc`） | `[评] review/density-b1-20261205/` |
| ia-target.json | 机器可校验的目标态声明 v4.0；`gateManifest` 是数字唯一真源 | `[评] report/ia-target.json` |
| verify-ia-target.mjs | IA 校验器（34 条断言，从 `gateManifest.iaAssertions` 派生） | `[探] verify-ia-target.mjs` |
| run-ia-mutations.mjs | IA 变异用例（35 个，从 `gateManifest.iaMutations` 派生） | `[探] run-ia-mutations.mjs` |
| verify-doc-consistency.mjs | 跨文档口径自检（50 项） | `[探] verify-doc-consistency.mjs` |
| run-doc-consistency-mutations.mjs | 跨文档一致性变异（42 个） | `[探] run-doc-consistency-mutations.mjs` |
| recalc-target-state.mjs | 目标态派生量复算 | `[探] recalc-target-state.mjs` |

### 2.4 设计

| 资产 | 一句话说明 | 路径 |
|---|---|---|
| morning-brief.design | 设计工程文件，`version: 6` | `[设] morning-brief.design` |
| generation-tree.json | 设计页树，明确列出 13 页 | `[设] generation-tree.json` |
| pages/（13 个 HTML） | 13 页设计稿：briefing-home / learn / hot / schedule / mine / auth-login / auth-captcha / settings / account-security / change-password / change-phone / delete-account / data-management | `[设] pages/` |
| exports/（13 张 PNG） | 上述 13 页的 390×844 导出图 | `[设] exports/` |
| colors_and_type.css | 颜色与字体 token（含 7 档字号） | `[设] colors_and_type.css` |
| pages/design-system.css | 设计系统：4px 网格、56 / 64 / 112 / 152 高度档 | `[设] pages/design-system.css` |
| validation-report.json | 设计校验结果：通过；2 条底栏 safe-area 软告警 | `[设] validation-report.json` |
| runtime-orchestration-summary.json / runtime-dispatch-manifest.json | 设计运行时与调度产物 | `[设] runtime-orchestration-summary.json`、`runtime-dispatch-manifest.json` |

### 2.5 专项（认证安全 / 模考 / 运营后台）

| 文档 | 一句话说明 | 路径 |
|---|---|---|
| PRD增补-认证安全与设置细节-2026-12-05.md | 46 行决策表：认证、安全、设置细节；含注销即时生效、人机验证选型 | `[评] report/PRD增补-认证安全与设置细节-2026-12-05.md` |
| 设置与安全项-代码现状核查-2026-12-05.md | 设置与安全项逐条对代码现状核查（TCaptcha 是源码常量、无 provider 抽象） | `[评] review/设置与安全项-代码现状核查-2026-12-05.md` |
| P0-4模考题型-拆片方案-2026-12-05.md | 模考题型拆片与工作量估算 | `[评] review/P0-4模考题型-拆片方案-2026-12-05.md` |
| 晨报运营后台-现状审读与竞品对标-2026-12-05.md | chenbao-admin 现状审读：假控件、拉取上限、服务端权限模型 | `[评] report/晨报运营后台-现状审读与竞品对标-2026-12-05.md` |
| 法务文案修订说明与扫描清单-2026-12-05.md | 模拟交易口径法务文案修订说明与全仓扫描清单 | `[评] review/法务文案修订说明与扫描清单-2026-12-05.md` |
| 法务文案修订稿-模拟交易口径-2026-12-05.patch | 上述法务文案的补丁 | `[评] review/法务文案修订稿-模拟交易口径-2026-12-05.patch` |
| docs/深度合成类目-材料清单与办理时序-2026-10-09.md | 微信「深度合成-AI 问答」类目材料与时序 | `[仓] docs/深度合成类目-材料清单与办理时序-2026-10-09.md` |
| docs/上线前合规清单-主体未注册.md | 主体未注册状态下的上线合规清单 | `[仓] docs/上线前合规清单-主体未注册.md` |

---

## 3. 已定的决策

| # | 决策 | 结论 | 依据 | 状态 |
|---|---|---|---|---|
| D1 | 底栏五项 | **晨报 / 学习 / 热点 / 日程 / 我的**，数量恒为 5；第 2 项由收件箱换为学习 | `review/28页重判-按R1R10-2026-12-05.md` §4.1；`report/最终IA方案-定稿-2026-12-05.md` D-1 + `tabBarDelta` | 已定；release 分支 `fc73745` 已落地，主工作区尚未合入 |
| D2 | 收件箱归位 | **不做底栏 Tab**，降为晨报首屏卡 + 保留二级页（1 步可达） | `review/28页重判-按R1R10-2026-12-05.md` §4.1 / §4.2（进一步改为首屏卡）；`最终IA方案-定稿` D-7（先降为二级页） | 已定；底栏已让位给学习，首屏卡与跳转仍待实施（release 工作区有 `src/pages/inbox/index.tsx` 未提交改动） |
| D3 | 注销账号 | **即时生效，不设冷静期**：3 步确认 + 输入「注销」，当场停用并删除业务数据，完成页给工单号 | `report/PRD增补-认证安全与设置细节-2026-12-05.md` §1 #18、§3 注销流程、§11 风险表 | 已定（PRD 层） |
| D4 | 人机验证 | **不自研**：H5 主力用腾讯云 TCaptcha；海外版用 Cloudflare Turnstile 兜底 | `report/PRD增补…` 人机验证选型表（一手来源 S44–S52）；`review/设置与安全项-代码现状核查…` | 选型已定；当前代码只认腾讯天御且是源码常量，接 Turnstile 需先抽 provider |
| D5 | 题库与学习 | **题库并入学习**：题库作为学习 Tab 的二级页，页内两个主视图——练习题（列表 / 错题 / 答题 / 导入四段）与真题卷（只索引考卷结构）；`practice` 取消，内容并入学习页「今日待练」卡 | `review/28页重判…` §3.4 / §4.2；`review/功能到页面层级…`；`最终IA方案-定稿` D-12；2026-12-10 题库与真题库合并为单入口 | 已定；release 已有 5 个转发壳与 `?view=` 段；学习页不再有并行的真题卡 |
| D6 | 日程首屏 | **首屏为今天 / 本周 agenda**；42 格月历移出首屏，月历作为页内二级视图 | `review/28页重判…` §4.1 / §4.2（目标）；`最终IA方案-定稿` §15 第 4 条（本轮不做） | 目标已定；本轮未实施，登记在 `notFixedByNewPages` |

> 说明：决策是「目标态」，不等于代码已实现。代码侧以第 1 节的现状为准。

---

## 4. 待决策项

| # | 问题 | 现状 | 卡在哪 |
|---|---|---|---|
| Q1 | **基线冻结点** | 声明基线是 `origin/main @ 14b7a14`（含 `travel`）；release 分支起点更早（`82f2d75` 之前），当前 HEAD 已到 `5cb448e`，落后 main 201 个提交 | 先 rebase/merge 到同一基线？还是按 release HEAD 重采一套新基线？G5 只证明历史两次采集一致，不证明「此刻 dist/环境可复现」 |
| Q2 | **三个调试残片是否删除** | 仓库根目录 `learnchk.js` / `qdock.js` / `qdock2.js` 仍是 `??` 未跟踪 | 删除、移入 `.tools/`、还是保留？删除前需确认无人依赖 |
| Q3 | **运营后台是否收进主仓** | `chenbao-admin` v3.9.0 是拆分后的 `index.html + assets/*.js`，前端源码不在版本控制；仓内只有另一套单文件 `src/assets/admin.html`；服务端 SQL 那半已进仓 | 前端是否纳入主仓？纳的话放 `server/` 还是独立目录？ |
| Q4 | **密度例外页是否登记** | 13 页已知超标；`library` 等内容型页面是否走例外（建议 420 字 / 22 点）尚未定；现行 `budget.applicability.decision = no-waiver-until-signal` | 需要「点击后是否改变路由」的一次交互采集信号；拿到前不许放宽判定 |

---

## 5. 口径速查

| 口径 | 定义 | 事实源 |
|---|---|---|
| 首屏预算 | 390×844 锚视口：**200 字 / 12 可点**；内容口径剔除固定底栏（底栏 11 字 / 5 点不计），但现行 A31 仍要求预算表计入底栏——引用时必须注明用哪套 | `report/ia-target.json → budget.firstScreenChars / firstScreenClickables` |
| 字号 | **7 档**：32 / 20 / 16 / 14 / 13 / 12 / 11 | `design/morning-brief/pages/design-system.css`；`colors_and_type.css` |
| 间距 | **4px 网格** | `design/morning-brief/pages/design-system.css` 文件头 |
| 卡片高度档 | **56 / 64 / 112 / 152**：56 行高、64 收件箱/底栏、112 任务卡、152 任务进度卡 | `design/morning-brief/colors_and_type.css` 的 `--chenbao-height-*` |
| 数字唯一真源 | 页数 / 断言 / 变异 / 密度数字一律从 **`gateManifest` + 实测采集**派生；文档不手抄 | `report/ia-target.json → gateManifest`；`probe/cap/data/*` |
| 页数口径 | 按 `flowMap` 导航页计：32 路由剔除 `learnPlacement` 与预留页 `bookLibrary` = 真实基线 30；判定目标 26（预留页不计预算） | `report/ia-target.json → budget.pageCount`；`review/28页重判…` |
| 密度判定 | 首屏 chars / clickables；「点击后不改变路由」的控件（日历日期格、城市 chip）按内容计，不按导航入口计 | `report/ia-target.json → budget.applicability`；`review/密度超标收敛方案…` §2.3 |

---

## 6. 变更记录

| 项 | 本轮变化 | 依据 |
|---|---|---|
| IA 断言 | **32 → 34** | `report/ia-target.json → gateManifest.iaAssertions`（A0–A33） |
| IA 变异 | **32 → 35** | `report/ia-target.json → gateManifest.iaMutations`（M1–M35） |
| 跨文档自检 | **48 → 50** | `probe/verify-doc-consistency.mjs`（50 项，`C3.1` / `C3.2` 从 `gateManifest` 派生） |
| 一致性变异 | **36 → 42** | `report/ia-target.json → gateManifest.docMutations`（D01–D42） |
| 页数 | 真实基线 **30 → 目标 28**；本轮重判再提出 **26 页目标**，但尚未回写 `gateManifest` | `report/ia-target.json`；`review/28页重判…` §3.5 / §4.2 |
| 晨报全页口径 | 封闭态 `26 / 499 / 2.5` 与 live `28 / 551 / 2.6` **两列并列**，不再只写单列 | `report/需同步文档-基线重采…`；`review/需同步文档-基线重采-2026-12-05.md` |

**为什么必须派生、不能人手抄**：本轮出现过「文档写 48 项 / 32 断言 / 36 变异，实际已经是 50 / 34 / 42」的过期引用（`HANDOFF` §8.1）。手抄的数字会在基线被静默改动后继续以旧值出现，而且看起来像核对过。现行做法是：`gateManifest` 用数组登记全部断言/变异 ID，`verify-doc-consistency.mjs` 的 `C3.1` / `C3.2` 直接读数组长度，文档只引用这些派生值——改一处，门禁与文档一起变；对不上就红。
