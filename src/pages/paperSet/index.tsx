/**
 * pages/paperSet —— 内置真题套卷列表（2026-12-10）。
 *
 * 入口在题库页（「内置真题」）。列表只做四件事：开卷、看答案、编辑、导入/导出 JSON。
 * 读取失败有独立失败态；空态给「载入内置真题」，绝不把「没载入」渲染成「没有真题」。
 */
import { useCallback, useEffect, useState } from 'react';
import { View, Text, Textarea } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { appStorage } from '@/utils/appStorage';
import { useT } from '@/store/language';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import type { PaperSet } from '@/types/paperSet';
import { createPaperSetRepo, createPaperProgressRepo } from '@/data/paperSetRepo';
import { PAPER_SET_SEED } from '@/data/paperSetSeed';
import { pressableProps } from '@/utils/a11y';
import styles from '../questionBank/shared.module.scss';

type ViewState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; papers: PaperSet[] };

export default function PaperSetPage() {
  const { resolved } = useThemeMode();
  const t = useT();
  const { theme } = useThemeStore();
  const [view, setView] = useState<ViewState>({ status: 'loading' });
  const [importText, setImportText] = useState('');
  const [exportText, setExportText] = useState('');

  const load = useCallback(() => {
    setView({ status: 'loading' });
    void Promise.resolve().then(() => {
      try {
        setView({ status: 'ready', papers: createPaperSetRepo(appStorage()).list() });
      } catch (err) {
        setView({ status: 'error', message: err instanceof Error ? err.message : String(err) });
      }
    });
  }, []);
  useEffect(load, [load]);

  const papers = view.status === 'ready' ? view.papers : [];

  const back = () => {
    if (Taro.getCurrentPages().length > 1) {
      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/questionBank/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/questionBank/index' });
  };

  const openPaper = (paper: PaperSet, review = false) => {
    Taro.navigateTo({ url: `/pages/paperSetAnswer/index?id=${paper.id}${review ? '&mode=review' : ''}` }).catch((err) =>
      console.warn('[PaperSet] navigate failed:', err)
    );
  };

  const openEditor = (paperId?: string) => {
    Taro.navigateTo({ url: `/pages/paperSetEdit/index${paperId ? `?id=${paperId}` : ''}` }).catch((err) =>
      console.warn('[PaperSet] navigate failed:', err)
    );
  };

  const seed = () => {
    try {
      const added = createPaperSetRepo(appStorage()).seed(PAPER_SET_SEED);
      Taro.showToast({ title: t('paper.seedDone', { n: added }), icon: 'none' });
      load();
    } catch (err) {
      console.error('[PaperSet] seed failed:', err);
      Taro.showToast({ title: t('paper.seedFailed'), icon: 'none' });
    }
  };

  const remove = (paper: PaperSet) => {
    void Taro.showModal({ title: t('paper.removeTitle'), content: t('paper.removeConfirm', { title: paper.title }) })
      .then((res) => {
        if (!res.confirm) return;
        createPaperSetRepo(appStorage()).remove(paper.id);
        load();
      });
  };

  const exportJson = () => {
    try {
      const json = createPaperSetRepo(appStorage()).exportJson();
      setExportText(json);
      void Taro.setClipboardData({ data: json }).then(() => Taro.showToast({ title: t('paper.copied'), icon: 'none' }));
    } catch (err) {
      console.error('[PaperSet] export failed:', err);
      Taro.showToast({ title: t('paper.exportFailed'), icon: 'none' });
    }
  };

  const importJson = () => {
    try {
      const result = createPaperSetRepo(appStorage()).importJson(importText);
      setImportText('');
      Taro.showToast({ title: t('paper.importDone', { added: result.added, updated: result.updated }), icon: 'none' });
      load();
    } catch (err) {
      console.error('[PaperSet] import failed:', err);
      Taro.showToast({ title: t('paper.importFailed'), icon: 'none' });
    }
  };

  const progressOf = (paper: PaperSet) => {
    try {
      const progress = createPaperProgressRepo(appStorage()).get(paper.id);
      return { done: progress?.records.length ?? 0, total: paper.questions.length, submitted: !!progress?.submittedAt };
    } catch {
      return { done: 0, total: paper.questions.length, submitted: false };
    }
  };

  const renderBody = () => {
    if (view.status === 'loading') {
      return <View className={styles.state}><Text className={styles.stateTitle}>{t('paper.loading')}</Text></View>;
    }
    if (view.status === 'error') {
      return (
        <View className={styles.state}>
          <Text className={styles.stateIcon}>⚠️</Text>
          <Text className={styles.stateTitle}>{t('paper.loadFailed')}</Text>
          <Text className={styles.stateDesc}>{view.message}</Text>
          <View className={styles.retry} onClick={load}><Text className={styles.retryText}>{t('paper.retry')}</Text></View>
        </View>
      );
    }
    if (papers.length === 0) {
      return (
        <View className={styles.state}>
          <Text className={styles.stateIcon}>📄</Text>
          <Text className={styles.stateTitle}>{t('paper.empty')}</Text>
          <Text className={styles.stateDesc}>{t('paper.emptyHint')}</Text>
          <View className={styles.primaryBtn} onClick={seed} {...pressableProps(t('paper.seedCta'))}>
            <Text className={styles.primaryText}>{t('paper.seedCta')}</Text>
          </View>
        </View>
      );
    }
    return papers.map((paper) => {
      const p = progressOf(paper);
      return (
        <View key={paper.id} className={styles.paperCard}>
          <Text className={styles.paperTitle}>{paper.title}</Text>
          <View className={styles.paperMetaRow}>
            <Text className={styles.badge}>{t(`qb.system.${paper.examSystem}`)}</Text>
            <Text className={styles.badge}>{paper.subject}</Text>
            <Text className={styles.badge}>{paper.year}</Text>
            <Text className={styles.badge}>{t('paper.questionCount', { n: paper.questions.length })}</Text>
            <Text className={styles.badge}>{t('paper.progress', { done: p.done, total: p.total })}</Text>
            {p.submitted ? <Text className={styles.badge}>{t('paper.submitted')}</Text> : null}
          </View>
          <Text className={styles.paperNote}>{paper.sourceNote}</Text>
          <View className={styles.paperActions}>
            <View className={styles.linkAction} onClick={() => openPaper(paper)} {...pressableProps(t('paper.start'))}>
              <Text>{t('paper.start')}</Text>
            </View>
            <View className={styles.linkActionGhost} onClick={() => openPaper(paper, true)} {...pressableProps(t('paper.review'))}>
              <Text>{t('paper.review')}</Text>
            </View>
            <View className={styles.linkActionGhost} onClick={() => openEditor(paper.id)} {...pressableProps(t('paper.edit'))}>
              <Text>{t('paper.edit')}</Text>
            </View>
            <View className={styles.linkActionGhost} onClick={() => remove(paper)} {...pressableProps(t('paper.remove'))}>
              <Text>{t('paper.remove')}</Text>
            </View>
          </View>
        </View>
      );
    });
  };

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.header}>
        <View className={styles.back} onClick={back}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>{t('common.back')}</Text>
        </View>
        <Text className={styles.title}>{t('paper.title')}</Text>
        <View className={styles.headerLinks}>
          <Text className={styles.headerAction} onClick={() => openEditor()}>{t('paper.new')}</Text>
          <Text className={styles.headerAction} onClick={exportJson}>{t('paper.export')}</Text>
        </View>
      </View>

      {papers.length > 0 ? (
        <>
          <Text className={styles.count}>{t('paper.listHint')}</Text>
          {renderBody()}
        </>
      ) : renderBody()}

      <View className={styles.paperCard}>
        <Text className={styles.paperTitle}>{t('paper.importTitle')}</Text>
        <Text className={styles.paperNote}>{t('paper.importHint')}</Text>
        <Textarea
          className={styles.formTextarea}
          value={importText}
          placeholder={t('paper.importPlaceholder')}
          onInput={(e) => setImportText(e.detail.value)}
        />
        <View className={styles.paperActions}>
          <View className={styles.linkAction} onClick={importJson}>
            <Text>{t('paper.import')}</Text>
          </View>
        </View>
        {exportText ? <Text className={styles.paperNote}>{t('paper.exportHint')}</Text> : null}
      </View>
    </View>
  );
}
