/**
 * build-brand-assets.mjs —— 从唯一源 `src/assets/brand/mark.svg` 生成全部品牌位图/图标。
 *
 * 为什么要有这个脚本：标记要落到 6 个地方（左上角标记、favicon.ico、favicon.svg、
 * apple-touch-icon、manifest 图标、启动页 logo、分享封面），手抄 6 份必然漂移。
 * 这里只认一个源文件，其余全部派生；`--check` 用来在改动后核对有没有忘记重跑。
 *
 * 为什么用本机 Chrome 光栅化：仓库里只有 pngjs/jimp（不能渲 SVG），
 * 且本任务禁止调用外部出图接口。Chrome 是唯一现成的、能按目标像素真实光栅化的工具。
 * ⚠️ 因此**生成的位图必须提交进库**（CI 里没有 Chrome 就不能重跑），
 *    改了 mark.svg 要本地重跑本脚本并一起提交，否则 --check 会红。
 *
 * 用法:
 *   node .tools/build-brand-assets.mjs           # 重新生成
 *   node .tools/build-brand-assets.mjs --check   # 只核对，不一致 exit 1
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME = process.env.CHROME_BIN || 'C:\\Users\\geral\\.agent-browser\\browsers\\chrome-154.0.8037.92\\chrome.exe';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = path.join(ROOT, 'src/assets');
const BRAND = path.join(A, 'brand');
const Jimp = createRequire(path.join(ROOT, 'node_modules/_'))('jimp');
const CHECK = process.argv.includes('--check');

const BRAND_RED = '#C7371A';
const BRAND_RED_DARK = '#A82C13';
const INK = '#1D2129';

const mark = fs.readFileSync(path.join(BRAND, 'mark.svg'), 'utf8');
const glyphGroup = mark.match(/<g id="glyph"[\s\S]*?<\/g>/);
if (!glyphGroup) {
  console.error('[brand] mark.svg 里找不到 <g id="glyph"> —— 生成器靠它提取字形，必须先修这个');
  process.exit(1);
}
const glyphInner = glyphGroup[0].replace(/^<g[^>]*>/, '').replace(/<\/g>$/, '');
const xmlHead = (vb, extra = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}"${extra}>`;

/** 底板 + 字形（rx=0 用于 iOS/manifest：系统自己切圆角） */
function plateSvg({ rx = 28, fill = BRAND_RED, vb = '0 0 96 96', w = 96, h = 96, glyph = glyphInner, glyphFill = '#FFFFFF', transform = '' } = {}) {
  const g = transform ? `<g id="glyph" transform="${transform}" fill="${glyphFill}">${glyph}</g>` : `<g id="glyph" fill="${glyphFill}">${glyph}</g>`;
  return `${xmlHead(vb, ` width="${w}" height="${h}"`)}\n  <rect width="${w}" height="${h}" rx="${rx}" fill="${fill}"/>\n  ${g}\n</svg>\n`;
}

const files = new Map(); // 相对路径 -> Buffer|string

/* ---------- SVG 派生物 ---------- */
const markSvg = plateSvg();
files.set('src/assets/brand/mark.svg', markSvg); // 规范化写回（保证 --check 能比字节）
files.set('src/assets/brand/mark-glyph.svg',
  `${xmlHead('0 0 96 96', ' width="96" height="96"')}\n  <g fill="#FFFFFF">${glyphInner}</g>\n</svg>\n`);
files.set('src/assets/brand/mark-square.svg', plateSvg({ rx: 0 }));
files.set('src/assets/brand/mark-maskable.svg',
  plateSvg({ rx: 0, transform: 'translate(48 48) scale(0.72) translate(-48 -48)' }));
files.set('src/assets/brand/mark-dark.svg', plateSvg({ fill: BRAND_RED_DARK }));
files.set('src/assets/brand/mark-mono-white.svg',
  `${xmlHead('0 0 96 96', ' width="96" height="96"')}\n  <g fill="#FFFFFF">${glyphInner}</g>\n</svg>\n`);
files.set('src/assets/brand/mark-mono-black.svg',
  `${xmlHead('0 0 96 96', ' width="96" height="96"')}\n  <g fill="#111111">${glyphInner}</g>\n</svg>\n`);
files.set('src/assets/favicon.svg',
  `${xmlHead('0 0 96 96')}\n  <rect width="96" height="96" rx="28" fill="${BRAND_RED}"/>\n  <g fill="#FFFFFF">${glyphInner}</g>\n</svg>\n`);
// 启动页 / PRD 里引用的 logo.svg 与 mark.svg 保持同一份（不再维护第二套日出插画）
files.set('src/assets/logo.svg', `${xmlHead('0 0 96 96', ' width="512" height="512"')}\n  <rect width="96" height="96" rx="28" fill="${BRAND_RED}"/>\n  <g fill="#FFFFFF">${glyphInner}</g>\n</svg>\n`);

/* ---------- 光栅化 ---------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brand-build-'));
let seq = 0;
function raster(svg, w, h, bg = 'transparent') {
  const p = path.join(tmp, `r${seq++}.svg`);
  fs.writeFileSync(p, svg, 'utf8');
  const out = path.join(tmp, `r${seq++}.png`);
  const bgColor = bg === 'transparent' ? '00000000' : bg.replace('#', '') + 'ff';
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden;background:${bg}}
img{display:block;width:${w}px;height:${h}px}</style></head><body>
<img src="data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}" width="${w}" height="${h}"></body></html>`;
  const hp = path.join(tmp, `r${seq++}.html`);
  fs.writeFileSync(hp, html, 'utf8');
  const r = spawnSync(CHROME, ['--headless', '--disable-gpu', '--hide-scrollbars', '--no-sandbox',
    '--force-device-scale-factor=1', `--default-background-color=${bgColor}`, `--window-size=${w},${h}`,
    '--virtual-time-budget=1500', `--screenshot=${out}`, 'file:///' + hp.replace(/\\/g, '/')], { encoding: 'utf8' });
  if (r.status !== 0 || !fs.existsSync(out)) throw new Error(`raster failed ${w}x${h}: ${(r.stderr || '').slice(0, 200)}`);
  return fs.readFileSync(out);
}

files.set('src/assets/logo.png', raster(markSvg, 512, 512));
files.set('src/assets/apple-touch-icon.png', raster(files.get('src/assets/brand/mark-square.svg'), 180, 180));
files.set('src/assets/icon-192.png', raster(files.get('src/assets/brand/mark-square.svg'), 192, 192));
files.set('src/assets/icon-512.png', raster(files.get('src/assets/brand/mark-square.svg'), 512, 512));
files.set('src/assets/icon-maskable-512.png', raster(files.get('src/assets/brand/mark-maskable.svg'), 512, 512));

/* ---------- favicon.ico（16/32/48，PNG 负载；Vista 起系统与浏览器都认） ---------- */
const icoSizes = [16, 32, 48];
const icoPngs = icoSizes.map((s) => raster(markSvg, s, s));
function buildIco(pngs, sizes) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
  const entries = Buffer.alloc(16 * pngs.length);
  let offset = 6 + 16 * pngs.length;
  pngs.forEach((png, i) => {
    const b = i * 16;
    entries.writeUInt8(sizes[i] >= 256 ? 0 : sizes[i], b);
    entries.writeUInt8(sizes[i] >= 256 ? 0 : sizes[i], b + 1);
    entries.writeUInt8(0, b + 2); entries.writeUInt8(0, b + 3);
    entries.writeUInt16LE(1, b + 4); entries.writeUInt16LE(32, b + 6);
    entries.writeUInt32LE(png.length, b + 8); entries.writeUInt32LE(offset, b + 12);
    offset += png.length;
  });
  return Buffer.concat([header, entries, ...pngs]);
}
files.set('src/assets/favicon.ico', buildIco(icoPngs, icoSizes));

/* ---------- 分享封面：原始底板（不带动标记）+ 左上角锁定版 ---------- */
// 为什么留一份 base：本脚本必须**幂等**。直接读 share-cover 自己的输出会在每次重跑时
// 往同一位置叠第二个标记；底板单独存一份，输出永远由 base 派生。
const lockupPath = path.join(BRAND, 'lockup.svg');
if (fs.existsSync(lockupPath)) {
  const lockup = fs.readFileSync(lockupPath, 'utf8');
  const lw = 268;
  const lh = Math.round((lw * 96) / 292);
  const lockupPng = raster(lockup, lw, lh);
  const cover = await Jimp.read(path.join(BRAND, 'share-cover-base.png'));
  const badge = await Jimp.read(lockupPng);
  cover.composite(badge, 44, 40);
  // PNG 重编码后 566 KB（原图 227 KB 是调色板优化过的，仓里没有 pngquant 一类工具）；
  // 封面只在分享时拉取，转 JPEG q92 ≈ 90 KB，肉眼无差。
  cover.quality(92);
  files.set('src/assets/share-cover.jpg', await cover.getBufferAsync(Jimp.MIME_JPEG));
}

/* ---------- 组件用的 mask（小程序 WXSS 不收本地 svg，必须 data-URI） ---------- */
const glyphSvg = files.get('src/assets/brand/mark-glyph.svg');
const scss = `// 由 .tools/build-brand-assets.mjs 生成，勿手改。
// 源：src/assets/brand/mark-glyph.svg（与 mark.svg 同一套坐标，viewBox 96×96）。
// 为什么是 mask 而不是 <img>/内联 <svg>：小程序 WXML 没有 SVG DOM，内联 svg 不渲染；
// PNG 拿不到主题色。mask 只认 alpha，颜色交给 background-color（与 NavIcon 同一套做法）。
.glyph {
  width: 100%;
  height: 100%;
  background-color: #fff;
  -webkit-mask-image: url("data:image/svg+xml;base64,${Buffer.from(glyphSvg, 'utf8').toString('base64')}");
  mask-image: url("data:image/svg+xml;base64,${Buffer.from(glyphSvg, 'utf8').toString('base64')}");
  -webkit-mask-size: 100% 100%;
  mask-size: 100% 100%;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-position: center;
}
`;
files.set('src/styles/brand-mark.module.scss', scss);

/* ---------- 落盘 / 核对 ---------- */
let diff = 0;
for (const [rel, content] of files) {
  const abs = path.join(ROOT, rel);
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  const old = fs.existsSync(abs) ? fs.readFileSync(abs) : null;
  const same = old && old.equals(buf);
  if (CHECK) {
    if (!same) { console.error(`[brand:check] 与源不一致：${rel}`); diff++; }
    continue;
  }
  if (!same) {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, buf);
    console.log(`[brand] 写入 ${rel} ${buf.length}B`);
  }
}
if (CHECK) {
  if (diff) { console.error(`[brand:check] ${diff} 个派生文件过期 —— 跑 node .tools/build-brand-assets.mjs`); process.exit(1); }
  console.log(`[brand:check] OK ${files.size} 个派生文件与 mark.svg 一致`);
} else {
  console.log(`[brand] 完成：${files.size} 个文件`);
}
fs.rmSync(tmp, { recursive: true, force: true });
void INK;

