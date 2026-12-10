# 用户内容词表：来源、许可证与哈希

`content-safety/` 只放**审计原件、许可证与构建输入**；运行时只从
`src/data/contentSafety/lexicon.json` 读取（该目录只保留这一个 JSON，避免 Taro 的
`import('../data/${name}')` 动态上下文把 `.txt` 当模块解析）。不联网、不请求任何外部接口。
上游原始文件逐字保留在 `content-safety/upstream/`，用于复核字节数与 SHA-256；`lexicon.json`
是按窄口径筛选后的运行时子集，筛选规则见 `content-safety/curation.json` 与本文 §4。

## 1. 上游与固定提交

| 上游 | 固定提交 | 许可证 | 许可证文件 |
|---|---|---|---|
| [konsheng/Sensitive-lexicon](https://github.com/konsheng/Sensitive-lexicon) | `68a595fb24d31bd9f882c081b4252443a69ac57b`（2026-11-07） | MIT，Copyright (c) 2024~2099 Konsheng | `content-safety/licenses/LICENSE-Konsheng-MIT.txt`（全文） |
| [LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words](https://github.com/LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words) | `5faf2ba42d7b1c0977169ec3611df25a3c08eb13`（2020-07-13） | CC-BY-4.0，© 2012–2020 Shutterstock, Inc. | `content-safety/licenses/LICENSE-LDNOOBW-CC-BY-4.0.txt`（全文） |

LDNOOBW 的署名要求（CC-BY-4.0 §3(a)）：本仓在 `README`/发布物中保留
“© 2012–2020 Shutterstock, Inc.，CC-BY-4.0，来源
https://github.com/LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words
（commit `5faf2ba`）”这段署名；仓库内 LICENSE 全文与本文件同时构成适当署名。

## 2. 逐文件哈希与计数（实测，2026-12-10）

| 仓库内文件 | 上游文件 | 字节 | 非空行 | 文件内唯一（trim 后） | SHA-256 |
|---|---|---:|---:|---:|---|
| `content-safety/upstream/konsheng-sexual.txt` | `Vocabulary/色情词库.txt` | 7,596 | 929 | 552 | `9e3a27bf849acb3a907278218cd883c33347edd9f55d7bb26cc4b84bf956bc99` |
| `content-safety/upstream/konsheng-weapons.txt` | `Vocabulary/涉枪涉爆.txt` | 8,824 | 437 | 436 | `b0323790e2e91d6453c944022b90a10aa5110ecfd857c9ec0e84a478e5f9a8fe` |
| `content-safety/upstream/konsheng-extremism.txt` | `Vocabulary/暴恐词库.txt` | 1,941 | 178 | 178 | `16221e4c76641b13513bb8e775840f08716b80dcd285f8cc78fb040314814631` |
| `content-safety/upstream/konsheng-ad.txt` | `Vocabulary/广告类型.txt` | 1,251 | 123 | 120 | `8f3d5451b8392c1a6b629d504e437b92ef1fdb3128581f6362a495d6fec41473` |
| `content-safety/upstream/ldnoobw-zh.txt` | `zh` | 2,675 | 319 | 318 | `a1d9aa037c8b039ef3b40148b3364ce2ca62ce4a955b7082a16ad99f6cbd1bc0` |
| `content-safety/upstream/ldnoobw-en.txt` | `en` | 3,777 | 403 | 403 | `af851ecef1d5f212caba17339b12ac39cc2fef7d78c74876f67237644fcee8bd` |
| **合计** | | **26,064** | **2,389** | **2,007（文件内合计）** | |

- 六个文件逐字删除首行 BOM 前后都保持原字节；上表哈希是对**仓库内文件**直接计算的。
- 合计 2,389 行，按 `trim()` 后跨文件去重 = **1,918 个唯一词**；重复出现 471 次。
- 上一轮报告写“26,070 B”，本轮逐文件相加为 **26,064 B**：差 6 B，属于上一轮汇总时的
  加法误差；逐文件字节数与 SHA-256 与上一轮完全一致，词数 1,918 也一致。
- 上一轮写 gzip 10,834 B；本轮实测有两种口径，均在此登记，避免“只报一个好看的数字”：
  - 六个上游文件原始字节直接拼接（含重复、含原行尾）gzip = **11,210 B**；
  - 去重、排序、每词一行后 gzip = **10,786 B**（原始 22,343 B）。
  差异来自“是否先去重/是否保留原行尾”，不是词表变了。

## 3. 运行时零联网

- `src/contentSafety/*` 只 `import` `src/data/contentSafety/lexicon.json`，不 `fetch`、不 `XMLHttpRequest`、
  不引用任何 `http(s)://`。
- 生成脚本 `.tools/build-content-lexicon.mjs` 只在**构建前**读本地文件；CI 不下载词表。
- 门禁 `.tools/verify-content-safety.mjs` 会 grep 运行时模块，出现网络调用即红。

## 4. 窄口径筛选（`content-safety/curation.json`）

上游词表是“关键词集合”，不是“可逐词直接硬拦的规则”。直接拿 1,918 词做裸匹配会把
“兼职/客服/网络/月经/乳房/成人/炸药（新闻转述）”等正常内容全判违规。因此：

| 类别 | 运行时启用方式 | 未启用/剔除 |
|---|---|---|
| 成人（sexual） | 只启用人工挑出的高置信词（`sexualExplicit` 硬拦、`sexualContext` 需招嫖/交易语境），其余不参与匹配 | 解剖/医学/教育/常见词；1 字词；全部不启用项仍在 `upstream/` 可审计 |
| 暴力违法（illegal） | 启用 `涉枪涉爆` 的 2 字以上词，且必须同时命中“制作/交易/教程”意图；新闻/历史/教育语境放行 | `暴恐词库` **整文件不启用**：178 词大量是宗教/政治指向，按本轮口径不做自动判断 |
| 辱骂（abuse） | 只启用带明确侮辱标记的词（`abuseMarkers`），仅提示、不硬拒 | 医学/解剖/法律/普通词；`成人`/`色情` 改归成人语境 |
| 广告（ad） | 只启用人工挑出的招揽词，且必须“联系方式 + 招揽语义”同时出现；仅社区/昵称 | 政治人名、金融官员姓名、正常客服/淘宝/网络等词不单独触发 |
| 个人信息（pii） | 正则，不进词表；只扫公开面 | 私有记事/日程/记账/购物不扫 |

- `content-safety/curation.json` 里每个被剔除/改归的词都能在上游 1,918 词中找到；生成脚本对“白名单词
  不在上游”会直接失败，防止手写捏造词表。
- 运行时 `lexicon.json` 的 `sourceUniqueCount` 固定为 1,918；`activeCount` 是筛选后的真实值，
  由生成脚本打印、门禁断言。

## 5. 上游原始文件的使用边界

- `content-safety/upstream/` 是**证据与溯源**，不是运行时词表；页面与门禁都不应直接 import 它。
- 仓库是 public（`AGENTS.md:26`）。词表进 git 即公开、可被提取和针对性改写；它是
  “合规地板 + 防漂移”，不是反绕过安全边界。改包/直打接口/旧客户端仍可绕过。
