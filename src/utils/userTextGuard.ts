/**
 * Taro 侧的薄包装：只负责把共享模块的判定变成用户看得见的提示。
 *
 * 为什么单独一层：
 *   · `src/contentSafety/index.ts` 必须保持纯函数（课堂子应用用 esbuild 打包，不能带 Taro）；
 *   · 页面只调用这里的 `guardUserText`，提示文案 / 按钮语义只维护一处；
 *   · 不新增任何色值：用 Taro 自带 Modal，跟随现有主题。
 *
 * 处置语义（与任务口径一致）：
 *   · block：不保存，提示“去修改”；用户改完再提交。
 *   · warn ：默认也不保存，但给“仍然保存/发布/提交”的显式出口；
 *            这样辱骂/广告/PII 是提示而不是硬拒，反馈举报也不会被挡住。
 */
import Taro from '@tarojs/taro';
import { screenUserText } from '../contentSafety';
import type { ContentCategory, ContentVerdict, UserSurface } from '../contentSafety';

type Lang = 'zh' | 'en';

const LABELS: Record<ContentCategory, { zh: string; en: string }> = {
  sexual: { zh: '成人/色情类高风险词', en: 'sexual-content risk terms' },
  illegal: { zh: '暴力违法类高风险词', en: 'violent/illegal risk terms' },
  abuse: { zh: '侮辱性用语', en: 'insulting language' },
  ad: { zh: '广告/导流特征', en: 'advertising/solicitation signals' },
  pii: { zh: '手机号/身份证/银行卡等个人信息', en: 'personal information such as phone, ID or bank card' }
};

export interface GuardOptions {
  /** warn 时“仍然保存”的按钮文案；按场景传“仍然发布/仍然提交/仍然使用” */
  keepLabel?: string;
}

function categoryText(categories: ContentCategory[], lang: Lang): string {
  return categories.map((c) => LABELS[c][lang]).join(lang === 'zh' ? '、' : ', ');
}

export function verdictNotice(
  verdict: ContentVerdict,
  lang: Lang,
  opts: GuardOptions = {}
): { title: string; content: string; edit: string; keep: string } {
  const zh = lang !== 'en';
  const what = categoryText(verdict.categories, lang);
  if (verdict.action === 'block') {
    return {
      title: zh ? '内容需要修改' : 'Please edit this',
      content: zh
        ? `检测到${what}，本次没有保存。请修改后再试。`
        : `This contains ${what}; it was not saved. Please edit and try again.`,
      edit: zh ? '去修改' : 'Edit',
      keep: zh ? '仍然保存' : 'Save anyway'
    };
  }
  return {
    title: zh ? '发布前确认' : 'Confirm before posting',
    content: zh
      ? `检测到${what}。你可以先去修改，也可以确认后继续。`
      : `This contains ${what}. You can edit it, or confirm to continue.`,
    edit: zh ? '去修改' : 'Edit',
    keep: opts.keepLabel || (zh ? '仍然保存' : 'Save anyway')
  };
}

/**
 * 保存/发布前调用。返回 true = 可以继续；false = 用户选择去修改，调用方必须中止。
 * 反馈通道的 block 已在共享模块里降级为 warn，所以这里不会把举报挡死。
 */
export async function guardUserText(
  text: string,
  surface: UserSurface,
  lang: Lang,
  opts: GuardOptions = {}
): Promise<boolean> {
  const verdict = screenUserText(text, surface);
  if (verdict.action === 'pass') return true;
  const notice = verdictNotice(verdict, lang, opts);
  try {
    if (verdict.action === 'block') {
      await Taro.showModal({
        title: notice.title,
        content: notice.content,
        confirmText: notice.edit,
        showCancel: false
      });
      return false;
    }
    const res = await Taro.showModal({
      title: notice.title,
      content: notice.content,
      confirmText: notice.edit,
      cancelText: notice.keep,
      showCancel: true
    });
    // 只有用户明确点“仍然保存/发布/提交”才放行；取消/关闭都按“去修改”处理（fail-closed）
    return res.cancel === true;
  } catch (err) {
    console.warn('[userTextGuard] showModal failed:', err);
    return false;
  }
}
