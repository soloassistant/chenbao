/**
 * BrandMark —— 应用标记（桌面左栏品牌位 / 晨报页侧栏品牌位共用）。
 *
 * 图形只有一份源：`src/assets/brand/mark.svg`（96×96，含底板与字形）。
 * 组件里只画**字形**：底板的圆角与品牌红由父容器决定（.logo / .sideLogo 各自沿用
 * 原有尺寸与令牌），所以这里用 CSS mask + background-color，颜色交给 CSS 变量走深浅色
 * —— 与 NavIcon 同一套做法（小程序 WXML 没有 SVG DOM，内联 svg 不渲染）。
 * mask 的 data-URI 由 `.tools/build-brand-assets.mjs` 从 mark.svg 生成到
 * `src/styles/brand-mark.module.scss`，改图形只需改那一份并重跑脚本。
 *
 * 无障碍：图形本身不能只靠形状传达名称 —— 挂 role="img" + aria-label（产品名），
 * 读屏在左栏第一项之前就能念到「私人晨报助理」。旁边的可见标题仍照常可读。
 */
import { View } from '@tarojs/components';
import classnames from 'classnames';
import { useT } from '@/store/language';
import styles from '@/styles/brand-mark.module.scss';

export interface BrandMarkProps {
  className?: string;
}

export default function BrandMark({ className }: BrandMarkProps) {
  const t = useT();
  return (
    <View
      className={classnames(styles.glyph, className)}
      role='img'
      aria-label={t('app.title')}
    />
  );
}
