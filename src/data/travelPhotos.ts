import hangzhou360 from '@/assets/travel/hangzhou-360.webp';
import hangzhou720 from '@/assets/travel/hangzhou-720.webp';
import chengdu360 from '@/assets/travel/chengdu-360.webp';
import chengdu720 from '@/assets/travel/chengdu-720.webp';
import xian360 from '@/assets/travel/xian-360.webp';
import xian720 from '@/assets/travel/xian-720.webp';
import xiamen360 from '@/assets/travel/xiamen-360.webp';
import xiamen720 from '@/assets/travel/xiamen-720.webp';
import qingdao360 from '@/assets/travel/qingdao-360.webp';
import qingdao720 from '@/assets/travel/qingdao-720.webp';
import dali360 from '@/assets/travel/dali-360.webp';
import dali720 from '@/assets/travel/dali-720.webp';
import beijing360 from '@/assets/travel/beijing-360.webp';
import beijing720 from '@/assets/travel/beijing-720.webp';
import changsha360 from '@/assets/travel/changsha-360.webp';
import changsha720 from '@/assets/travel/changsha-720.webp';
import suzhou360 from '@/assets/travel/suzhou-360.webp';
import suzhou720 from '@/assets/travel/suzhou-720.webp';
import guilin360 from '@/assets/travel/guilin-360.webp';
import guilin720 from '@/assets/travel/guilin-720.webp';
import { TRAVEL_PHOTO_CREDITS, type TravelPhotoCredit } from './travelPhotoCredits';

/**
 * 目的地实拍（2026-12-09）—— 替换原来的本地 SVG 示意图。
 *
 * 尺寸口径：卡片图实际渲染约 332×150 CSS px（390 视口：页面 32rpx + 卡片 24rpx 内边距）。
 * 因此按 2 倍出图 **720×324**，另给 **360×162** 一档供 1x 屏（srcset 1x/2x）。
 * 格式统一 WebP；10 个目的地 × 2 档 = 20 个文件，单张 12–131 KB。
 *
 * 图源：全部 Unsplash 免费图（Unsplash License），原始页面与作者见 `travelPhotoCredits.ts`。
 * 不使用 Unsplash+ 付费图，不在运行时外链图床 —— 构建后是本地静态资源，离线可用。
 */
export interface TravelPhoto extends TravelPhotoCredit {
  /** 1x（360×162）：1x 屏 / 窄窗口 */
  src1x: string;
  /** 2x（720×324）：DPR≥2 的卡片图 */
  src2x: string;
  /** 1x 的固有宽高，用于避免加载时跳版 */
  width: number;
  height: number;
}

const INTRINSIC = { width: 360, height: 162 } as const;

function photo(id: string, src1x: string, src2x: string): TravelPhoto {
  return { ...TRAVEL_PHOTO_CREDITS[id], src1x, src2x, ...INTRINSIC };
}

export const TRAVEL_PHOTOS: Record<string, TravelPhoto> = {
  hangzhou: photo('hangzhou', hangzhou360, hangzhou720),
  chengdu: photo('chengdu', chengdu360, chengdu720),
  xian: photo('xian', xian360, xian720),
  xiamen: photo('xiamen', xiamen360, xiamen720),
  qingdao: photo('qingdao', qingdao360, qingdao720),
  dali: photo('dali', dali360, dali720),
  beijing: photo('beijing', beijing360, beijing720),
  changsha: photo('changsha', changsha360, changsha720),
  suzhou: photo('suzhou', suzhou360, suzhou720),
  guilin: photo('guilin', guilin360, guilin720)
};

export function travelPhotoFor(id: string): TravelPhoto | undefined {
  return TRAVEL_PHOTOS[id];
}
