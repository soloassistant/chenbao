/**
 * 课堂子应用的浏览器入口：由 .tools/build-content-lexicon.mjs 用 esbuild 打成
 * `src/classroom/js/content-safety.js`，在 index.html 里以普通 <script> 引入。
 * 它只是把同一份 `src/contentSafety/index.ts` 暴露到 window.ChenbaoContentSafety，
 * 不复制规则、不联网。
 */
import { screenUserText, CONTENT_SAFETY_META } from './index';
import type { UserSurface } from './index';

const SURFACES: UserSurface[] = ['nickname', 'learnNickname', 'community', 'feedback', 'classroom'];

export function screenText(text: string, surface?: string) {
  const s = (SURFACES as string[]).includes(String(surface)) ? (surface as UserSurface) : 'classroom';
  return screenUserText(text, s);
}

export const meta = CONTENT_SAFETY_META;
