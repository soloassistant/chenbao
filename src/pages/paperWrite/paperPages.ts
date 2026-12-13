/**
 * 卷面数据：整页底图 + 题目锚点（2026-12-13 按新 PRD）。
 *
 * 底图来自官方 QP PDF 逐页渲染（`pypdfium2`，见 `.tmp-verify/paperWrite/build-pages.py`），
 * **不裁切、不重排**：题干、图表、留白横线都在原卷位置。
 * 题目只有锚点 `{page,x,y,w,h}`（归一化 0–10000），用于回看/错题定位，不切割页面。
 */
import manifest from './paperManifest.json';

/** 最大放大倍数（相对「适配宽度」） */
export const PAGE_MAX_ZOOM = 4;

export interface PaperPage {
  no: number;
  file: string;
  w: number;
  h: number;
}

export interface PaperAnchor {
  page: number;
  no: string;
  /** 归一化 0–10000 */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 该题卷面分值。**缺省 = 没有分值数据**（面板不显示满分，也不编一个） */
  mark?: number;
}

/** 给分点（来自官方 mark scheme；本批卷面图还没有 ⇒ 空数组，自评自动降级手动总分） */
export interface PaperMarkPointData {
  code: string;
  mark: number;
  text: string;
}

export interface PaperMarkSchemeData {
  no: string;
  points: PaperMarkPointData[];
}

export interface PaperMeta {
  paperId: string;
  /** 锚点表版本；缺省时答卷按 paperId 分卷（`answerBookKey` 的 `~`） */
  qpHash?: string;
  qpUrl: string;
  title: string;
  pages: PaperPage[];
  anchors: PaperAnchor[];
  markScheme?: PaperMarkSchemeData[];
}

export const PAPER = manifest as unknown as PaperMeta;

/**
 * 页面图按需取。用 `require.context` 而不是 20 条 import：页数变化只改渲染脚本，
 * 不用回来补 import。webpack 在构建期把命中的文件都打成静态资源。
 */
const pageImages = require.context('../../assets/papers/9709_s24_qp_11', false, /^\.\/page-\d+\.webp$/);

export function pageImageSrc(no: number): string {
  const key = `./page-${String(no).padStart(2, '0')}.webp`;
  if (!pageImages.keys().includes(key)) return '';
  return pageImages(key) as string;
}

/** 锚点（归一化）→ 页面像素矩形（给高亮框用）。 */
export function anchorBox(
  anchor: PaperAnchor,
  pageW: number,
  pageH: number
): { x: number; y: number; w: number; h: number } {
  return {
    x: (anchor.x / 10000) * pageW,
    y: (anchor.y / 10000) * pageH,
    w: (anchor.w / 10000) * pageW,
    h: (anchor.h / 10000) * pageH
  };
}
