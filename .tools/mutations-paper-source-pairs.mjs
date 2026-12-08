/**
 * mutations-paper-source-pairs.mjs —— `verify:paper-source-pairs` 的变异用例。
 *
 * 打靶对象：`src/data/paperSourcePairs.json`（双源配对登记）。
 *
 * 为什么这份数据也要变异：这条门禁守的是「登记没有自相矛盾」。
 * 如果它恒绿，下列三种数据错误就抓不到：
 *   · 把「发布方 + 镜像」（字节相同）混进双源配对 ⇒ 左手打右手也算核验；
 *   · 把独立再发布的两边改成同一份文件（sha256 相同）却仍标 independent；
 *   · 两个来源写成同一个 host（其实只有一个来源）。
 */
export default [
  {
    label: '把一条双源配对的独立性改成「发布方+镜像」（实测 sha256 不同 ⇒ 口径自相矛盾）⇒ B3 必须红',
    file: 'src/data/paperSourcePairs.json',
    from: '"independence": "independent-republish"',
    to: '"independence": "publisher-mirror"',
    cmd: 'node .tools/verify-paper-source-pairs.mjs'
  },
  {
    label: '把一条双源配对的第二个来源换成**同一个 host**（其实只有一个来源）⇒ B1 必须红',
    file: 'src/data/paperSourcePairs.json',
    from: '"host": "dynamicpapers.com",\n        "url": "https://dynamicpapers.com/wp-content/uploads/2026/11/9709%20Mathematics%20June%202026%20Question%20Paper%20%2011.pdf"',
    to: '"host": "pastpapers.papacambridge.com",\n        "url": "https://dynamicpapers.com/wp-content/uploads/2026/11/9709%20Mathematics%20June%202026%20Question%20Paper%20%2011.pdf"',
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
    label: '把一条发布方佐证的两边 sha256 改不同（口径反了 ⇒ 其实不是同一份文件）⇒ C1 必须红',
    file: 'src/data/paperSourcePairs.json',
    from: '"sha256": "3f974ef05f6a',
    to: '"sha256": "000000000000',
    cmd: 'node .tools/verify-paper-source-pairs.mjs'
  }
];
