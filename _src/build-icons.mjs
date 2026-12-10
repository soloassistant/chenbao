#!/usr/bin/env node
/**
 * build-icons.mjs —— 线稿图标生成与校验（2026-12-10）
 *
 * 输入只有一份：`_src/icons.json`（24 网格 / 描边 1.5 / 圆头的几何）。
 * 产出两类：
 *   ① `src/styles/nav-icons.module.scss`：CSS mask 用的 base64 data-URI（H5 与小程序 WebView 共用，
 *      遮罩只认 alpha，颜色交给 `background-color: currentColor`，深色档随令牌翻转，不写死色值）；
 *   ② `assets/tabbar-png/*.png`：微信原生 tabBar 只吃图片，按同一套几何离屏渲染成 162×162 两态。
 *      尺寸沿用仓库既有 tabBar 图的实际尺寸（162 = 81 的 2 倍），颜色从 `src/app.config.ts`
 *      的 tabBar.color / selectedColor 读 —— 色值不在本链路里再写一遍。
 *
 * 为什么用 Chrome 离屏渲染而不是引一个 SVG 栅格库：仓里没有 sharp/resvg/pngjs，装一个只为一件事
 * 就多一份依赖；Chrome 是门禁本来就要用的东西（.tools/lib/chrome.mjs 已有唯一的解析口径），
 * 且它渲染出来的就是浏览器最终给用户看的那一份，不存在"库里画的和屏上不一样"。
 *
 * ⚠️ 本机 Chrome 写不了含中文的目标路径（实测 --screenshot 到 D:\Agent\晨报\... 静默 exit 0 且不落文件），
 *    所以所有临时文件/截图都落在 os.tmpdir()（ASCII），再由 Node 拷进仓库。
 *
 * 用法:
 *   node _src/build-icons.mjs            生成 CSS + PNG
 *   node _src/build-icons.mjs --check    只校验（页头冻结、几何边界、产物是否与源头一致），不写文件
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolveChrome } from '../.tools/lib/chrome.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SPEC_FILE = path.join(ROOT, '_src', 'icons.json');
const CSS_OUT = path.join(ROOT, 'src', 'styles', 'nav-icons.module.scss');
const HEADER_SCSS = path.join(ROOT, 'src', 'pages', 'briefing', 'index.module.scss');
const NAV_ICON_TSX = path.join(ROOT, 'src', 'components', 'NavIcon', 'index.tsx');
const APP_CONFIG = path.join(ROOT, 'src', 'app.config.ts');
const CHECK_ONLY = process.argv.includes('--check');

const SPEC = JSON.parse(fs.readFileSync(SPEC_FILE, 'utf8'));
const GRID = SPEC.grid;
const errors = [];
const info = [];
const fail = (msg) => errors.push(msg);

/* ---------- 几何 → SVG ---------- */

function pathTag(p, stroke) {
  if (typeof p === 'string') return `<path d="${p}"/>`;
  // 实心段（页头音频停止的方块）：遮罩里必须是不透明实心，故 fill 与 stroke 同色、不描边
  return `<path d="${p.d}" fill="${stroke}" stroke="none"/>`;
}

function serializeSvg(glyph, stroke) {
  const head =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${GRID.size}" height="${GRID.size}" ` +
    `viewBox="0 0 ${GRID.size} ${GRID.size}" fill="none" stroke="${stroke}" ` +
    `stroke-width="${GRID.strokeWidth}" stroke-linecap="${GRID.strokeLinecap}" ` +
    `stroke-linejoin="${GRID.strokeLinejoin}">`;
  return head + glyph.paths.map((p) => pathTag(p, stroke)).join('') + '</svg>';
}

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

/* ---------- 静态校验 ---------- */

const PATH_CHARS = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+-]+$/;

for (const [key, glyph] of Object.entries(SPEC.glyphs)) {
  if (!glyph.label) fail(`${key}: 缺 label`);
  if (!Array.isArray(glyph.paths) || glyph.paths.length === 0) fail(`${key}: 没有 paths`);
  for (const p of glyph.paths) {
    const d = typeof p === 'string' ? p : p && p.d;
    if (typeof d !== 'string' || !/^[Mm]/.test(d)) fail(`${key}: path 必须以 M/m 开头 —— ${String(d).slice(0, 24)}`);
    else if (!PATH_CHARS.test(d)) fail(`${key}: path 含非法字符 —— ${d.slice(0, 24)}`);
  }
}

if (GRID.size !== 24) fail(`网格必须是 24，实际 ${GRID.size}`);
if (GRID.strokeWidth !== 1.5) fail(`描边必须是 1.5，实际 ${GRID.strokeWidth}`);
if (GRID.strokeLinecap !== 'round' || GRID.strokeLinejoin !== 'round') fail('端点/连接必须是 round');

/* ---------- 页头冻结校验 ----------
   页头四枚（五张 SVG，音频两态）已在 c2b2a91 核过。这里的判据不是"看着一样"，
   而是：把 icons.json 的几何重新序列化成 base64，与 scss 里那一段逐字节比对。
   谁把页头改坏、或改了 icons.json 却没同步页头，都会在这里红。 */
const headerCss = fs.readFileSync(HEADER_SCSS, 'utf8');
const frozen = [];

for (const [key, glyph] of Object.entries(SPEC.glyphs)) {
  if (!glyph.headerClass) continue;
  const block = new RegExp(`\\.${glyph.headerClass}\\s*\\{([\\s\\S]*?)\\}`).exec(headerCss);
  if (!block) {
    fail(`页头冻结：找不到 .${glyph.headerClass} 的样式块`);
    continue;
  }
  const found = [...block[1].matchAll(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/g)].map((m) => m[1]);
  if (found.length !== 2) fail(`页头冻结：.${glyph.headerClass} 期望 2 条 base64（-webkit + 标准），实际 ${found.length}`);
  const expect = b64(serializeSvg(glyph, '#000'));
  const same = found.length > 0 && found.every((x) => x === expect);
  if (!same) fail(`页头冻结：.${glyph.headerClass} 的 base64 与 icons.json 不一致 —— 页头被改动或几何未同步`);
  if (found.length === 2 && found[0] !== found[1]) fail(`页头冻结：.${glyph.headerClass} 两条 base64 不一致`);
  frozen.push({ key, cls: glyph.headerClass, bytes: serB64Len(expect), ok: same });
}

function serB64Len(x) {
  return Buffer.from(x, 'base64').length;
}

/* ---------- PNG 编解码（8bit / 非隔行 / RGB·RGBA） ---------- */

function decodePng(buf) {
  if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('不是 PNG');
  let pos = 8;
  let idat = Buffer.alloc(0);
  let w = 0;
  let h = 0;
  let colorType = 0;
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString('latin1');
    const chunk = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = chunk.readUInt32BE(0);
      h = chunk.readUInt32BE(4);
      const depth = chunk[8];
      colorType = chunk[9];
      if (depth !== 8) throw new Error(`仅支持 8bit，实际 ${depth}`);
      if (chunk[12] !== 0) throw new Error('不支持隔行 PNG');
    } else if (type === 'IDAT') {
      idat = Buffer.concat([idat, chunk]);
    } else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`不支持的色彩类型 ${colorType}`);
  const raw = zlib.inflateSync(idat);
  const stride = w * channels;
  const out = Buffer.alloc(h * stride);
  let prev = Buffer.alloc(stride);
  let p = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[p++];
    const line = Buffer.from(raw.subarray(p, p + stride));
    p += stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? line[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      if (f === 1) line[i] = (line[i] + a) & 0xff;
      else if (f === 2) line[i] = (line[i] + b) & 0xff;
      else if (f === 3) line[i] = (line[i] + ((a + b) >> 1)) & 0xff;
      else if (f === 4) {
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        line[i] = (line[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
    }
    line.copy(out, y * stride);
    prev = line;
  }
  return { width: w, height: h, channels, data: out };
}

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** RGBA → PNG（无滤波，alpha 直通）。只用于把 Chrome 的整张截图切成一张张小图。 */
function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function inkStats(img, x0 = 0, y0 = 0, cw = img.width, chh = img.height) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  let ink = 0;
  for (let y = y0; y < y0 + chh; y++) {
    for (let x = x0; x < x0 + cw; x++) {
      const a = img.channels === 4 ? img.data[(y * img.width + x) * img.channels + 3] : 255;
      if (a > 16) {
        ink++;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { minX, minY, maxX, maxY, ink, coverage: ink / (cw * chh) };
}

/* ---------- Chrome 离屏渲染 ---------- */

const CHROME = process.env.CHROME_BIN || resolveChrome();
if (!CHROME) fail('找不到 Chrome（设 CHROME_BIN 或装到默认路径）');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nav-icons-'));

function shoot(html, w, h, tag, scale = 1) {
  const htmlPath = path.join(TMP, `${tag}.html`);
  const pngPath = path.join(TMP, `${tag}.png`);
  const udd = path.join(TMP, `ud-${tag}`);
  fs.writeFileSync(htmlPath, html, 'utf8');
  const res = spawnSync(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--no-proxy-server',
      '--hide-scrollbars',
      '--force-device-scale-factor=' + scale,
      `--window-size=${w},${h}`,
      // 透明底：tabBar 的 PNG 必须能压在任意底色上，白色方角会把 tabBar 的圆角/底色卡得很硬
      '--default-background-color=00000000',
      `--user-data-dir=${udd}`,
      `--screenshot=${pngPath}`,
      '--virtual-time-budget=800',
      pathToFileURL(htmlPath).href
    ],
    { stdio: 'ignore', timeout: 90_000 }
  );
  if (!fs.existsSync(pngPath)) {
    throw new Error(`Chrome 没写出截图（exit=${res.status}）：${tag}`);
  }
  return fs.readFileSync(pngPath);
}

function cellHtml({ cell, cols, rows, bg, glyphs }) {
  const cells = glyphs
    .map(
      (g) =>
        `<div class="c"><svg xmlns="http://www.w3.org/2000/svg" width="${cell}" height="${cell}" ` +
        `viewBox="0 0 ${GRID.size} ${GRID.size}" fill="none" stroke="${g.stroke}" ` +
        `stroke-width="${GRID.strokeWidth}" stroke-linecap="${GRID.strokeLinecap}" ` +
        `stroke-linejoin="${GRID.strokeLinejoin}">` +
        g.glyph.paths.map((p) => pathTag(p, g.stroke)).join('') +
        '</svg></div>'
    )
    .join('');
  return (
    `<html><head><style>html,body{margin:0;padding:0;background:${bg}}` +
    `.g{display:grid;grid-template-columns:repeat(${cols},${cell}px);grid-auto-rows:${cell}px}` +
    `.c{display:flex;align-items:center;justify-content:center}</style></head>` +
    `<body><div class="g">${cells}</div></body></html>`
  );
}

/* ---------- ① 几何边界：渲染一次总览图，逐格量墨迹包围盒 ----------
   不靠"看着没出框"：把 17 枚按 96px 渲染，逐格量 alpha>16 的包围盒，换算回 24 网格。
   判据：包围盒必须落在 [0.6, 23.4]（1.5 描边的半宽 0.75，留 0.15 余量），
   宽高 ≥ 8（小到认不出的抽象），墨迹占比 3%–40%（空洞或糊成一团）。 */
const genEntries = Object.entries(SPEC.glyphs).filter(([, g]) => g.generated !== false);

if (CHROME) {
  const CELL = 96;
  const COLS = 6;
  const ROWS = Math.ceil(genEntries.length / COLS);
  const sheet = decodePng(
    shoot(
      cellHtml({
        cell: CELL,
        cols: COLS,
        rows: ROWS,
        bg: 'transparent',
        glyphs: genEntries.map(([, g]) => ({ glyph: g, stroke: '#000' }))
      }),
      COLS * CELL,
      ROWS * CELL,
      'geometry'
    )
  );
  genEntries.forEach(([key, glyph], i) => {
    const cx = (i % COLS) * CELL;
    const cy = Math.floor(i / COLS) * CELL;
    const st = inkStats(sheet, cx, cy, CELL, CELL);
    if (!st) {
      fail(`${key}: 渲染后没有任何墨迹`);
      return;
    }
    // 96px 格子 → 24 网格：×0.25
    const box = {
      x1: +((st.minX - cx) * 0.25).toFixed(2),
      y1: +((st.minY - cy) * 0.25).toFixed(2),
      x2: +((st.maxX - cx + 1) * 0.25).toFixed(2),
      y2: +((st.maxY - cy + 1) * 0.25).toFixed(2)
    };
    const w = +(box.x2 - box.x1).toFixed(2);
    const h = +(box.y2 - box.y1).toFixed(2);
    const cover = +(st.ink / (CELL * CELL)).toFixed(4);
    info.push(`几何 ${key.padEnd(9)} 墨迹 x[${box.x1}→${box.x2}] y[${box.y1}→${box.y2}] ${w}×${h} 覆盖 ${(cover * 100).toFixed(1)}%`);
    if (box.x1 < 0.6 || box.y1 < 0.6 || box.x2 > 23.4 || box.y2 > 23.4) {
      fail(`${key}: 墨迹越界（${JSON.stringify(box)}）—— 24 网格内必须留出描边半宽`);
    }
    if (w < 8 || h < 8) fail(`${key}: 墨迹只有 ${w}×${h}，在 24 网格里太小，认不出`);
    if (cover < 0.03) fail(`${key}: 墨迹占比 ${(cover * 100).toFixed(1)}% 过低`);
    if (cover > 0.4) fail(`${key}: 墨迹占比 ${(cover * 100).toFixed(1)}% 过高，糊成一团`);
  });
}

/* ---------- ② tabBar PNG ---------- */

const appConfigSrc = fs.readFileSync(APP_CONFIG, 'utf8');
const tabBarBlock = (() => {
  const i = appConfigSrc.indexOf('tabBar:');
  if (i < 0) return '';
  const j = appConfigSrc.indexOf('list:', i);
  return appConfigSrc.slice(i, j > 0 ? j : i + 2000);
})();
const colorOf = (name) => {
  const m = new RegExp(`\\b${name}:\\s*'(#[0-9a-fA-F]{3,8})'`).exec(tabBarBlock);
  return m ? m[1].toUpperCase() : null;
};
const COLOR_UNSELECTED = colorOf('color');
const COLOR_SELECTED = colorOf('selectedColor');
if (!COLOR_UNSELECTED) fail('app.config.ts 里读不到 tabBar.color');
if (!COLOR_SELECTED) fail('app.config.ts 里读不到 tabBar.selectedColor');

const tabItems = Object.entries(SPEC.tabbar.items);
const TB = SPEC.tabbar.size;
const TB_DIRS = SPEC.tabbar.dirs || [SPEC.tabbar.dir];
const pngResults = [];

if (CHROME && COLOR_UNSELECTED && COLOR_SELECTED) {
  const COLS = tabItems.length;
  const ROWS = 2;
  const sheet = decodePng(
    shoot(
      cellHtml({
        cell: TB,
        cols: COLS,
        rows: ROWS,
        bg: 'transparent',
        // 第 0 行未选中、第 1 行选中：同一份几何，只换颜色
        glyphs: [
          ...tabItems.map(([, glyphKey]) => ({ glyph: SPEC.glyphs[glyphKey], stroke: COLOR_UNSELECTED })),
          ...tabItems.map(([, glyphKey]) => ({ glyph: SPEC.glyphs[glyphKey], stroke: COLOR_SELECTED }))
        ]
      }),
      COLS * TB,
      ROWS * TB,
      'tabbar'
    )
  );

  for (let col = 0; col < COLS; col++) {
    for (let row = 0; row < ROWS; row++) {
      if (sheet.channels !== 4) throw new Error(`tabBar 截图不是 RGBA（channels=${sheet.channels}），透明底没生效`);
      const [file] = tabItems[col];
      const outName = row === 0 ? `${file}.png` : `${file}-selected.png`;
      const x0 = col * TB;
      const y0 = row * TB;
      const cell = Buffer.alloc(TB * TB * 4);
      for (let y = 0; y < TB; y++) {
        sheet.data.copy(
          cell,
          y * TB * 4,
          ((y0 + y) * sheet.width + x0) * sheet.channels,
          ((y0 + y) * sheet.width + x0 + TB) * sheet.channels
        );
      }
      const st = inkStats({ width: TB, height: TB, channels: 4, data: cell });
      if (!st) fail(`${outName}: 渲染后没有墨迹`);
      else {
        // 9px = 24 网格的 0.75（描边半宽）×162/24，取整留 2px 容差
        if (st.minX < 2 || st.minY < 2 || st.maxX > TB - 3 || st.maxY > TB - 3) {
          fail(`${outName}: 墨迹贴边（${st.minX},${st.minY}→${st.maxX},${st.maxY}），小程序端会被裁`);
        }
        const cover = st.ink / (TB * TB);
        if (cover < 0.03) fail(`${outName}: 墨迹占比 ${(cover * 100).toFixed(1)}% 过低`);
        if (cover > 0.4) fail(`${outName}: 墨迹占比 ${(cover * 100).toFixed(1)}% 过高`);
      }
      const buf = encodePng(TB, TB, cell);
      // 多目录输出：src/assets/tabbar-png 是 Taro 的打包源；根 assets/tabbar-png 是同内容的
      // 历史副本（无构建读取它），写同字节即可，避免两份图标集各走各的。
      for (const dir of TB_DIRS) {
        const target = path.join(ROOT, dir, outName);
        if (!CHECK_ONLY) {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, buf);
        }
      }
      pngResults.push({ file: outName, bytes: buf.length, state: row === 0 ? 'unselected' : 'selected' });
    }
  }
}

/* ---------- ③ 设计稿（--sheet <out.png>） ----------
   一张图回答「这套图标长什么样、有没有守住 24 网格」：每枚给 96px 的网格画布（1 单位 = 4px，
   叠加浅网格线）＋ 24/20/16 三档实尺寸。三档不是装饰：左栏 24、横幅 18、微信 tabBar 显示约 27。 */
const sheetIdx = process.argv.indexOf('--sheet');
const SHEET_OUT = sheetIdx > 0 ? path.resolve(process.argv[sheetIdx + 1]) : null;

if (SHEET_OUT && CHROME) {
  const COLS = 4;
  const CARD_W = 296;
  const CARD_H = 186;
  const PAD = 40;
  const HEAD = 148;
  const rows = Math.ceil(genEntries.length / COLS);
  const W = PAD * 2 + CARD_W * COLS;
  const H = HEAD + CARD_H * rows + 56;
  const INK = '#1f2329';
  const cards = genEntries
    .map(([key, glyph]) => {
      const svg = (px) =>
        `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${GRID.size} ${GRID.size}" ` +
        `fill="none" stroke="${INK}" stroke-width="${GRID.strokeWidth}" stroke-linecap="round" ` +
        `stroke-linejoin="round">${glyph.paths.map((p) => pathTag(p, INK)).join('')}</svg>`;
      return (
        `<div class="card"><div class="big"><div class="grid"></div>${svg(96)}</div>` +
        `<div class="meta"><div class="name">${key}</div><div class="cn">${glyph.label}</div>` +
        `<div class="sizes">` +
        [24, 20, 16]
          .map((px) => `<div class="sz"><div class="box" style="width:${px}px;height:${px}px">${svg(px)}</div><b>${px}</b></div>`)
          .join('') +
        `</div></div></div>`
      );
    })
    .join('');
  const html =
    `<html><head><meta charset="utf-8"><style>` +
    `@page{margin:0}html,body{margin:0;background:#fff;font-family:"Microsoft YaHei",system-ui,sans-serif;color:${INK}}` +
    `.head{padding:${PAD}px ${PAD}px 18px}` +
    `.h1{font-size:26px;font-weight:700;letter-spacing:.5px}` +
    `.sub{margin-top:8px;font-size:13px;color:#5b6470;line-height:1.7}` +
    `.spec{margin-top:10px;font-size:12px;color:#8a929e;font-family:Consolas,monospace}` +
    `.wrap{display:grid;grid-template-columns:repeat(${COLS},${CARD_W}px);padding:0 ${PAD}px}` +
    `.card{height:${CARD_H}px;display:flex;gap:16px;align-items:center;border-top:1px solid #eef0f3}` +
    `.big{position:relative;width:96px;height:96px;flex:0 0 96px}` +
    `.big svg{position:absolute;inset:0}` +
    // 1 单位 = 4px 的浅网格：只做参考底，不压过图形本身
    `.grid{position:absolute;inset:0;background-image:linear-gradient(to right,#e9edf2 1px,transparent 1px),linear-gradient(to bottom,#e9edf2 1px,transparent 1px);background-size:4px 4px;box-shadow:inset 0 0 0 1px #dfe4ea}` +
    `.name{font-size:13px;font-weight:600;font-family:Consolas,monospace}` +
    `.cn{font-size:12px;color:#5b6470;margin-top:2px}` +
    `.sizes{display:flex;align-items:flex-end;gap:14px;margin-top:14px}` +
    `.sz{text-align:center}` +
    `.box{display:flex;align-items:flex-end;justify-content:center}` +
    `.sz b{display:block;font-size:10px;color:#8a929e;font-weight:400;margin-top:4px}` +
    `</style></head><body>` +
    `<div class="head"><div class="h1">晨报 · 导航线稿图标</div>` +
    `<div class="sub">桌面左栏 + 手机底栏 + 页内功能位用同一套几何：24×24 网格、描边 1.5、圆头端点与圆角连接；颜色一律取 currentColor 或既有令牌，不新建色值。</div>` +
    `<div class="spec">grid ${GRID.size}×${GRID.size} · stroke ${GRID.strokeWidth} · cap ${GRID.strokeLinecap} · join ${GRID.strokeLinejoin} · ${genEntries.length} glyphs · 左：每格 1 单位 = 4px　右：24 / 20 / 16 实尺寸</div></div>` +
    `<div class="wrap">${cards}</div></body></html>`;
  // 设计稿按 2x 渲染：几何不变，只是像素密度翻倍 —— 1.5 描边和 10px 标注在评审图里不能糊。
  const buf = shoot(html, W, H, 'sheet', 2);
  fs.mkdirSync(path.dirname(SHEET_OUT), { recursive: true });
  fs.writeFileSync(SHEET_OUT, buf);
  console.log(`设计稿：${SHEET_OUT}（${W}×${H}）`);
}

/* ---------- ④ CSS module ---------- */

const cssLines = [
  '/* 自动生成，勿手改。源头：_src/icons.json；生成器：node _src/build-icons.mjs（2026-12-10）。',
  '   24×24 / 描边 1.5 / 圆头端点 —— 与页头四枚同一套参数。',
  '   这里只放几何（遮罩 alpha）；颜色由使用处的 currentColor 决定，深色档随令牌翻转，不写死色值。 */',
  ''
];
for (const [key, glyph] of genEntries) {
  const cls = `g${key[0].toUpperCase()}${key.slice(1)}`;
  const uri = `url('data:image/svg+xml;base64,${b64(serializeSvg(glyph, '#000'))}')`;
  cssLines.push(`.${cls} {`, `  -webkit-mask-image: ${uri};`, `  mask-image: ${uri};`, '}', '');
}
const css = cssLines.join('\n');

if (!CHECK_ONLY) {
  fs.mkdirSync(path.dirname(CSS_OUT), { recursive: true });
  fs.writeFileSync(CSS_OUT, css, 'utf8');
} else if (fs.existsSync(CSS_OUT)) {
  const onDisk = fs.readFileSync(CSS_OUT, 'utf8');
  if (onDisk !== css) fail('--check：src/styles/nav-icons.module.scss 与 icons.json 不一致，需要重新生成');
}

/* ---------- ④ 组件映射表覆盖 ---------- */

if (fs.existsSync(NAV_ICON_TSX)) {
  const tsx = fs.readFileSync(NAV_ICON_TSX, 'utf8');
  for (const [key] of genEntries) {
    const cls = `g${key[0].toUpperCase()}${key.slice(1)}`;
    if (!tsx.includes(`iconStyles.${cls}`)) fail(`NavIcon 的 GLYPH_CLASS 缺 ${cls}（icons.json 有、组件没接）`);
  }
}

/* ---------- 汇报 ---------- */

const totalPng = pngResults.reduce((a, r) => a + r.bytes, 0);
console.log('— 线稿图标生成链路 —');
console.log(`几何源：_src/icons.json（${genEntries.length} 枚参与生成，${frozen.length} 枚页头几何冻结校验）`);
for (const f of frozen) console.log(`  冻结 ${f.cls.padEnd(15)} ${f.bytes} bytes SVG  ${f.ok ? 'OK' : 'MISMATCH'}`);
if (COLOR_UNSELECTED) console.log(`tabBar 颜色（读自 app.config.ts）：未选中 ${COLOR_UNSELECTED} / 选中 ${COLOR_SELECTED}`);
for (const r of pngResults) console.log(`  ${r.file.padEnd(26)} ${String(r.bytes).padStart(6)} bytes  ${r.state}`);
if (pngResults.length) {
  console.log(`tabBar PNG 合计：${pngResults.length} 张 / ${totalPng} bytes（${(totalPng / 1024).toFixed(1)} KB）`);
}
for (const line of info) console.log(`  ${line}`);

// Chrome 的 crashpad 在进程退出后还会短暂占着 udd 里的文件（实测 EPERM），
// 清不掉就不清 —— 这是系统临时目录，下一次启动会自己回收，不能因此把生成判成失败。
try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch {
  /* 见上 */
}

if (errors.length) {
  console.error(`\n✗ ${errors.length} 项未过：`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`\n✓ ${CHECK_ONLY ? '校验通过（未写文件）' : '已生成'}：src/styles/nav-icons.module.scss${pngResults.length ? ` + ${pngResults.length} 张 tabBar PNG` : ''}`);
