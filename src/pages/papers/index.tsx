/**
 * pages/papers —— 历年真题库（兼容转发壳，v4 IA 合并 M-1）。
 *
 * 真题主体早已并入题库页（pages/questionBank 的「历年真题」段，两边原本就渲染
 * 同一个 components/PaperLibrary，不存在两份实现）。
 *
 * v4 起本路由**不再是导航页**：旧链接进入后立即 redirectTo 到
 * pages/questionBank/index?view=papers。保留路由只为不让旧链接 404；
 * 用 redirectTo（而不是 navigateTo）可以把本页从返回栈里替换掉 ——
 * 从学习 Tab 进来仍是 1 步，返回仍回到学习页，不会多出一跳空壳。
 */
import { useEffect } from 'react';
import { View } from '@tarojs/components';
import Taro from '@tarojs/taro';

const TARGET = '/pages/questionBank/index?view=papers';

export default function PapersPage() {
  useEffect(() => {
    Taro.redirectTo({ url: TARGET }).catch((err) => {
      console.warn('[Papers] redirect to questionBank failed:', err);
      Taro.reLaunch({ url: '/pages/briefing/index' }).catch(() => {});
    });
  }, []);

  return <View />;
}
