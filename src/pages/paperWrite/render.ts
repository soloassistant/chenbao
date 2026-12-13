/**
 * 手写卷面的绘制层（H5 原型，2026-12-13 按新 PRD 重写）。
 *
 * 坐标系：canvas 的 backing store **就是底图像素尺寸**（例如 1000×1415），
 * 笔迹宽度也以页面像素为单位 ⇒ 换设备/换缩放都不用改笔迹数据。
 * 屏幕上的缩放只改 CSS transform，不改这里任何数字。
 */
import type { InkStroke, PageDoc } from './ink';
import { denormalize } from './ink';

export const INK_DEFAULT_COLOR = '#1b2432';
/** 荧光笔不透明度：够看清底色，又不遮题干 */
export const HIGHLIGHT_ALPHA = 0.32;

/** 压力 → 线宽倍率：p=128/255 时正好是设定笔宽。 */
export function widthFactor(pressure: number): number {
  return 0.55 + 0.9 * pressure;
}

/**
 * 倾角 → 线宽倍率（只有手写笔带 `a` 时才生效）：笔杆压得越平，笔迹越宽。
 * 垂直纸面（π/2）⇒ 1.0；几乎平放 ⇒ 1.28。没有倾角信息走 1.0。
 */
export function tiltFactor(stroke: InkStroke): number {
  if (!stroke.a) return 1;
  const flatness = 1 - Math.min(1, Math.max(0, stroke.a / 1000 / (Math.PI / 2)));
  return 1 + flatness * 0.28;
}

const MAX_WIDTH = 64;
const MIN_WIDTH = 0.35;

/** 画第 i 段（含 i-1 → i），用于「边写边画」的增量路径。 */
export function drawSegment(
  ctx: CanvasRenderingContext2D,
  stroke: InkStroke,
  i: number,
  pageW: number,
  pageH: number
): void {
  const highlight = stroke.tool === 'highlighter';
  const pts = denormalize(stroke, pageW, pageH);
  const n = pts.length / 3;
  if (n < 2 || i < 1 || i >= n) return;
  const base = stroke.width * tiltFactor(stroke);
  const ax = pts[(i - 1) * 3];
  const ay = pts[(i - 1) * 3 + 1];
  const bx = pts[i * 3];
  const by = pts[i * 3 + 1];
  const wa = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, base * widthFactor(pts[(i - 1) * 3 + 2])));
  const wb = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, base * widthFactor(pts[i * 3 + 2])));
  ctx.save();
  if (highlight) {
    // 荧光笔：半透明 + multiply ⇒ 压在题干/公式上也不遮字（只把底色加深）
    ctx.globalAlpha = HIGHLIGHT_ALPHA;
    ctx.globalCompositeOperation = 'multiply';
  }
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineCap = highlight ? 'butt' : 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(MIN_WIDTH, (wa + wb) / 2);
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.stroke();
  ctx.restore();
}

/**
 * 整笔画（载入/撤销/擦除后重绘用）。
 *
 * 性能取舍：**按线宽分组**画成尽量少的折线，而不是「每段一次 save/restore」。
 * 后者在 5 万点量级（≈900 KB 的单页）会卡到几十秒 —— 实测过一次 60s 超时。
 * 线宽只差 0.6px 以内就并进同一条路径，肉眼无差。
 */
export function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: InkStroke,
  pageW: number,
  pageH: number
): void {
  const pts = denormalize(stroke, pageW, pageH);
  const n = pts.length / 3;
  if (!n) return;
  const highlight = stroke.tool === 'highlighter';
  const base = highlight ? stroke.width : stroke.width * tiltFactor(stroke);
  ctx.save();
  if (highlight) {
    ctx.globalAlpha = HIGHLIGHT_ALPHA;
    ctx.globalCompositeOperation = 'multiply';
  }
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineCap = highlight ? 'butt' : 'round';
  ctx.lineJoin = 'round';
  if (n === 1) {
    ctx.beginPath();
    ctx.arc(pts[0], pts[1], Math.max(MIN_WIDTH / 2, (base * widthFactor(pts[2])) / 2), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  let groupW = Math.max(MIN_WIDTH, highlight ? base : base * widthFactor(pts[2]));
  ctx.lineWidth = groupW;
  ctx.beginPath();
  ctx.moveTo(pts[0], pts[1]);
  for (let i = 1; i < n; i += 1) {
    const w = Math.max(MIN_WIDTH, highlight ? base : base * widthFactor(pts[i * 3 + 2]));
    if (Math.abs(w - groupW) > 0.6) {
      ctx.stroke();
      groupW = w;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(pts[(i - 1) * 3], pts[(i - 1) * 3 + 1]);
    }
    ctx.lineTo(pts[i * 3], pts[i * 3 + 1]);
  }
  ctx.stroke();
  ctx.restore();
}
export function drawAll(
  ctx: CanvasRenderingContext2D,
  doc: PageDoc,
  pageW: number,
  pageH: number
): void {
  // 荧光笔永远压在普通笔下面（先画），否则会把手写字一起蒙住
  for (const stroke of doc.strokes) if (stroke.tool === 'highlighter') drawStroke(ctx, stroke, pageW, pageH);
  for (const stroke of doc.strokes) if (stroke.tool !== 'highlighter') drawStroke(ctx, stroke, pageW, pageH);
}
