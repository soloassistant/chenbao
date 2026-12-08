/**
 * PaperLibrary —— 历年真题**卷目库**主体（组件）。
 *
 * 为什么做成组件：真题库要「并入题库页」（同一个入口下两个 tab），
 * 同时保留原独立页（老链接不能死）。两份实现必然分叉 —— 这个仓库已经吃过一次
 * 「两处副本逐字一致」的亏（static-server 的旧副本），所以这里只留一份实现，
 * 两个页面都渲染它。样式也直接复用 pages/papers 的 module.scss，不复制第二份。
 *
 * 边界（2026-12-08）：本组件只展示书目信息（考试局 / 科目 / 单元 / 考季），
 * **不提供试卷、评分标准或「开考」外链** —— 那三个都是下载入口。
 * 站内唯一可开考的是 paperStructures.json 里的**自编样例卷**（标题里明确写「非历年真题」）；
 * 要练真题，用你自己持有的卷子，不从这里下载。
 * 页脚只允许指向官方考纲 / 科目说明页（见 OFFICIAL_SYLLABUS）。
 */
import { useCallback, useMemo, useState } from 'react';
import { View, Text, ScrollView } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { useT } from '@/store/language';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import { PAPER_BOARDS, groupUnits, totalPapers, type SessionRow } from '@/data/papers';
import { bindingForSubject, bindingForUnit, type PaperExamBinding } from '@/data/paperExamMap';
import { listPaperStructures } from '@/services/paperExam';
import type { Board, Level } from '@/types/questionBank';
import { openExternalPage } from '@/utils/externalLink';
import { pressableProps } from '@/utils/a11y';
import styles from '@/pages/papers/index.module.scss';

/** 各考试局的**官方考纲 / 科目说明页**（2026-12-08 逐条实测 HTTP 200）。
 *
 *  边界：这里只许放官方资格/大纲/科目说明页；**不得**指向任何可下载试卷或评分标准的页面。
 *  换链接前先想清楚：一个「点开就能拿到 PDF」的地址放进来，等于把下载入口又开了。
 */
const OFFICIAL_SYLLABUS: Record<string, string> = {
  // Pearson Edexcel International AS/A Levels（官方资格页：科目可用性 + 大纲入口）
  edexcel: 'https://qualifications.pearson.com/en/qualifications/edexcel-international-advanced-levels.html',
  // AQA 官方 Subjects 页
  aqa: 'https://www.aqa.org.uk/subjects',
  // Cambridge International 官方 Programmes & Qualifications（syllabus）页
  cie: 'https://www.cambridgeinternational.org/programmes-and-qualifications/',
  // 教育部教育考试院官方信息页（不是试题下载站）
  gaokao: 'https://www.neea.edu.cn/',
  // College Board AP 官方课程说明页
  ap: 'https://apcentral.collegeboard.org/courses',
  // IB 官方 DP 课程页
  ib: 'https://www.ibo.org/programmes/diploma-programme/curriculum/'
};

export interface PaperLibraryProps {
  /** 是否自带页头（并入题库页时由外层统一页头，这里不重复渲染） */
  showHeader?: boolean;
  /** 点「组模拟卷」时回调；不传则不显示该按钮 */
  onStartMock?: (payload: {
    binding: PaperExamBinding;
    /** 卷面标题，例如「Edexcel 数学 · 纯数 1」 */
    title: string;
    /** 该单元覆盖的考点（组卷用） */
    tags: string[];
    /** 考试局/层级：交给出题元数据，避免 A-Level 被写成 other */
    board?: Board;
    level?: Level;
  }) => void;
  /** 开考一份**站内结构化卷**（当前只有自编样例；2026-12-08 起不再用真题 PDF 开考）。
   *  qp 必须是 paperStructures.json 里的 `sample://` key，ms 一律空串。
   *  与 onStartMock 的区别：那个是按考点从本地题库组卷；这个直接开内置样例卷。 */
  onStartPaper?: (payload: {
    title: string;
    qp: string;
    ms: string;
    examSystem: string;
    subject: string;
    board?: Board;
    level?: Level;
  }) => void;
}

export default function PaperLibrary({ showHeader = true, onStartMock, onStartPaper }: PaperLibraryProps) {
  const t = useT();
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();

  const [boardId, setBoardId] = useState(PAPER_BOARDS[0].id);
  const board = PAPER_BOARDS.find((b) => b.id === boardId) || PAPER_BOARDS[0];

  const [subjectId, setSubjectId] = useState(board.subjects[0].id);
  const subject = board.subjects.find((s) => s.id === subjectId) || board.subjects[0];

  const groups = useMemo(() => groupUnits(subject), [subject]);

  /**
   * 站内唯一内置卷：**自编样例**（非历年真题）。
   * 从结构化索引取唯一一条 —— 不在 UI 里重复写 qp 字符串，避免数据与入口两处漂移。
   */
  const sample = useMemo(() => {
    const entries = Object.entries(listPaperStructures());
    return entries.length ? { qp: entries[0][0], paper: entries[0][1] } : null;
  }, []);

  const [unitBase, setUnitBase] = useState(groups[0].base);
  // 已知考试局/层级就往下传；不认识的值不猜，交给 resolveGenMetadata 兜底
  const boardMeta = (['cie', 'edexcel', 'aqa', 'ocr', 'collegeboard', 'ibo', 'china_moe'].includes(board.id)
    ? board.id
    : undefined) as Board | undefined;
  // 换考试局/科目后旧单元可能不存在 —— 派生兜底，不用 effect 去「修正状态」
  const activeBase = groups.some((g) => g.base === unitBase) ? unitBase : groups[0].base;
  const active = groups.find((g) => g.base === activeBase) || groups[0];
  const levelMeta = (['hl', 'sl', 'as', 'a2', 'foundation', 'higher', 'standard', 'na'].includes(String(activeBase).toLowerCase())
    ? String(activeBase).toLowerCase()
    : undefined) as Level | undefined;

  const yearGroups = useMemo(() => {
    const out: { year: number; rows: SessionRow[] }[] = [];
    for (const row of active.rows) {
      const last = out[out.length - 1];
      if (last && last.year === row.y) last.rows.push(row);
      else out.push({ year: row.y, rows: [row] });
    }
    return out;
  }, [active]);

  /** 当前选中单元能不能组卷 —— 没有显式考点映射的一律组不了 */
  const mockBinding = useMemo(
    () => bindingForUnit(board.id, subject.id, active.base) || bindingForSubject(board.id, subject.id),
    [board.id, subject.id, active.base]
  );

  const back = useCallback(() => {
    if (Taro.getCurrentPages().length > 1) {
      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/learn/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/learn/index' });
  }, []);

  const open = useCallback(
    async (url: string) => {
      if (!url) return;
      const res = await openExternalPage(url);
      if (res === 'copied') {
        Taro.showToast({ title: t('papers.copiedHint'), icon: 'none', duration: 2500 });
      } else if (res === 'failed') {
        // 静默失败＝用户以为点坏了，必须出声音
        Taro.showToast({ title: t('papers.openFailed'), icon: 'none' });
      }
    },
    [t]
  );

  /**
   * 点考点 → 题库已按「体系 + 学科 + 知识点」筛好（2026-12-03）。
   *
   * 为什么不「按章节拆卷」：本组件只存书目索引，不存 PDF、不解析题目（见文件头）。
   * 所以这里做的不是拆题，而是把「这套卷考哪些考点」摊开，点一个就进题库按该考点练 ——
   * 真题与章节练习据此连上，且不需要碰任何版权内容。
   */
  const openTagPractice = (tag: string) => {
    if (!mockBinding) return;
    Taro.navigateTo({
      url: `/pages/questionBank/index?system=${encodeURIComponent(
        mockBinding.examSystem
      )}&subject=${encodeURIComponent(mockBinding.subject)}&tag=${encodeURIComponent(tag)}`
    }).catch((err) => console.warn('[PaperLibrary] openTagPractice failed:', err));
  };

  const pickBoard = (id: string) => {    if (id === boardId) return;
    const next = PAPER_BOARDS.find((b) => b.id === id);
    if (!next) return;
    setBoardId(id);
    setSubjectId(next.subjects[0].id);
    const nextGroups = groupUnits(next.subjects[0]);
    setUnitBase(nextGroups[0].base);
  };

  const pickSubject = (id: string) => {
    if (id === subjectId) return;
    const next = board.subjects.find((s) => s.id === id);
    if (!next) return;
    setSubjectId(id);
    setUnitBase(groupUnits(next)[0].base);
  };

  const startMock = () => {
    if (!onStartMock || !mockBinding) return;
    onStartMock({
      binding: mockBinding,
      title: `${board.name} ${subject.name} · ${active.label || active.base}`,
      tags: mockBinding.tags,
      board: boardMeta,
      level: levelMeta
    });
  };

  /** 开考自编样例卷：board 写 other —— 它不对应任何真实考试局，别被当成 Edexcel/AQA 的卷子 */
  const startSample = () => {
    if (!onStartPaper || !sample) return;
    onStartPaper({
      title: sample.paper.title,
      qp: sample.qp,
      ms: '',
      examSystem: 'alevel',
      subject: 'mathematics',
      board: 'other',
      level: 'na'
    });
  };

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      {showHeader ? (
        <View className={styles.header}>
          <View className={styles.back} onClick={back} {...pressableProps(t('common.back'))}>
            <Text className={styles.backIcon}>‹</Text>
            <Text className={styles.backText}>{t('common.back')}</Text>
          </View>
          <Text className={styles.title}>{t('papers.title')}</Text>
          <Text className={styles.subtitle}>{t('papers.subtitle', { count: totalPapers() })}</Text>
        </View>
      ) : null}

      {/* 考试局 */}
      <View className={styles.tabRow}>
        {PAPER_BOARDS.map((b) => (
          <View
            key={b.id}
            className={classnames(styles.tab, b.id === board.id && styles.tabActive)}
            onClick={() => pickBoard(b.id)}
            {...pressableProps(`${t('papers.boardLabel')}：${b.name}`)}
          >
            <Text className={classnames(styles.tabText, b.id === board.id && styles.tabTextActive)}>
              {b.name}
            </Text>
          </View>
        ))}
      </View>

      {/* 科目 */}
      <View className={styles.tabRow}>
        {board.subjects.map((s) => (
          <View
            key={s.id}
            className={classnames(styles.tabSm, s.id === subject.id && styles.tabSmActive)}
            onClick={() => pickSubject(s.id)}
            {...pressableProps(`${t('papers.subjectLabel')}：${s.name}`)}
          >
            <Text className={classnames(styles.tabSmText, s.id === subject.id && styles.tabSmTextActive)}>
              {s.name}
            </Text>
          </View>
        ))}
        <Text className={styles.subjectMeta}>{t('papers.paperCount', { count: subject.qpCount })}</Text>
      </View>

      {/* 单元 */}
      <ScrollView className={styles.unitBar} scrollX enableFlex>
        <View className={styles.unitBarInner}>
          {groups.map((g) => (
            <View
              key={g.base}
              className={classnames(styles.unitChip, g.base === active.base && styles.unitChipActive)}
              onClick={() => setUnitBase(g.base)}
              {...pressableProps(`${t('papers.unitLabel')}：${g.base} ${g.label}`)}
            >
              <Text className={classnames(styles.unitCode, g.base === active.base && styles.unitCodeActive)}>
                {g.base}
              </Text>
              <Text className={classnames(styles.unitName, g.base === active.base && styles.unitNameActive)}>
                {g.label}
              </Text>
            </View>
          ))}
        </View>
      </ScrollView>

      {/* 站内唯一可开考的卷：自编样例（非历年真题）。
          放在列表上方且只有一张：用户先看到「能做什么」，再看到「这里只有卷目」。 */}
      {sample && onStartPaper ? (
        <View className={styles.sampleCard}>
          <Text className={styles.sampleBadge}>{t('papers.sampleBadge')}</Text>
          <Text className={styles.sampleTitle}>{sample.paper.title}</Text>
          <Text className={styles.sampleMeta}>
            {t('papers.sampleMeta', {
              n: String(sample.paper.questions.length),
              marks: String(sample.paper.totalMarks),
              min: String(sample.paper.durationMin)
            })}
          </Text>
          <View
            className={styles.sampleAction}
            onClick={startSample}
            {...pressableProps(`${t('papers.inlineStart')}：${sample.paper.title}`)}
          >
            <Text className={styles.sampleActionText}>{t('papers.inlineStart')} →</Text>
          </View>
        </View>
      ) : null}

      {/* 覆盖的考点（2026-12-03）：点一个直接去题库按该考点练 ——
          这是「按章节练真题」在不存卷、不解析题的前提下能做到的形态 */}
      {mockBinding ? (
        <View className={styles.tagBlock}>
          <Text className={styles.tagBlockTitle}>
            {t('papers.tagsTitle')} · {mockBinding.tags.length}
          </Text>
          <View className={styles.tagChips}>
            {mockBinding.tags.map((tg) => (
              <Text key={tg} className={styles.tagChip} onClick={() => openTagPractice(tg)}>
                {tg}
              </Text>
            ))}
          </View>
        </View>
      ) : null}

      {/* 组模拟卷：没有显式考点映射的单元组不了 —— 直接说清，不给假入口 */}
      {onStartMock ? (
        <View className={styles.note}>
          {mockBinding ? (
            <View
              className={styles.noteLink}
              onClick={startMock}
              {...pressableProps(t('papers.mockStart'))}
            >
              <Text className={styles.noteLinkText}>{t('papers.mockStart')} →</Text>
            </View>
          ) : (
            <Text className={styles.noteText}>{t('papers.mockUnsupported')}</Text>
          )}
        </View>
      ) : null}

      {/* 考季列表 */}
      <View className={styles.list}>
        {yearGroups.map((yg) => (
          <View key={yg.year} className={styles.yearBlock}>
            <Text className={styles.yearTitle}>{t('papers.yearLabel', { year: yg.year })}</Text>
            {yg.rows.map((row) => (
              <View key={`${row.code}-${row.y}-${row.m}-${row.tag || ''}`} className={styles.row}>
                <View className={styles.rowLeft}>
                  <Text className={styles.rowDate}>{t('papers.sessionLabel', { m: row.m })}</Text>
                  {row.tag || row.variant ? (
                    <Text className={styles.variantTag}>{row.tag || row.code}</Text>
                  ) : null}
                </View>
                {/* 只标「仅卷目」：2026-12-08 起本页不再提供试卷 / 评分标准 / 开考入口。
                    不给假按钮，也不做「点进去才知道没有」的二次跳转。 */}
                <Text className={styles.catalogOnly}>{t('papers.catalogOnly')}</Text>
              </View>
            ))}
          </View>
        ))}
      </View>

      <View className={styles.note}>
        <Text className={styles.noteText}>{t('papers.sourceNote')}</Text>
        <View
          className={styles.noteLink}
          onClick={() => void open(OFFICIAL_SYLLABUS[board.id] || OFFICIAL_SYLLABUS.cie)}
          {...pressableProps(t('papers.sourceVisit'))}
        >
          <Text className={styles.noteLinkText}>{t('papers.sourceVisit')} ↗</Text>
        </View>
      </View>
    </View>
  );
}
