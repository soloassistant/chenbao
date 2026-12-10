/**
 * 变异用例：证明「晨报课堂是本仓自有的」这条门禁**有判别力**。
 *
 * 2026-11-27 新增。这条门禁守的是**事实**（课堂副本没有外部品牌、指向晨报自己的云环境、
 * 入口走本地、三张表有 DDL）—— 如果断言写得太浅，改回去也没人发现 ⇒ 必须用变异证明。
 *
 * 契约同 mutations-*.mjs：从正例出现一次 / 目标文件无未提交改动 / 基线绿。
 */
export default [
  {
    // 云环境指回外部课堂环境 ⇒ 课堂又变成"别人的账号、别人的 LLM、别人的数据"
    label: '课堂副本的云环境指回外部课堂环境',
    file: 'src/classroom/js/app.js',
    from: "  endpoint: 'https://48f86dcd48e3462dbe897b5fce534551.app.workbuddy.host',",
    to: "  endpoint: 'https://ai-tutor-live.app.workbuddy.host', /* MUT */",
    cmd: 'node .tools/verify-classroom-copy.mjs'
  },
  {
    // 品牌漏回外部产品 ⇒ 仓里出现半个外部品牌
    label: '课堂副本里混进外部品牌字样',
    file: 'src/classroom/index.html',
    from: '<title>晨报课堂 · AI 一对一直播课</title>',
    to: '<title>灵犀课堂 · AI 一对一直播课</title>',
    cmd: 'node .tools/verify-classroom-copy.mjs'
  },
  {
    // ASCII 标识符漏回（它自己的 localStorage 键）⇒ 抄进来还挂着外部产品的痕迹
    label: '课堂副本里混进外部产品的存储键（lingxi_*）',
    file: 'src/classroom/js/app.js',
    from: "const CONSENT_KEY = 'chenbao_consent_v1';",
    to: "const CONSENT_KEY = 'lingxi_consent_v1'; /* MUT */",
    cmd: 'node .tools/verify-classroom-copy.mjs'
  },
  {
    // 构建不再把副本带进 dist ⇒ 学习页入口点了 404
    label: '构建不再复制课堂副本（入口点了 404）',
    file: '.tools/copy-assets.js',
    from: '  copyClassroom();',
    to: '  /* MUT: classroom not copied */',
    cmd: 'node .tools/verify-classroom-copy.mjs'
  },
  {
    // 入口改回外部域 ⇒ 用户又被送去别人的站点
    label: '入口改回外部课堂域名',
    file: 'src/config/partners.ts',
    from: "export const CLASSROOM_H5_PATH = '/classroom/index.html';",
    to: "export const CLASSROOM_H5_PATH = 'https://bb6ae4d03fbd4b109cbbe6dbbc84502d.app.workbuddy.host/'; /* MUT */",
    cmd: 'node .tools/verify-classroom-copy.mjs'
  },
  {
    // 课堂又去外部 CDN 拉脚本 ⇒ CSP 放行外部源、大陆网络下拉不到
    label: 'pptxgenjs 改回外部 CDN',
    file: 'src/classroom/index.html',
    from: '<script src="vendor/pptxgen.bundle.js"',
    to: '<script src="https://cdn.jsdelivr.net/npm/pptxgenjs@3.12.0/dist/pptxgen.bundle.js" /* MUT */',
    cmd: 'node .tools/verify-classroom-copy.mjs'
  },
  {
    // 返回晨报的入口被摘掉 ⇒ 用户进去只能靠浏览器后退
    label: '课堂摘掉「返回晨报」入口',
    file: 'src/classroom/index.html',
    from: 'id="btn-back-chenbao"',
    to: 'id="btn-back-removed" /* MUT */',
    cmd: 'node .tools/verify-classroom-copy.mjs'
  },
  {
    // 配色退回外部产品的冷蓝白 ⇒ 课堂又长得像别人的产品
    label: '课堂底色退回外部产品的冷蓝白',
    file: 'src/classroom/css/style.css',
    from: '  --bg: #faf6f0;',
    to: '  --bg: #F6F7FB; /* MUT */',
    cmd: 'node .tools/verify-classroom-copy.mjs'
  },
  {
    // 本地化文件没进白名单 ⇒ 构建后 404，导出 PPT 静默失效
    label: 'pptxgenjs 漏出复制白名单',
    file: '.tools/copy-assets.js',
    from: "    'vendor/pptxgen.bundle.js'",
    to: "    'vendor/pptxgen-missing.js' /* MUT */",
    cmd: 'node .tools/verify-classroom-copy.mjs'
  }
];
