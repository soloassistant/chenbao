/**
 * 目的地示意图（2026-12-03）—— 本地生成的 16:9 扁平插画，不走网络、不依赖图源。
 *
 * 为什么是「示意图」而不是照片：
 *   实测可用的免费图源在本机全部不可达（Wikimedia / Pexels = 000），Unsplash 需要
 *   注册 API key。没有可核验的授权实拍，就不拿 AI 图或随便一张风景照冒充景点 ——
 *   用户会拿它判断「这地方长什么样」，错图比没图更糟。
 *
 * 因此这里生成的是**明确标注「示意图（非实拍）」的抽象插画**：
 *   · 纯本地拼 SVG，data URI 直接给 <Image>，双端可用（同 sport 页的轨迹图做法）；
 *   · 不含任何 http 外链、不含文字（文案由页面渲染，便于双语与对比度控制）；
 *   · 同一个目的地 id 永远生成同一张图（确定性），换设备/刷新不会跳变。
 *
 * 将来拿到授权实拍时：替换 `sceneSvgDataUri()` 的返回源即可，页面不用改。
 */

export type TravelScene = 'coast' | 'mountain' | 'water' | 'city';

const W = 640;
const H = 360;

/** FNV-1a：给每个目的地一个稳定的种子 */
function hashId(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** mulberry32：确定性伪随机，只用来做「同一场景内的自然抖动」 */
function rng(seed: number): () => number {
  let a = seed || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Palette {
  skyTop: string;
  skyBottom: string;
  sun: string;
  far: string;
  mid: string;
  near: string;
  water: string;
  waterLine: string;
}

/** 四套色板都压在应用现有的暖色调里，避免插画抢正文的注意力 */
const PALETTES: Record<TravelScene, Palette> = {
  coast: {
    skyTop: '#FFE9D6',
    skyBottom: '#FFD1AE',
    sun: '#FF9E5E',
    far: '#DE9F70',
    mid: '#A9704F',
    near: '#6B4A38',
    water: '#5E9BB3',
    waterLine: '#9CC6D6'
  },
  mountain: {
    skyTop: '#E9F1E6',
    skyBottom: '#CFE0D2',
    sun: '#F2C57C',
    far: '#93B39B',
    mid: '#5B7D68',
    near: '#34503F',
    water: '#7FAE9C',
    waterLine: '#A9C9B9'
  },
  water: {
    skyTop: '#E6F0F7',
    skyBottom: '#C9DDEA',
    sun: '#F0B27A',
    far: '#93B5CB',
    mid: '#62899F',
    near: '#3F5C70',
    water: '#74A5C2',
    waterLine: '#A6C8DC'
  },
  city: {
    skyTop: '#F6EBE1',
    skyBottom: '#E6CFBE',
    sun: '#E89A63',
    far: '#C0A08B',
    mid: '#7B6455',
    near: '#4A3C33',
    water: '#8FA2AC',
    waterLine: '#B4C6CE'
  }
};

const CLOUDS = (r: () => number): string => {
  let out = '';
  for (let i = 0; i < 3; i += 1) {
    const cx = 70 + r() * 520;
    const cy = 46 + r() * 54;
    const rx = 34 + r() * 26;
    out += `<ellipse cx="${cx.toFixed(0)}" cy="${cy.toFixed(0)}" rx="${rx.toFixed(
      0
    )}" ry="${(rx * 0.34).toFixed(0)}" fill="#FFFFFF" opacity="0.72"/>`;
  }
  return out;
};

const SUN = (p: Palette, x: number, y: number): string =>
  `<circle cx="${x}" cy="${y}" r="52" fill="${p.sun}" opacity="0.18"/>` +
  `<circle cx="${x}" cy="${y}" r="30" fill="${p.sun}" opacity="0.9"/>`;

/** 远景山脊：一条折线，峰高由随机数抖动 */
function ridge(
  r: () => number,
  baseY: number,
  amp: number,
  color: string,
  seedShift: number,
  opacity = 1
): { svg: string; peaks: Array<{ x: number; y: number }> } {
  const pts: string[] = [`0,${H}`];
  const peaks: Array<{ x: number; y: number }> = [];
  const steps = 7;
  for (let i = 0; i <= steps; i += 1) {
    const x = (W / steps) * i;
    const y = baseY - Math.abs(Math.sin(i * 1.7 + seedShift + r() * 0.6)) * amp;
    if (i > 0 && i < steps) peaks.push({ x, y });
    pts.push(`${x.toFixed(0)},${y.toFixed(0)}`);
  }
  pts.push(`${W},${H}`);
  return { svg: `<polygon points="${pts.join(' ')}" fill="${color}" opacity="${opacity}"/>`, peaks };
}

function coastScene(r: () => number, p: Palette): string {
  const horizon = 226;
  let waves = '';
  for (let i = 0; i < 4; i += 1) {
    const y = horizon + 18 + i * 22;
    waves += `<path d="M0 ${y} Q ${80 + r() * 60} ${y - 6}, ${180 + r() * 80} ${y} T ${
      380 + r() * 80
    } ${y} T 640 ${y}" stroke="${p.waterLine}" stroke-width="3" fill="none" opacity="0.55"/>`;
  }
  // 沙滩：一条从左下向右上抬起的曲线
  return [
    `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#sky)"/>`,
    CLOUDS(r),
    SUN(p, 486 + r() * 40, 82),
    ridge(r, horizon - 26, 70, p.far, 1.2, 0.85).svg,
    `<rect x="0" y="${horizon}" width="${W}" height="${H - horizon}" fill="${p.water}"/>`,
    // 两只帆：给海面一个可识别的尺度参照，避免只剩三条色带
    `<path d="M120 ${horizon} L120 ${horizon - 44} L146 ${horizon} Z" fill="${p.near}" opacity="0.85"/>`,
    `<path d="M156 ${horizon} L156 ${horizon - 30} L176 ${horizon} Z" fill="${p.mid}" opacity="0.8"/>`,
    waves,
    `<path d="M0 ${H} Q 160 ${H - 46}, 340 ${H - 30} T 640 ${H - 58} L 640 ${H} Z" fill="${p.near}" opacity="0.9"/>`,
    `<path d="M0 ${H} Q 150 ${H - 26}, 330 ${H - 14} T 640 ${H - 34} L 640 ${H} Z" fill="${p.mid}" opacity="0.55"/>`
  ].join('');
}

function mountainScene(r: () => number, p: Palette): string {
  const far = ridge(r, 250, 120, p.far, 0.4, 0.9);
  const snow = (cx: number, y: number, w: number): string =>
    `<polygon points="${cx - w},${y} ${cx},${y - w * 0.62} ${cx + w},${y}" fill="#FFFFFF" opacity="0.85"/>`;
  return [
    `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#sky)"/>`,
    CLOUDS(r),
    SUN(p, 120 + r() * 60, 78),
    far.svg,
    ...far.peaks.slice(0, 2).map((pt) => snow(pt.x, pt.y + 4, 26)),
    ridge(r, 300, 96, p.mid, 2.1, 0.95).svg,
    ridge(r, 350, 58, p.near, 3.4, 1).svg,
    `<rect x="0" y="${H - 26}" width="${W}" height="26" fill="${p.near}" opacity="0.35"/>`
  ].join('');
}

function waterScene(r: () => number, p: Palette): string {
  const horizon = 232;
  // 拱桥剪影：江南水乡的可识别形状，比纯山水平面更有信息
  const bridge = `<path d="M250 ${horizon + 70} Q 320 ${horizon + 6}, 390 ${
    horizon + 70
  }" stroke="${p.near}" stroke-width="10" fill="none" opacity="0.9"/>` +
    `<path d="M232 ${horizon + 96} Q 320 ${horizon + 16}, 408 ${
      horizon + 96
    }" stroke="${p.mid}" stroke-width="6" fill="none" opacity="0.7"/>`;
  return [
    `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#sky)"/>`,
    CLOUDS(r),
    SUN(p, 470 + r() * 50, 86),
    ridge(r, horizon - 18, 84, p.far, 0.8, 0.9).svg,
    `<rect x="0" y="${horizon}" width="${W}" height="${H - horizon}" fill="${p.water}"/>`,
    `<rect x="0" y="${horizon + 10}" width="${W}" height="8" fill="#FFFFFF" opacity="0.22"/>`,
    bridge,
    `<path d="M0 ${H - 40} Q 200 ${H - 64}, 420 ${H - 44} T 640 ${H - 60}" stroke="${
      p.waterLine
    }" stroke-width="4" fill="none" opacity="0.6"/>`,
    `<path d="M0 ${H - 14} Q 220 ${H - 30}, 440 ${H - 16} T 640 ${H - 26}" stroke="${
      p.waterLine
    }" stroke-width="3" fill="none" opacity="0.45"/>`
  ].join('');
}

function cityScene(r: () => number, p: Palette): string {
  const ground = 300;
  let back = '';
  let front = '';
  let windows = '';
  let x = -10;
  let i = 0;
  while (x < W) {
    const w = 42 + r() * 44;
    const h = 60 + r() * 120;
    const top = ground - h;
    const fill = i % 2 === 0 ? p.mid : p.far;
    back += `<rect x="${x.toFixed(0)}" y="${top.toFixed(0)}" width="${w.toFixed(
      0
    )}" height="${h.toFixed(0)}" rx="4" fill="${fill}" opacity="0.92"/>`;
    // 窗：只在部分楼上画，避免变成二维码
    if (r() > 0.35) {
      const cols = Math.max(2, Math.floor(w / 16));
      const rows = Math.max(2, Math.floor(h / 26));
      for (let c = 0; c < cols; c += 1) {
        for (let rr = 0; rr < rows; rr += 1) {
          if (r() > 0.45) continue;
          windows += `<rect x="${(x + 7 + c * 14).toFixed(0)}" y="${(top + 10 + rr * 22).toFixed(
            0
          )}" width="6" height="9" rx="1.5" fill="#FFE1B8" opacity="0.85"/>`;
        }
      }
    }
    x += w + 6 + r() * 10;
    i += 1;
  }
  // 前景只留一排矮楼压住画面底部
  for (let k = 0; k < 5; k += 1) {
    const fw = 90 + r() * 60;
    const fh = 26 + r() * 40;
    front += `<rect x="${(k * 130 - 20).toFixed(0)}" y="${(H - fh).toFixed(0)}" width="${fw.toFixed(
      0
    )}" height="${fh.toFixed(0)}" rx="4" fill="${p.near}" opacity="0.9"/>`;
  }
  return [
    `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#sky)"/>`,
    CLOUDS(r),
    SUN(p, 108 + r() * 40, 74),
    back,
    windows,
    `<rect x="0" y="${ground}" width="${W}" height="${H - ground}" fill="${p.near}" opacity="0.55"/>`,
    front
  ].join('');
}

/**
 * 生成目的地示意图（16:9，640×360）。
 * @param id    目的地 id —— 同一个 id 永远得到同一张图
 * @param scene 场景类型（在 `travelDestinations.ts` 里逐城标注）
 */
export function sceneSvgDataUri(id: string, scene: TravelScene): string {
  const p = PALETTES[scene];
  const r = rng(hashId(id));
  const body =
    scene === 'coast'
      ? coastScene(r, p)
      : scene === 'mountain'
        ? mountainScene(r, p)
        : scene === 'water'
          ? waterScene(r, p)
          : cityScene(r, p);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img">` +
    `<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="${p.skyTop}"/><stop offset="1" stop-color="${p.skyBottom}"/>` +
    `</linearGradient></defs>` +
    body +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
