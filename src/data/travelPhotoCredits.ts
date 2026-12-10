/**
 * 旅行目的地实拍署名（2026-12-09）—— 只记录「图是谁的、在哪、什么许可」，不含图片导入。
 *
 * 为什么把署名单独拆出来：
 *   ① 门禁（`.tools/verify-travel.mjs`）要能在不加载 webp 二进制的前提下校验每条署名；
 *   ② 图片导入集中在 `travelPhotos.ts`，换图/换尺寸只动那一个文件。
 *
 * 图源口径：全部为 Unsplash 免费图（Unsplash License，可商用、不要求署名，此处仍逐张署名）。
 * 不含 Unsplash+ / Getty 等付费图；`pageUrl` 是可核验的原始页面，`authorHandle` 是作者主页 handle。
 */

export interface TravelPhotoCredit {
  /** 中文图注：必须描述照片里真实出现的东西，不能写「风景」这种泛称 */
  captionZh: string;
  /** 英文图注 */
  captionEn: string;
  /** 作者展示名（Unsplash 页面上的名字） */
  author: string;
  /** 作者 handle（不含 @） */
  authorHandle: string;
  /** 原始图片页面（核验用） */
  pageUrl: string;
}

export const TRAVEL_PHOTO_LICENSE = 'Unsplash License';
export const TRAVEL_PHOTO_LICENSE_URL = 'https://unsplash.com/license';

export const TRAVEL_PHOTO_CREDITS: Record<string, TravelPhotoCredit> = {
  hangzhou: {
    captionZh: '西湖与对岸塔影',
    captionEn: 'West Lake with a pagoda across the water',
    author: 'Sergio Li',
    authorHandle: 'guiyu',
    pageUrl:
      'https://unsplash.com/photos/a-body-of-water-with-trees-and-a-building-in-the-distance-aMxkGkGD4EE'
  },
  chengdu: {
    captionZh: '安顺廊桥夜景',
    captionEn: 'Anshun Bridge at night',
    author: 'Zain Lee',
    authorHandle: 'zzpsok',
    pageUrl:
      'https://unsplash.com/photos/photography-of-building-and-bridge-during-nighttime-ogCzbpkxdK4'
  },
  xian: {
    captionZh: '秦始皇兵马俑',
    captionEn: 'The Terracotta Army of Qin Shi Huang',
    author: 'Aaron Greenwood',
    authorHandle: 'onevibe',
    pageUrl: 'https://unsplash.com/photos/terracotta-soldiers-xZDWEEMS3sA'
  },
  xiamen: {
    captionZh: '鼓浪屿与厦门海岸',
    captionEn: 'Gulangyu Island and the Xiamen waterfront',
    author: 'Bangyu Wang',
    authorHandle: 'bangyuwang',
    pageUrl:
      'https://unsplash.com/photos/white-and-blue-boat-on-water-near-city-buildings-during-daytime-xRi_L0sfaTQ'
  },
  qingdao: {
    captionZh: '老城红瓦与海岸',
    captionEn: 'Old-town red roofs above the coast',
    author: 'Rachel T',
    authorHandle: 'rachel2brich',
    pageUrl:
      'https://unsplash.com/photos/coastal-city-with-buildings-overlooking-the-ocean-and-ships-w95u2y-QCgA'
  },
  dali: {
    captionZh: '洱海小岛上的亭台',
    captionEn: 'An island pavilion on Erhai Lake',
    author: 'ün LIU',
    authorHandle: 'vixxer',
    pageUrl:
      'https://unsplash.com/photos/a-small-island-in-the-middle-of-a-body-of-water-WTUuc7_RTYg'
  },
  beijing: {
    captionZh: '天坛祈年殿',
    captionEn: 'Hall of Prayer for Good Harvests, Temple of Heaven',
    author: 'Victor He',
    authorHandle: 'victorhwn725',
    pageUrl: 'https://unsplash.com/photos/temple-of-heaven-in-beijing-0xn9T2cEigE'
  },
  changsha: {
    captionZh: '岳麓山爱晚亭',
    captionEn: 'Aiwan Pavilion on Yuelu Mountain',
    author: 'Bo Zhang',
    authorHandle: 'bozh_ntu',
    pageUrl:
      'https://unsplash.com/photos/a-red-building-with-oriental-writing-on-it-coP3zz5tQ1M'
  },
  suzhou: {
    captionZh: '园林里的临水亭',
    captionEn: 'A waterside pavilion in a Suzhou garden',
    author: 'Sacha Canivet',
    authorHandle: 'sachaaa_c',
    pageUrl:
      'https://unsplash.com/photos/traditional-pavilion-beside-a-tranquil-pond-with-lily-pads-EHvj85mBcvc'
  },
  guilin: {
    captionZh: '喀斯特峰林与河流',
    captionEn: 'Karst peaks and river in Guilin',
    author: 'Jon Geng',
    authorHandle: 'jongeng',
    pageUrl:
      'https://unsplash.com/photos/an-aerial-view-of-a-river-surrounded-by-mountains-4LixEepJBGM'
  }
};
