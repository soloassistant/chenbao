/**
 * mutations-paper-source-pairs.mjs —— `verify:paper-source-pairs` 的变异用例。
 *
 * 打靶对象：`src/data/paperSourcePairs.json`（双源配对登记）。
 *
 * 为什么这份数据也要变异：这条门禁守的是「登记没有自相矛盾」。
 * 如果它恒绿，下列几种数据错误就抓不到：
 *   · 把「发布方 + 镜像」（字节相同）混进双源配对 ⇒ 左手打右手也算核验；
 *   · 两个来源写成同一个 host（其实只有一个来源）；
 *   · 独立再发布的两边被改成同一份文件（sha256 相同）却仍标 independent；
 *   · 发布方佐证混进双源配对（重复计入）。
 *
 * 锚点纪律：`from` 在目标文件里必须**正好出现 1 次**（mutation-verify 会断言）。
 */
export default [
  {
    label: '把一条双源配对的独立性改成「发布方+镜像」（实测 sha256 不同 ⇒ 口径自相矛盾）⇒ B3 必须红',
    file: 'src/data/paperSourcePairs.json',
    from:
      '      "independence": "independent-republish"\n' +
      '    },\n' +
      '    {\n' +
      '      "key": "9702_s26_11_qp",',
    to:
      '      "independence": "publisher-mirror"\n' +
      '    },\n' +
      '    {\n' +
      '      "key": "9702_s26_11_qp",',
    cmd: 'node .tools/verify-paper-source-pairs.mjs'
  },
  {
    label: '把一条双源配对的第二个来源换成**同一个 host**（其实只有一个来源）⇒ B1 必须红',
    file: 'src/data/paperSourcePairs.json',
    from:
      '          "sourceId": "dynamicpapers.com",\n' +
      '          "host": "dynamicpapers.com",\n' +
      '          "url": "https://dynamicpapers.com/wp-content/uploads/2026/11/9709%20Mathematics%20June%202026%20Question%20Paper%20%2011.pdf",',
    to:
      '          "sourceId": "dynamicpapers.com",\n' +
      '          "host": "pastpapers.papacambridge.com",\n' +
      '          "url": "https://dynamicpapers.com/wp-content/uploads/2026/11/9709%20Mathematics%20June%202026%20Question%20Paper%20%2011.pdf",',
    cmd: 'node .tools/verify-paper-source-pairs.mjs'
  },
  {
    label: '把一条双源配对的两边 sha256 改成相同（独立再发布却字节一致 ⇒ 假双源）⇒ B3 必须红',
    file: 'src/data/paperSourcePairs.json',
    from: '"sha256": "ec79869627835e4c73a540286e0cb142985fe2597f30a3e8fe876bca9c130d9f"',
    to: '"sha256": "cfd7a34ea9375093b1e8a556537937efdfb95dc00a79f8adc0694b7e3cca4f62"',
    cmd: 'node .tools/verify-paper-source-pairs.mjs'
  },
  {
    /* ⚠️ 2026-12-10 换靶：判据 C2 从「按 key 判重」改成「按 host 组合判重」
     * （同一份卷可以既有「papacambridge × dynamicpapers 双源配对」（两边字节不同）
     *  又有「官方原件 ≡ papacambridge 发布方佐证」（两边字节相同）—— 两条都是真事实）。
     *  ⇒ 旧变异（改 key）不再能打红 ⇒ 改成「把双源配对的第二个来源换成发布方 host」，
     *     让这对 host 同时出现在配对与佐证里 ⇒ C2 必须红。 */
    label: '把一条双源配对的第二个来源换成发布方 host（与发布方佐证同 host 组合 ⇒ 重复计入双源）⇒ C2 必须红',
    file: 'src/data/paperSourcePairs.json',
    from:
      '          "sourceId": "dynamicpapers.com",\n' +
      '          "host": "dynamicpapers.com",\n' +
      '          "url": "https://dynamicpapers.com/wp-content/uploads/2026/11/9702%20Physics%20June%202026%20Question%20Paper%20%2011.pdf",',
    to:
      '          "sourceId": "www.cambridgeinternational.org",\n' +
      '          "host": "www.cambridgeinternational.org",\n' +
      '          "url": "https://dynamicpapers.com/wp-content/uploads/2026/11/9702%20Physics%20June%202026%20Question%20Paper%20%2011.pdf",',
    cmd: 'node .tools/verify-paper-source-pairs.mjs'
  },
  /* ── 缺口登记（2026-12-10 新增）────────────────────────────────── */
  {
    label: '把一条缺口的 key 改成某条双源配对的 key（缺口卷被当成已核验）⇒ E1 必须红',
    file: 'src/data/paperSourcePairs.json',
    from: '  "gaps": [\n    {\n      "key": "0610_s24_11_qp",',
    to: '  "gaps": [\n    {\n      "key": "9702_s24_11_qp",',
    cmd: 'node .tools/verify-paper-source-pairs.mjs'
  },
  {
    label: '把一条缺口的理由改成没有实测依据（不写 sha256 / 字节）⇒ E2 必须红',
    file: 'src/data/paperSourcePairs.json',
    from: '"reason": "三个 host 提供的文件字节完全相同（sha256 6d08afd8a72a…）',
    to: '"reason": "三个 host 提供的内容相同',
    cmd: 'node .tools/verify-paper-source-pairs.mjs'
  },
  {
    label: '把一条缺口的实测证据改掉（几个 host 的 sha256 不再相同 ⇒ 依据不成立）⇒ E3 必须红',
    file: 'src/data/paperSourcePairs.json',
    from:
      '        "papacambridgeSha256": "6d08afd8a72af954e6761ce9b39713a2f98a377521897f0ec7dc254a4229f32d",\n' +
      '        "secondSha256": "6d08afd8a72af954e6761ce9b39713a2f98a377521897f0ec7dc254a4229f32d"',
    to:
      '        "papacambridgeSha256": "6d08afd8a72af954e6761ce9b39713a2f98a377521897f0ec7dc254a4229f32d",\n' +
      '        "secondSha256": "1111111111111111111111111111111111111111111111111111111111111111"',
    cmd: 'node .tools/verify-paper-source-pairs.mjs'
  },
  {
    label: '把一条缺口的卷号改成已入库的卷（缺口其实已经入库）⇒ E4 必须红',
    file: 'src/data/paperSourcePairs.json',
    // ⚠️ 缺口条目与「发布方佐证」条目的字段形状一样（key/component/session/paper/role）
    //    ⇒ 只锚前四个字段会命中 2 次；必须再带上缺口独有的 `"reason"` 行才唯一。
    from:
      '      "key": "0610_s24_21_qp",\n' +
      '      "component": "0610",\n' +
      '      "session": "s24",\n' +
      '      "paper": "21",\n' +
      '      "role": "qp",\n' +
      '      "subject": "\u751f\u7269",\n' +
      '      "reason": "\u4e09\u4e2a host \u63d0\u4f9b\u7684\u6587\u4ef6\u5b57\u8282\u5b8c\u5168\u76f8\u540c\uff08sha256 3cf62648a2d3',
    to:
      '      "key": "0610_s24_21_qp",\n' +
      '      "component": "9702",\n' +
      '      "session": "s24",\n' +
      '      "paper": "11",\n' +
      '      "role": "qp",\n' +
      '      "subject": "\u751f\u7269",\n' +
      '      "reason": "\u4e09\u4e2a host \u63d0\u4f9b\u7684\u6587\u4ef6\u5b57\u8282\u5b8c\u5168\u76f8\u540c\uff08sha256 3cf62648a2d3',
    cmd: 'node .tools/verify-paper-source-pairs.mjs'
  }
];
