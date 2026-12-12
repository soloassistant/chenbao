/**
 * 天气卡第二层（逐小时走势 / 穿衣依据）的展开态 —— **会话级**记忆（2026-12-10）。
 *
 * 为什么要有这一层：首屏只回答四个结论（现在多少度、体感、要不要带伞、穿什么），
 * 「今天怎么变」和「为什么定这一档」是过程，默认收起；但用户主动展开之后，
 * 重进晨报又缩回去，等于每看一次天气都要再点一次 —— 那不是简洁，是失忆。
 *
 * 为什么只记到会话级：这是「这次看天气时我想看细节」的临时意图，不是长期偏好。
 * H5 用 sessionStorage（与本页草稿同寿命）；小程序没有会话级存储 API ⇒ 退回
 * `Taro.setStorageSync`（持久）。这是平台能力差异，不是口径分叉（与 `utils/inboxEntry`
 * 的收件箱徽标同一套取舍）。
 *
 * 诚实边界：读失败/没存过一律 **收起**（默认态），绝不因为存储异常就把第二层铺开。
 */
import Taro from '@tarojs/taro';

/** 展开态存储键（H5 在 sessionStorage；小程序在 Taro 存储） */
const WEATHER_FOLD_KEY = 'weather-detail-open';

/** 会话级存储：H5 走 window.sessionStorage；小程序返回 null，调用方退回 Taro 存储 */
function session(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.sessionStorage || null;
  } catch {
    // 隐私模式/被策略禁用时访问 sessionStorage 会抛
    return null;
  }
}

/** 读展开态：没存过 / 非真值一律 false（默认收起） */
export function readWeatherFold(): boolean {
  try {
    const store = session();
    const raw = store ? store.getItem(WEATHER_FOLD_KEY) : Taro.getStorageSync(WEATHER_FOLD_KEY);
    return raw === true || raw === 1 || raw === '1';
  } catch {
    return false;
  }
}

/** 写展开态：写不进去只是少了记忆，不影响本次展开/收起 */
export function writeWeatherFold(open: boolean): void {
  try {
    const store = session();
    if (store) store.setItem(WEATHER_FOLD_KEY, open ? '1' : '0');
    else Taro.setStorageSync(WEATHER_FOLD_KEY, open ? 1 : 0);
  } catch {
    /* 静默失败：视觉状态仍然正确，只是下次进来回到默认收起 */
  }
}
