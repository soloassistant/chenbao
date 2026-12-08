/**
 * 兼容转发壳的统一出口（2026-12-07 C1）。
 *
 * v4 IA 把真题/错题/答题/导入/成绩单并进了宿主页，旧路由保留为壳页。
 * 壳页两条进入路径的语义不同：
 *   · 从站内进来（栈里还有上一页）→ redirectTo 替换壳页，返回仍回到来路；
 *   · 直链进入（栈里只有壳页）→ reLaunch 重开目标页，历史里不留下壳页。
 * 失败一律兜底回晨报并留痕 —— 不能停在空白壳页上。
 */
import Taro from '@tarojs/taro';

export function openShellTarget(target: string): void {
  const run = () => {
    const stack = Taro.getCurrentPages ? Taro.getCurrentPages() : [];
    const go = stack.length > 1 ? Taro.redirectTo({ url: target }) : Taro.reLaunch({ url: target });
    go.catch((err) => {
      console.error('[shell] open target failed:', err);
      Taro.reLaunch({ url: '/pages/briefing/index' }).catch(() => {});
    });
  };
  /**
   * 2026-12-07 C1c：延后 220ms 再跳。
   * 同步跳转会跑在 React 首次绘制之前 —— 「正在打开…」根本没机会上屏（实测
   * 120ms 采样已是目标页，占位一次都没出现）。给 220ms 让占位真的画出来；
   * 只有旧链接会走这里，代价可接受。
   */
  setTimeout(run, 220);
}
