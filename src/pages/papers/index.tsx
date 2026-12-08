/**
 * pages/papers —— 历年真题库（兼容转发壳，v4 IA 合并 M-1）。
 *
 * 真题主体早已并入题库页（pages/questionBank 的「历年真题」段，两边原本就渲染
 * 同一个 components/PaperLibrary，不存在两份实现）。
 *
 * v4 起本路由**不再是导航页**：旧链接进入后立即转发到
 * pages/questionBank/index?view=papers。保留路由只为不让旧链接 404。
 *
 * 2026-12-07 C1：直链进入（栈里只有壳页）改用 reLaunch 重开目标页；
 * 从站内进来仍用 redirectTo 把壳页从返回栈里替换掉。先渲染「正在打开…」占位，
 * 不再闪一帧空白。
 */
import { useEffect } from 'react';
import ShellOpening from '@/components/ShellOpening';
import { openShellTarget } from '@/utils/shellRedirect';

const TARGET = '/pages/questionBank/index?view=papers';

export default function PapersPage() {
  useEffect(() => {
    openShellTarget(TARGET);
  }, []);

  return <ShellOpening />;
}
