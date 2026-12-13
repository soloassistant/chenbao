/**
 * 导出「卷面 + 笔迹」的 PNG（2026-12-13 按新 PRD：底图就是卷面）。
 *
 * 与上一版的区别：不再拼「题干 DOM 位图 + 空白纸」，而是**把整页底图画进来再叠笔迹**，
 * 所以导出的就是用户看到的那张卷子。`inkPixels` 用「有笔迹 vs 只有底图」的逐像素差计数，
 * 是「笔迹真的进了图」的判据（不是只看没抛异常）。
 */
import type { PageDoc } from './ink';
import { drawAll } from './render';

export interface SheetResult {
  url: string;
  bytes: number;
  width: number;
  height: number;
  /** 笔迹相对底图新增的像素数（>0 才算「图里有笔迹」） */
  inkPixels: number;
}

export async function exportSheet(base: HTMLImageElement, doc: PageDoc, _footer: string): Promise<SheetResult> {
  const w = Math.max(1, base.naturalWidth);
  const h = Math.max(1, base.naturalHeight);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');

  // 1) 底图（原卷整页）
  ctx.drawImage(base, 0, 0, w, h);

  // 2) 只有底图的那份，用来算「笔迹新增了多少像素」
  let inkPixels = 0;
  if (doc.strokes.length) {
    const baseCanvas = document.createElement('canvas');
    baseCanvas.width = w;
    baseCanvas.height = h;
    const baseCtx = baseCanvas.getContext('2d');
    if (baseCtx) {
      baseCtx.drawImage(base, 0, 0, w, h);
      drawAll(ctx, doc, w, h);
      const a = ctx.getImageData(0, 0, w, h).data;
      const b = baseCtx.getImageData(0, 0, w, h).data;
      for (let i = 0; i < a.length; i += 4) {
        if (Math.abs(a[i] - b[i]) > 8 || Math.abs(a[i + 1] - b[i + 1]) > 8 || Math.abs(a[i + 2] - b[i + 2]) > 8) {
          inkPixels += 1;
        }
      }
    } else {
      drawAll(ctx, doc, w, h);
    }
  }

  const url = canvas.toDataURL('image/png');
  const body = url.slice(url.indexOf(',') + 1);
  return {
    url,
    bytes: Math.round(body.length * 0.75),
    width: w,
    height: h,
    inkPixels
  };
}

/** H5 下载（a[download] + blob/dataURL，Safari 也认） */
export function downloadUrl(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}
