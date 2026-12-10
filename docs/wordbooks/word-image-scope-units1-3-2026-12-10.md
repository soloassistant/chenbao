# 词图扩到「前 3 单元」：口径核对与图源阻塞（2026-12-10）

> 数据源：`src/assets/wordbooks/cet4.json`（四级核心 5163 词，40 词/单元，按 ECDICT 词频排序）
> 已有配图：`src/data/wordImages.ts` 24 词 / 797 KB（Pexels 19 + 生成 5）
> 本文是口径核对记录，不是配图成果：本轮没有新增任何图片，原因见 §4。

## 一、结论（先看这四条）

1. **前 3 单元不是「还差 96 张」，是「120 张，且大半配不出」。** 这 120 词是词频序最前的 `say / go / get / all / make / know / up / time …`，名词 70 个里绝大多数是 `time / way / thing / life / world / fact` 这类抽象名词。
2. **已有 24 张与这 120 词零重叠。** 24 词（umbrella / airport / hospital …）在四级册 1–3 单元命中 0 个；在雅思册只命中 `teacher`、`market`（unit 3）。所以「120 − 24 = 96」不成立，当前口径下缺口是 120。
3. **按「不许抽象凑数、同单元不许撞图」逐词判过，1–3 单元能配的只有 25 个**（清单见 §2）。1–3 单元里挤着 8 个时间词（time / year / day / week / month / today / night / now）、6 个人物词（man / woman / child / people / family / mother）、5 个地点词（school / company / government / home / room），同簇里只能各留一个，其余配任何实拍或生成图都会撞车或放之四海皆准。
4. **图源在本机全部不可用**（Pexels 网页 403、API 401、其他免授权图库超时；图像生成 402 欠额度；`web_search` 也已 402「套餐余额用尽」）。本轮无法产出合规图片，细节与证据见 §4。

## 二、前 3 单元实际是哪 120 词

**Unit 1（40）**：say / go / get / all / make / know / up / time / year / think / some / people / take / out / see / come / now / like / want / way / look / new / day / use / man / find / thing / give / well / tell / back / any / good / woman / life / child / work / down / call / world

**Unit 2（40）**：school / try / ask / need / feel / state / never / become / high / something / family / leave / put / old / mean / keep / student / let / great / big / group / begin / seem / country / help / talk / turn / problem / every / start / hand / american / show / part / against / place / case / week / company / system

**Unit 3（40）**：each / right / program / hear / question / play / government / run / small / number / off / always / move / night / live / point / believe / hold / today / bring / happen / without / large / million / home / water / room / write / mother / area / national / money / story / young / fact / month / different / lot / study / book

词性分布：n. 70 / a. 20 / vt. 14 / vi. 6 / v. 3 / adv. 3 / pron. 2 / prep. 2。

### 判定口径（三条，缺一不算「可配」）

1. 词义能落成**单一、可辨的具体物象**（不是「一张放到哪个词上都成立」的风景/人群）；
2. 与**同一单元**里已入选的图**不撞车**（同一道图片题的 4 个选项都来自本单元词池）；
3. 不用单字母方块、纯色、图标凑数。

### 可配 25 个（拟用画面已定，拿到图源即可一张张落）

| 单元 | 词 | 拟用画面 | 与同单元谁区分 |
|---|---|---|---|
| 1 | time | 墙上的圆形挂钟 | 与 day 的日光天空区分 |
| 1 | day | 日出/白昼天空 | 同上 |
| 1 | people | 街上一群人（>5 人） | 与 man/woman/child 单人区分 |
| 1 | man | 单人男性肖像 | 人物四选一靠性别/年龄区分 |
| 1 | woman | 单人女性肖像 | 同上 |
| 1 | child | 小孩单人 | 同上 |
| 1 | call | 手持手机打电话 | 与其余 7 张无重叠物象 |
| 1 | world | 地球仪 | 同上 |
| 2 | school | 校门/教学楼外景 | 与 company 的玻璃写字楼区分 |
| 2 | family | 家庭合影（多人不同年龄） | 与 student 单人区分 |
| 2 | student | 背书包的学生 | 同上 |
| 2 | hand | 手部特写 | 与 family 合影区分 |
| 2 | week | 七日日历/周计划 | 与 unit 1 的 time 不同单元，不共题 |
| 2 | company | 写字楼外景 | 与 school 区分 |
| 3 | government | 政府大楼（新古典柱廊） | 与 home/room 区分 |
| 3 | run | 跑步中的人 | 与其余 10 张区分 |
| 3 | night | 夜景/夜空 | 与 home 区分 |
| 3 | home | 独栋房屋外景 | 与 room 室内区分 |
| 3 | water | 倒水/水面特写 | 同上 |
| 3 | room | 客厅室内 | 与 home 区分 |
| 3 | write | 手握笔写字 | 与 book 区分 |
| 3 | mother | 抱孩子的母亲 | 与 write/book 区分 |
| 3 | money | 纸币硬币 | 同上 |
| 3 | month | 月历页 | 与 unit 2 的 week 不同单元 |
| 3 | book | 摊开的书 | 与 write 区分 |

### 不出图 95 个（原因）

- **无单一可辨物象（93）**：say、go、get、all、make、know、up、year、think、some、take、out、see、come、now、like、want、way、look、new、use、find、thing、give、well、tell、back、any、good、life、work、down、try、ask、need、feel、state、never、become、high、something、leave、put、old、mean、keep、let、great、big、begin、seem、country、help、talk、turn、problem、every、start、american、show、part、against、place、case、system、each、right、program、hear、question、play、small、number、off、always、move、live、point、believe、hold、today、bring、happen、without、large、million、area、national、story、young、fact、different、lot。
  这些是动词/介词/代词/副词/形容词与抽象名词：把它们配成图，要么 4 个选项看起来一样（say/tell/talk），要么一张图同时成立在 3 个词上（way/road/path）。
- **有物象但与同单元更贴切的词撞车，让位（2）**：group（让给 family 与 unit 1 的 people 的人群布景）、study（让给同单元的 book 与 write）。

> 95 个词不出图不是漏做：闯关页对没有图的词**自动跳过图片题**、改考拼写/听音/例句（`canAsk` 逻辑），这是仓库既定行为。

## 三、与已有 24 张去重

| 口径 | 命中 | 说明 |
|---|---|---|
| 四级册 unit 1–3 | 0 / 24 | 24 张全是具体场景词，词频序排在后面 |
| 雅思册 unit 1–3 | 2 / 24 | teacher、market（都在 unit 3） |
| 四级册全书任意单元 | 23 / 24 | 只有 `umbrella` 不在四级册 |

注：`imageOf(term)` 是全局按词查表，所以这 24 张图在词书里出现在哪个单元就生效哪个单元——但它们都不在 1–3 单元。

## 四、图源实测（2026-12-10，本机直连）

| 通道 | 结果 | 证据 |
|---|---|---|
| `www.pexels.com` 搜索页 | 403 Cloudflare 人机验证 | 直连返回 403；server reader 也只拿到「正在进行安全验证」 |
| `images.pexels.com` 直链 | 200，可按照片 ID 取图 | 例如 `photos/30117002/pexels-photo-30117002.jpeg` 510 KB |
| `api.pexels.com/v1/search` | 401，需 API key | 本机与仓库均无该 key（`.env.local` 只有 CODEFIX 三项） |
| `web_search` 找 Pexels 照片页 | 命中率低且常给错词 | 12 次查询里 3 次命中（dog / cake）；`apple` 返回菠萝与苹果派、`cheese` 返回摩天轮、`milk` 返回猫 |
| `unsplash.com` / `pixabay.com` / `stocksnap.io` / `burst.shopify.com` / `api.openverse.org` / `commons.wikimedia.org` | 超时或 401/403 | 逐个直连测试 |
| `cn.bing.com` 图片检索 | 200，但 `site:pexels.com` 被忽略，返回结果来自 veecteezy / 知乎 / pixso 等站 | 解析 23–29 条结果块，`purl` 无一条 pexels.com |
| 图像生成 `connector__matrix__generate_image` | 402 | “image generation needs at least 100 credits … available before it starts (1 paid image)” |
| `web_search`（找 Pexels 照片 ID 的唯一通道） | 402 | “the user's plan balance has run out … top up (recharge) your account”（套餐余额用尽，非限流） |
| 现成数据集 `designfuchen/word-atlas`（词光，CC BY 4.0，7298 词插画） | 可下载，但口径不符 | 1:1 方图、512 px、插画风；裁成 16:9 会切掉构图，与已有 24 张实拍风格冲突 |

结论：**本轮拿不到任何可商用、可逐张署名的图片**。不抓搜索引擎图片这条底线没有破——上面的 Bing/搜索只用来找 Pexels 照片 ID，图片本体一律从 `images.pexels.com` 取。

**当前真正卡住的是账号套餐余额**：`web_search` 与图像生成同时返回 402，且都注明「重试无用，需充值」。`api.pexels.com` 不受影响（本机可达，只缺 key），所以「Pexels API key」这条路即使余额还没充也能跑。

## 五、解锁后的体积测算（实测，不是估）

拿 3 张 Pexels 原图按 720×405 居中裁切后编码（Pillow `method=6`）：

| 规格 | 3 张实测 | 96 张推算 | 25 张（前 3 单元上限） | 整包 10.48 MB → |
|---|---|---|---|---|
| 720×405 q78（与现有 24 张同参） | 18 / 30 / 36 KB | ≈ 2.7 MB | ≈ 0.66 MB | 96 张 ≈ 13.2 MB（+26%）／25 张 ≈ 11.1 MB（+6%） |
| 720×405 q72 | 15 / 25 / 30 KB | ≈ 2.2 MB | ≈ 0.56 MB | 96 张 ≈ 12.7 MB（+21%）／25 张 ≈ 11.0 MB（+5%） |
| 720×405 q65 | 13 / 22 / 27 KB | ≈ 2.0 MB | ≈ 0.50 MB | 96 张 ≈ 12.5 MB（+19%）／25 张 ≈ 11.0 MB（+5%） |
| 640×360 q72 | 12 / 20 / 25 KB | ≈ 1.8 MB | ≈ 0.46 MB | 96 张 ≈ 12.3 MB（+17%）／25 张 ≈ 10.9 MB（+4%） |

建议 **720×405 q72**：尺寸与现有 24 张一致，均值 23 KB。守前 3 单元时 25 张只加约 **0.56 MB**（整包 +5%），对发布包几乎无感；95 个词不出图，不背这块重量。

## 六、可配图的 96 词候选（跨单元口径，全部在四级册内）

> 只有 `hand`(unit 2)、`money`(unit 3) 落在前 3 单元；其余分布在第 4–122 单元。用它换「前 3 单元」口径时，前 3 单元的覆盖率几乎为零，这点必须先认。

- 动物：dog(15)、cat(36)、horse(26)、sheep(77)、elephant(78)、tiger(95)、rabbit(79)、butterfly(85)、bee(77)、snake(67)、whale(77)、giraffe(122)
- 食物：apple(53)、banana(82)、orange(61)、egg(28)、bread(43)、milk(41)、cake(51)、cheese(43)、potato(45)、tomato(48)、carrot(82)、lemon(62)
- 家居物件：door(6)、table(10)、chair(19)、bed(13)、sofa(84)、lamp(73)、clock(52)、key(22)、mirror(38)、spoon(78)、fork(71)、knife(45)、cup(15)、bottle(35)、candle(73)、broom(114)
- 衣物：shirt(36)、shoe(29)、hat(41)、dress(29)、coat(45)、sock(77)、glove(61)、scarf(97)、ring(34)、watch(5)
- 器物工具：telephone(38)、computer(11)、television(16)、scissors(112)、hammer(98)、ladder(80)、rope(64)、balloon(84)、kite(114)
- 交通：car(4)、bus(30)、plane(23)、ship(25)、truck(25)、helicopter(61)、motorcycle(96)
- 地点：school(2)、park(67)、farm(26)、village(25)、city(5)、beach(39)、island(31)、forest(22)、field(8)、castle(94)
- 自然：sun(25)、moon(49)、star(10)、cloud(39)、rain(32)、snow(36)、tree(11)、flower(30)、leaf(32)、rainbow(105)
- 乐器：guitar(69)、piano(64)、violin(101)、drum(75)
- 人体/杂项：eye(4)、ear(27)、hand(2)、money(3)、football(31)、mushroom(77)

合计 96 个，逐个核过在 `cet4.json` 里存在，且两两之间没有「同物异名」对（car/bus/truck 属不同车种，已在类别内控）。

## 七、解锁路径（按代价从低到高）

1. **Pexels API key**（免费注册，200 次/小时）：`api.pexels.com` 本机可达且不吃套餐余额，只缺 key。有 key 后按 §2 的 25 词（含拟用画面）跑一遍搜索 → 取 `src.large2x` → 裁 16:9 → WebP q72 → 登记 `photographer` / `url`，一轮出完。
2. **充值/恢复套餐余额**：`web_search` 与图像生成都会恢复。前者可回到「搜照片页取 ID」的老路（命中率约 1/4，仍需逐张筛）；后者能直接生成，但与已有 24 张实拍不同源。
3. **改口径（已证伪，仅备案）**：想靠「跨单元挑 120 个具体词」凑满 120 张（§6 清单），前 3 单元几乎零覆盖，与用户 15:09 定的「仅限前 3 单元」冲突。

按用户「仅限前 3 单元」的定调，**上限就是 25 张**，不存在 96 张或 120 张的做法；剩下 95 个词在现有政策下本就该走拼写/听音/例句题。

## 八、本轮边界与门禁

- 未改：词汇闯关 UI 组件与文案、`src/utils/sm2.ts`、学习页其它区块、任何词表数据。
- 门禁（本分支基线，未因本轮改动而变化）：
  - `node .tools/report-word-images.mjs` → 27 条断言全过，24 张 797 KB
  - `node .tools/verify-word-drill.mjs` → 21 条断言全过
