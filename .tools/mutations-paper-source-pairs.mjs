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
    label: '把一条发布方佐证改成与双源配对同名（重复计入双源）⇒ C2 必须红',
    file: 'src/data/paperSourcePairs.json',
    from: '"key": "9709_s24_11_qp",',
    to: '"key": "9709_s26_11_qp",',
    cmd: 'node .tools/verify-paper-source-pairs.mjs'
  }
];
