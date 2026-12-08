/**
 * pages/questionBankMistakes —— 错题本（接入批次 5/6）。
 * 数据来自「本机题库 + 答题记录」两处：任一读取失败都渲染失败态 + 重试，
 * 不许把「记录读不出来」显示成「没有错题」。已删除题目不会出现在列表里。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { appStorage } from '@/utils/appStorage';
import { useT } from '@/store/language';
import { runtimeIsEn } from '@/utils/langRuntime';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import type { Question } from '@/types/questionBank';
import type { ProgressEntry } from '@/data/questionBankProgress';
import { createQuestionBankProgress } from '@/data/questionBankProgress';
import { loadQuestionBank } from '@/data/questionBankQuery';
import styles from '../questionBank/shared.module.scss';

/**
 * 页内双语字典（2026-12-03）。
 * 为什么不复用题库页的 QB_PAGE_TEXT：那是页面模块的导出，跨页 import 会把整个题库页
 * 拖进错题本的包里（Taro 对页面模块不做 tree-shaking）。
 */
const MISTAKE_TEXT: Record<'zh' | 'en', { byTag: string; all: string }> = {
  zh: { byTag: '按知识点看', all: '全部' },
  en: { byTag: 'By topic', all: 'All' }
};

interface MistakeItem { entry: ProgressEntry; question: Question }
type LoadState =
  | { status: 'loading' }
  | { status: 'error'; source: 'bank' | 'progress'; message: string }
  | { status: 'ready'; items: MistakeItem[] };

export default function QuestionBankMistakesPage() {
  const { resolved } = useThemeMode();
  const t = useT();
  const { theme } = useThemeStore();
  const [view, setView] = useState<LoadState>({ status: 'loading' });
  /** 知识点筛选（2026-12-03）：错题本能按知识点看，才谈得上「定位薄弱」 */
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const copy = MISTAKE_TEXT[runtimeIsEn() ? 'en' : 'zh'];

  const load = useCallback(() => {
    setView({ status: 'loading' });
    void Promise.resolve().then(() => {
      const bank = loadQuestionBank(appStorage());
      if (bank.status === 'error') {
        setView({ status: 'error', source: 'bank', message: bank.message });
        return;
      }
      try {
        const entries = createQuestionBankProgress(appStorage()).mistakes();
        const items = entries
          .map((entry) => ({ entry, question: bank.questions.find((q) => q.id === entry.questionId) }))
          .filter((x): x is MistakeItem => !!x.question);
        setView({ status: 'ready', items });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setView({ status: 'error', source: 'progress', message });
      }
    });
  }, []);
  useEffect(load, [load]);

  const items = view.status === 'ready' ? view.items : [];

  /* 按知识点聚合错题（2026-12-03）：改前只有一条按时间排的清单，
     用户看不出「函数与导数错了 5 次」「解三角形错了 3 次」。
     这里按题量降序给出可点的知识点 —— 这是从「存错题」到「定位薄弱」的那一步。 */
  const tagCounts = useMemo(() => {
    const acc = new Map<string, number>();
    for (const it of items) {
      for (const tg of it.question.knowledgeTags || []) acc.set(tg, (acc.get(tg) || 0) + 1);
    }
    return [...acc.entries()].sort((a, b) => b[1] - a[1]);
  }, [items]);

  const shown = tagFilter
    ? items.filter((it) => (it.question.knowledgeTags || []).includes(tagFilter))
    : items;

  const backToList = () => {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/questionBank/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/questionBank/index' });
  };

  const redo = (id: string) => {
    Taro.navigateTo({ url: `/pages/questionBankAnswer/index?id=${id}` }).catch((err) =>
      console.warn('[QuestionBankMistakes] navigate failed:', err)
    );
  };

  const renderBody = () => {
    if (view.status === 'loading') {
      return <View className={styles.state}><Text className={styles.stateTitle}>{t('qb.loading')}</Text></View>;
    }
    if (view.status === 'error') {
      return (
        <View className={styles.state}>
          <Text className={styles.stateIcon}>⚠️</Text>
          <Text className={styles.stateTitle}>{t(view.source === 'bank' ? 'qb.loadFailed' : 'qb.progressFailed')}</Text>
          <Text className={styles.stateDesc}>{t(view.source === 'bank' ? 'qb.loadFailedHint' : 'qb.progressFailedHint')}</Text>
          <View className={styles.retry} onClick={load}><Text className={styles.retryText}>{t('qb.retry')}</Text></View>
        </View>
      );
    }
    if (items.length === 0) {
      return (
        <View className={styles.state}>
          <Text className={styles.stateIcon}>✅</Text>
          <Text className={styles.stateTitle}>{t('qb.mistakesEmpty')}</Text>
          <Text className={styles.stateDesc}>{t('qb.mistakesEmptyHint')}</Text>
        </View>
      );
    }
    return shown.map(({ entry, question }) => (
      <View key={entry.questionId} className={styles.card} onClick={() => redo(entry.questionId)}>
        <Text className={styles.stem} numberOfLines={2}>{question.stem}</Text>
        <View className={styles.meta}>
          <Text className={styles.badge}>{t(`qb.system.${question.examSystem}`)}</Text>
          <Text className={styles.badge}>{question.subject}</Text>
          <Text className={styles.badge}>{t('qb.wrongTimes', { n: entry.wrongCount })}</Text>
          <Text className={styles.badge}>{t('qb.redo')}</Text>
        </View>
      </View>
    ));
  };

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.header}>
        <View className={styles.back} onClick={backToList}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>{t('common.back')}</Text>
        </View>
        <Text className={styles.title}>{t('qb.mistakesTitle')}</Text>
      </View>
      {view.status === 'ready' && items.length > 0 ? (
        <Text className={styles.count}>{t('qb.count', { n: items.length })}</Text>
      ) : null}
      {/* 知识点分布：只在有多个知识点时出现（只有一个的话筛选没有意义） */}
      {view.status === 'ready' && tagCounts.length > 1 ? (
        <View className={styles.chips}>
          <Text
            className={!tagFilter ? `${styles.chip} ${styles.chipActive}` : styles.chip}
            onClick={() => setTagFilter(null)}
          >
            {copy.all}
          </Text>
          {tagCounts.map(([tg, n]) => (
            <Text
              key={tg}
              className={tg === tagFilter ? `${styles.chip} ${styles.chipActive}` : styles.chip}
              onClick={() => setTagFilter(tg)}
            >
              {tg} · {n}
            </Text>
          ))}
        </View>
      ) : null}
      {renderBody()}
    </View>
  );
}
