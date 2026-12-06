/**
 * pages/questionBankMistakes —— 错题本（兼容转发壳，v4 IA 合并 M-2）。
 *
 * 错题本已是题库页的页内一段（pages/questionBank 的「错题本」chip）：
 * 数据来源仍是「本机题库 + 答题记录」，实现不再分叉。知识点聚合/筛选/重做来源
 * 这些能力都随实现一起搬进了宿主页（见 pages/questionBank 的 mistakes 段），
 * 本文件只负责不让旧链接 404。
 *
 * v4 起本路由**不再是导航页**：旧链接进入后立即 redirectTo 到
 * pages/questionBank/index?view=mistakes。用 redirectTo（而不是 navigateTo）
 * 把本页从返回栈里替换掉 —— 从学习 Tab 进来仍是 1 步，返回仍回到学习页。
 */
import { useEffect } from 'react';
import { View } from '@tarojs/components';
import Taro from '@tarojs/taro';

const TARGET = '/pages/questionBank/index?view=mistakes';

export default function QuestionBankMistakesPage() {
  useEffect(() => {
    Taro.redirectTo({ url: TARGET }).catch((err) => {
      console.warn('[QuestionBankMistakes] redirect to questionBank failed:', err);
      Taro.reLaunch({ url: '/pages/briefing/index' }).catch(() => {});
    });
  }, []);

  return <View />;
}
