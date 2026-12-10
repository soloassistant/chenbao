/**
 * NavIcon —— 导航与功能位的统一线稿图标（2026-12-10）
 *
 * 为什么要有这个组件：左栏 12 项、右栏 2 个入口、页内 3 条横幅原来各画一个 emoji
 * （📚 🔥 📅 📥 🏃 🛍️ 🧳 🧾 📈 ⚙️ 🙂 🛒 🔍 ⏰ ⚡ 🧺）。emoji 是彩色位图：
 * 颜色不跟主题走、深色档只能靠「暖浅底 + 黑 emoji」打补丁，一屏里和页头那套 24/1.5 线稿
 * 并存就是两种图标语言。这里把它们收进同一套几何。
 *
 * 几何不写在本文件里：源头是 `_src/icons.json`，`node _src/build-icons.mjs` 生成
 * `src/styles/nav-icons.module.scss`（每枚一个 mask-image 的 base64 data-URI）。
 * 为什么是 CSS mask 而不是内联 <svg> / <Image>：
 *   · 小程序 WXML 没有 SVG DOM，内联 svg 在小程序端不渲染；
 *   · PNG 拿不到 currentColor，深色档要再出一套图 = 硬编码色值；
 *   · mask 只认 alpha，颜色交给 `background-color: currentColor`，两端同一份 CSS，
 *     深色档随令牌翻转（与页头四枚同一套做法，见 pages/briefing/index.module.scss）。
 *
 * 无障碍：图标是装饰。父级导航项已经有可读的 aria-label / 可见文字（pressableProps），
 * 所以这里 `aria-hidden` 且**不挂** tabIndex / data-pressable —— 键盘用户的停靠点只该落在
 * 能点的行上，不该落在一枚图标上。
 */
import { View } from '@tarojs/components';
import classnames from 'classnames';
import iconStyles from '@/styles/nav-icons.module.scss';
import styles from './index.module.scss';

/* 类名映射写死而不是 `iconStyles[name]`：CSS Modules 的导出对象是构建产物，
   动态取值既不进类型检查，也挡住了「icons.json 新增一枚但组件没接」这种漂移。
   build-icons.mjs 会反过来扫本文件，缺一个 iconStyles.gXxx 就报错退出。 */
const GLYPH_CLASS = {
  briefing: iconStyles.gBriefing,
  learn: iconStyles.gLearn,
  hotspot: iconStyles.gHotspot,
  calendar: iconStyles.gCalendar,
  inbox: iconStyles.gInbox,
  sport: iconStyles.gSport,
  save: iconStyles.gSave,
  travel: iconStyles.gTravel,
  ledger: iconStyles.gLedger,
  trade: iconStyles.gTrade,
  prefs: iconStyles.gPrefs,
  mine: iconStyles.gMine,
  cart: iconStyles.gCart,
  search: iconStyles.gSearch,
  clock: iconStyles.gClock,
  bolt: iconStyles.gBolt,
  basket: iconStyles.gBasket
} as const;

export type GlyphName = keyof typeof GLYPH_CLASS;

/* 尺寸走类名而不是内联 style：Taro 会把内联里的小写 px 当设计 px（750 基准）再换算一次，
   同一个 24 在两端会得到不同结果；大写 PX 的类名是仓里既有的逃逸写法。 */
const SIZE_CLASS = {
  24: styles.size24,
  20: styles.size20,
  18: styles.size18,
  16: styles.size16
} as const;

export interface NavIconProps {
  name: GlyphName;
  /** 渲染边长，默认 24（左栏/右栏）。横幅一行文字旁用 18。 */
  size?: keyof typeof SIZE_CLASS;
  className?: string;
}

export default function NavIcon({ name, size = 24, className }: NavIconProps) {
  return (
    <View
      className={classnames(styles.icon, GLYPH_CLASS[name], SIZE_CLASS[size], className)}
      aria-hidden='true'
    />
  );
}
