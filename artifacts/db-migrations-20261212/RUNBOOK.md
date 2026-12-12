# 晨报线上库迁移执行手册（v10 · v17–v24）

> **本包未在生产库执行过。**
> 它的可信度只到两步：① 每条语句与仓库迁移逐字一致（`verify-apply-package.mjs`，25 项全绿）；
> ② 仓库迁移门禁 `verify-db-migrations.mjs` 全绿（54 项）。
> 这两步都**不连库**，所以都不能证明线上状态。执行人是你，回执也只在你手上。

- 源提交：`a50f6b6`（分支 `integration/20261212-batch6`）
- 交付物：`apply-v10-v24.sql` · `checks-01-before.sql` · `checks-02-after.sql` · 本文件 · `核对结果-2026-12-12.md`
- 范围：v10（trial 7d）＋ v17–v24。**不含** v13、v14–v16、v10-admin-ops（理由见 §7）

---

## 1. 先看这三条

1. **按段执行，不要整包粘贴。** 控制台按分号切语句，`DO $$ … $$` 与函数体内部的分号会被切断 ⇒ 半执行。这是 v17 源文件 3.4 节与 v11 文件头都记过的坑。
2. **执行前先跑 `checks-01-before.sql`。** 段 A 出现任何 FAIL 都先停下来（§5 有对照表）。
3. **完成判据只有一条**：`checks-02-after.sql` 末行 `ZZ` 的 verdict = `PASS`（即 FAIL = 0）。中间任何一段"看起来成功"都不算。

---

## 2. 前置条件

| 项 | 要求 | 怎么确认 |
|---|---|---|
| 控制台角色 | 建库角色（能 `CREATE TABLE` / `ALTER TABLE` / `CREATE FUNCTION`） | checks-01 段 A `A08` = PASS |
| 角色齐全 | `anon` / `authenticated` / `service_role` 都存在 | checks-01 段 A `A07` = `3` |
| v24 前置 | `public.is_app_admin()` 与 `admin_actions` 存在（来自 v13） | checks-01 段 A `A01`/`A02` |
| 备份 | 平台当日备份可用（本包只做 DDL 与权限，不改业务数据） | 平台控制台账单页 |
| 维护窗口 | 不需要停服。但 §V23 会 `DROP FUNCTION` 两个零参签名，建议避开注销高峰 | —— |
| 前端版本 | **SQL 必须先于前端发布**（原因见 §8） | —— |

---

## 3. 执行步骤

| 步 | 动作 | 在哪跑 | 期望 |
|---|---|---|---|
| 0 | 打开控制台 SQL 编辑器，确认连的是**生产库**（库名 `wbapp_nT3qDLBM2NVl5IdCtfJOex`，与 v10 文件头一致） | 控制台 | 库名一致 |
| 1 | 整段跑 `checks-01-before.sql` | 控制台 | 段 A 8 行全 PASS；段 B 五组、段 C 9 行**留档**；段 D 两条 PASS |
| 2 | 跑 `apply-v10-v24.sql` 的 **§V10** 段（到下一个 `-- §` 标题前为止） | 控制台 | 见 §4 |
| 3 | 依次跑 §V17 → §V18 → §V19 → §V20 → §V21 → §V22 → §V23 → §V24，**每段一次** | 控制台 | 见 §4 |
| 4 | 整段跑 `checks-02-after.sql` | 控制台 | 62 行：`ZZ` = PASS，FAIL 0，INFO 1 |
| 5 | 按 §6 回贴结果 | —— | —— |

> 段与段的边界就是包里的 `-- §V17   …` 标题行。每段开头都写了「状态 / 依据 / 幂等 / 说明」，粘贴前先读那 5 行。

---

## 4. 每段的期望输出

| 段 | 期望看到 | 说明 |
|---|---|---|
| §V10 | `CREATE EXTENSION`（或已存在则跳过）→ `ALTER TABLE` → `CREATE UNIQUE INDEX` → `CREATE FUNCTION` → `REVOKE`/`GRANT`，无报错 | 已执行过；重跑是空操作 |
| §V17 | 4 条 `CREATE TABLE`（已存在的只发 NOTICE）、5 条 `CREATE INDEX`、`ALTER TABLE … ENABLE ROW LEVEL SECURITY` ×4、`DROP/CREATE POLICY` ×5、`REVOKE`/`GRANT` | 若出现 `NOTICE: student_profiles 的 owner_id 已有唯一约束，跳过` 属正常 |
| §V18 | 3 条 `REVOKE`，无行返回 | 纯权限 |
| §V19 | `CREATE TABLE` / `CREATE INDEX` / `DROP POLICY`+`CREATE POLICY` / `REVOKE`/`GRANT` / `CREATE FUNCTION` | 表已存在时只发 NOTICE |
| §V20 | 2 条 `REVOKE` | 纯权限 |
| §V21 | 3 条 `CREATE INDEX`、2 条 `CREATE FUNCTION`、4 条 `REVOKE`/`GRANT` | 建零参 purge —— 必须紧跟 §V23 |
| §V22 | **`NOTICE: v22 自检通过：orders.plan_days 已存在`** + `COMMENT` | 这句 NOTICE 是这一段的完成信号 |
| §V23 | 2 条 `CREATE OR REPLACE FUNCTION` → 2 条 `DROP FUNCTION IF EXISTS` → `REVOKE`/`GRANT`，无报错 | 零参签名被删掉是**预期**，不是故障 |
| §V24 | 先过 §0 前置门（缺 `is_app_admin()` 会直接报错停下）→ 建 2 表 + 9 个函数 → 末尾 **`NOTICE: v22 自检通过：新对象权限已收口…`** | 该 NOTICE 里的 "v22" 是改号残留文案（§7-5），内容对应当前 v24 |

---

## 5. 失败处置

先判断**是哪一段、哪一句**。控制台一般会带 `ERROR: …` 与行号，把整行贴回。

| 报错 | 最可能原因 | 怎么办 |
|---|---|---|
| `42P01 relation "…" does not exist` | 前面某段没跑成功（§V21/§V24 引用了 §V17 的表） | 先补跑 §V17，再重跑出错段。不要跳段 |
| `42703 column "…" does not exist` | 若列名是 `replied_at`：§V24 §1 会补，重跑 §V24 即可；其它列名 ⇒ 停下贴回 | 不要手工 `ADD COLUMN` 猜类型 |
| `42501 insufficient privilege` | 当前角色不是建库角色 | 换控制台角色；**不要** `GRANT` 给自己绕过 |
| `42710 duplicate_object` / `42P07 duplicate_table` | 有人在库里手工建过同名但不同类型的对象 | 停下贴出对象名与 `\d` 结果，人工判断 |
| `23505 duplicate key … student_profiles_owner_id_key` | 同一 owner 有多行课堂画像 | 回 checks-01 段 D2；先人工合并行，再重跑 §V17 |
| §V24 §0 `前置缺失：public.is_app_admin() 不存在` | 线上没跑过 v13/v10-admin-ops | 先执行 `.tools/sql/v13-admin-console.sql`，再重跑 §V24（本包不代建） |
| 客户端 `PGRST202` 找不到带参函数 | §V23 已执行但 PostgREST schema cache 未刷新 | 重连或等缓存刷新；SQL 侧不用动 |
| checks-02 某行 FAIL | 看 id 定位：`C*` 对应包内同名段 | 先重跑对应段，再跑 checks-02；仍红就贴回该行 |

**不要做的事**：不要为了"让它过"去改 checks-02 的期望值；不要手工补一条"看起来对"的 `GRANT`；不要在生产上试 `DROP`。

---

## 6. 重跑与回退

**重跑**：整包重跑安全（全部 `IF NOT EXISTS` / `CREATE OR REPLACE` / 先 `DROP POLICY` 再 `CREATE`）。单段重跑也安全，两个例外：

- §V21 必须在 §V23 之前。若库里已经是带参版本，**单独重跑 §V21 会多出一个零参重载**（`CREATE OR REPLACE` 改不了参数列表）⇒ PostgREST 解析歧义。要重跑就 `§V21 → §V23` 连着跑，v23 的 `DROP` 会收掉零参。
- §V23 的 `DROP FUNCTION` 是刻意的（丢掉零参签名），不是残留错误。

**回退**：本包没有一键回退。逐段回滚语句在包尾「回滚索引」与各源文件头部；原则：

- 只加列 / 只加表的段（§V10、§V17、§V22）回退会**丢数据**（工单、课堂画像），非必要不回退。
- 权限段（§V18、§V20）回退等于重新打开匿名读面 / 多余写面，只在排障时短暂使用。
- §V23 不提供回退：回退等于恢复「清表会删掉本轮回执」的缺陷。
- 回退前先跑一次 `checks-02-after.sql` 留档，否则事后无法说明"改之前是什么样"。

---

## 7. 仓库侧的冲突与空洞（不猜线上状态，只登记）

1. **版本空洞 v14–v16**：本分支基线没有这三个文件，v17 文件头（第 22–29 行）登记它们在 `fix/backend-p1-20261208` 且「已在线执行」。本包**不代跑**，也无法从本仓库复核。若线上其实没跑过 v14/v15，受影响的是年付金额与 `admin_actions`/`paid_order_claims` 的 RLS —— 与本次 v10/v17–v24 的判据无交集，但你要知道这个空洞存在。
2. **重号**：`v10` 历史上是两个文件（`v10-admin-ops` / `v10-trial-7d`，均已执行）；工单台迁移曾占 `v22`，与 `v22-orders-plan-days` 撞号后改号 `v24`（提交 `c711a99` → `713f2f7`）。**判断对象在不在，看 checks-02 的 id，不要看文件名**。
3. **v20 与 v12 的口径冲突**（真实冲突，不是笔误）：v20 头部说「`feedback` 的 `UPDATE` 必须保留，后台改状态依赖它」，但 `v12-cloud-rls-and-ddl.sql:166` 已经 `REVOKE UPDATE, DELETE ON TABLE public.feedback FROM PUBLIC, authenticated`，后台改状态实际走 `v13-admin-console.sql:314` 的 `admin_set_feedback_status()`（SECURITY DEFINER）。⇒ ① v20 的 `REVOKE DELETE` 是空操作；② v20 自检里「feedback UPDATE=true」在 v12 之后不可能成立。因此 checks-02 的 **C28 只做 INFO，不判负**。
4. **v24 的改号残留文案**：`v24:55` 的列注释写「由 v22 补列」，`v24:673` 的 NOTICE 写「v22 自检通过」，门禁 `verify-db-migrations.mjs:964` 起的断言名也仍写 v22。不影响语义；**不改**（改了就等于与已验证文本分叉），只在此登记，免得排查时按 "v22" 去找工单台。
5. **v17 的 §0 自检块**里的期望（「0-A 出 0 行才适用」）是 2026-12-08 的前提。表已在，那段只能当历史判据读，别拿它判断现在。
6. **`service_role` 不在任何静态判据里**（属主恒有权，`has_table_privilege` 读出来必为 true，读不出真实面）。checks-02 因此**不含** service_role 检查；要核它只能连库查 `information_schema.role_table_grants` 并单独解读。

---

## 8. 部署顺序（前端耦合）

- **`orders.plan_days` 必须先于前端**。`src/services/cloudOrders.ts:55` 的 `ORDER_COLUMNS` 固定包含 `plan_days`；列不存在时 PostgREST 整条 SELECT 报 400，会员页订单列表与订阅回放一起变 `db-error`（`cloudOrders.ts:114-117`）。⇒ 先跑 SQL（§V10/§V22），再发前端。
- **v23 的先后都安全**：`src/services/cloudDb.ts:216-222` 在收到 `PGRST202` 时自动退回零参调用，注销不会卡住；但「本轮工单号不被自己的清表删掉」只有 v23 执行后才生效。
- **会员判定只看 `status='paid'` 且未退款**（`src/services/subscription.ts:23-25`）。trial 订单由 §V10 写成 `status='paid', channel='trial'`；checks-02 的 C11 就是在核这条。若你手工补过 `status` 的其它值，前端不认。

---

## 9. 执行完回贴什么

1. `checks-01-before.sql`：**段 A 全表**（8 行）+ **段 C 全表**（9 行）。
2. 每段执行后的控制台结果；尤其 §V22 与 §V24 的 **NOTICE 原文**。
3. `checks-02-after.sql`：**全表 62 行**（含末行 ZZ）。
4. 若任何 FAIL：该行 `id` + `expected` + `actual` + 报错全文。
5. 执行时间、执行角色名（**不要**贴连接串、service key、任何用户数据行）。

拿到这五项才能判定「这条硬门槛过了」；只有 SQL 跑完、没有 checks-02 的 ZZ = PASS，仍算未完成。

---

## 10. 静态核对结果（本机，未连库）

| 检查 | 命令 | 结果 |
|---|---|---|
| 仓库迁移门禁 | `node .tools/verify-db-migrations.mjs`（在 `a50f6b6` 工作树） | **54 项 PASS / 0 FAIL** |
| 包 ≡ 仓库迁移 | `node artifacts/db-migrations-20261212/verify-apply-package.mjs` | **25 项 PASS / 0 FAIL**；127 条语句，包内一条不多一条不少 |
| 核对脚本自身有判别力 | `node artifacts/db-migrations-20261212/.mutate-check.mjs` | **5/5 CAUGHT**（删语句 / 去 `IF NOT EXISTS` / 删 `DROP POLICY` / 改函数体一个词 / 删整段） |
| 自检 SQL 结构 | `node artifacts/db-migrations-20261212/.validate-sql.mjs` | 括号与引号配平；UNION ALL 分支列数 8 / 9 / 61 全部一致 |

**没做的**：没有连接任何数据库、没有执行任何一条 SQL、没有部署、没有 commit/push。
`checks-0*.sql` 也**从未在数据库里跑过**——第一次跑若有语法错误，把报错整行贴回，不要自己改判据。
