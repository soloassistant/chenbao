/**
 * 词图清单（2026-12-10）—— 一词一图，图和词义对得上才进这张表。
 *
 * 规则（验收要看）：
 *   · 只用可商用、免授权的来源：Pexels 图库（Pexels License）或本任务生成的图；
 *     不抓搜索引擎、不用任何词书自带的图。
 *   · 文件统一 720×405 WebP（卡片显示 360×203，按 2 倍出图），放在 src/assets/word-images/，
 *     由 .tools/copy-assets.js 拷到产物 assets/word-images/。
 *   · 每张登记来源、许可、作者/资产号 —— 交付文档里的许可清单由这张表生成。
 *   · 抽象词找不到贴切的实拍就不放图（image 缺省），题目自动避开图片题，
 *     改考释义/拼写/例句，不硬凑一张不相干的风景。
 *
 * ⚠️ 新增图片：先落文件，再在这里登记，缺一不可（缺文件会烂图，缺登记会漏署名）。
 */

export type WordImageSource = 'generated' | 'pexels';

export interface WordImage {
  /** 相对产物根的路径（Taro publicPath 为 './'，两种部署都在根下） */
  src: string;
  /** 出图尺寸（= 显示尺寸的 2 倍） */
  width: number;
  height: number;
  source: WordImageSource;
  /** 许可名（展示用） */
  license: string;
  /** 作者 / 资产号（可核查） */
  credit: string;
  /** 原始页（可点开核对；生成图没有） */
  url?: string;
}

const PEXELS_LICENSE = 'Pexels License（可商用、免授权、无需署名）';
const GENERATED_LICENSE = 'AI 生成（本次任务产出，无第三方素材）';

export const WORD_IMAGES: Record<string, WordImage> = {
  umbrella: {
    src: 'assets/word-images/umbrella.webp',
    width: 720,
    height: 405,
    source: 'generated',
    license: GENERATED_LICENSE,
    credit: 'MiniMax image · node 472325064032851'
  },
  bicycle: {
    src: 'assets/word-images/bicycle.webp',
    width: 720,
    height: 405,
    source: 'generated',
    license: GENERATED_LICENSE,
    credit: 'MiniMax image · node 472325115687305'
  },
  coffee: {
    src: 'assets/word-images/coffee.webp',
    width: 720,
    height: 405,
    source: 'generated',
    license: GENERATED_LICENSE,
    credit: 'MiniMax image · node 472324353118586'
  },
  airport: {
    src: 'assets/word-images/airport.webp',
    width: 720,
    height: 405,
    source: 'generated',
    license: GENERATED_LICENSE,
    credit: 'MiniMax image · node 472324610596988'
  },
  hospital: {
    src: 'assets/word-images/hospital.webp',
    width: 720,
    height: 405,
    source: 'generated',
    license: 'AI 生成（本次任务产出，无第三方素材）',
    credit: 'MiniMax image · node 472325069074906'
  },
  library: {
    src: 'assets/word-images/library.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Pexels 用户（见照片页）',
    url: 'https://www.pexels.com/photo/38323235/'
  },
  kitchen: {
    src: 'assets/word-images/kitchen.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Hiba Q. Omar',
    url: 'https://www.pexels.com/photo/15220867/'
  },
  garden: {
    src: 'assets/word-images/garden.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Tobi & Chris',
    url: 'https://www.pexels.com/photo/37639780/'
  },
  bridge: {
    src: 'assets/word-images/bridge.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Liuuu _61',
    url: 'https://www.pexels.com/photo/37948048/'
  },
  camera: {
    src: 'assets/word-images/camera.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Amar Preciado',
    url: 'https://www.pexels.com/photo/12459002/'
  },
  mountain: {
    src: 'assets/word-images/mountain.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Rino Adamo',
    url: 'https://www.pexels.com/photo/34585923/'
  },
  river: {
    src: 'assets/word-images/river.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Erva Nur',
    url: 'https://www.pexels.com/photo/18942292/'
  },
  doctor: {
    src: 'assets/word-images/doctor.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Pexels 用户（见照片页）',
    url: 'https://www.pexels.com/photo/7653116/'
  },
  teacher: {
    src: 'assets/word-images/teacher.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Ahmet Kurt',
    url: 'https://www.pexels.com/photo/35745589/'
  },
  train: {
    src: 'assets/word-images/train.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Glen Zi 加侖子',
    url: 'https://www.pexels.com/photo/40297423/'
  },
  ticket: {
    src: 'assets/word-images/ticket.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'RDNE Stock project',
    url: 'https://www.pexels.com/photo/7310015/'
  },
  window: {
    src: 'assets/word-images/window.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Pexels 用户（见照片页）',
    url: 'https://www.pexels.com/photo/3499125/'
  },
  breakfast: {
    src: 'assets/word-images/breakfast.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'khezez | خزاز',
    url: 'https://www.pexels.com/photo/32334386/'
  },
  market: {
    src: 'assets/word-images/market.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Pexels 用户（见照片页）',
    url: 'https://www.pexels.com/photo/1300975/'
  },
  museum: {
    src: 'assets/word-images/museum.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Fran Zaina',
    url: 'https://www.pexels.com/photo/34136622/'
  },
  restaurant: {
    src: 'assets/word-images/restaurant.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Pexels 用户（见照片页）',
    url: 'https://www.pexels.com/photo/27617913/'
  },
  luggage: {
    src: 'assets/word-images/luggage.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Tima Miroshnichenko',
    url: 'https://www.pexels.com/photo/7009459/'
  },
  laptop: {
    src: 'assets/word-images/laptop.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'Daniil Komov',
    url: 'https://www.pexels.com/photo/34804002/'
  },
  passport: {
    src: 'assets/word-images/passport.webp',
    width: 720,
    height: 405,
    source: 'pexels',
    license: PEXELS_LICENSE,
    credit: 'DΛVΞ GΛRCIΛ',
    url: 'https://www.pexels.com/photo/39356221/'
  }
};

export function imageOf(term: string): string | undefined {
  return WORD_IMAGES[term]?.src;
}
