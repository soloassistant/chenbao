/**
 * pages/questionBankMistakes —— 错题本（兼容转发壳，v4 IA 合并 M-2）。
 *
 * 错题本已是题库页的页内一段（pages/questionBank 的「错题本」chip）：
 * 数据来源仍是「本机题库 + 答题记录」，实现不再分叉。知识点聚合/筛选/重做来源
 * 这些能力都随实现一起搬进了宿主页（见 pages/questionBank 的 mistakes 段），
 * 本文件只负责不让旧链接 404。
 *
 * 2026-12-07 C1：直链进入改用 reLaunch，站内进入仍 redirectTo；先给占位，不闪空白。
 */
import { useEffect } from 'react';
import ShellOpening from '@/components/ShellOpening';
import { openShellTarget } from '@/utils/shellRedirect';

const TARGET = '/pages/questionBank/index?view=mistakes';

export default function QuestionBankMistakesPage() {
  useEffect(() => {
    openShellTarget(TARGET);
  }, []);

  return <ShellOpening />;
}
