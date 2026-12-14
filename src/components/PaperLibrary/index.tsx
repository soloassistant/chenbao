/**
 * PaperLibrary —— 历年真题库主体（组件）。
 *
 * 为什么做成组件：真题库要「并入题库页」（同一个入口下两个 tab），
 * 同时保留原独立页（老链接不能死）。两份实现必然分叉 —— 这个仓库已经吃过一次
 * 「两处副本逐字一致」的亏（static-server 的旧副本），所以这里只留一份实现，
 * 两个页面都渲染它。样式也直接复用 pages/papers 的 module.scss，不复制第二份。
 *
 * 只做「索引 + 站内副本」：**不把用户送到第三方站点** —— 站内有副本就走同源地址（自托管、哈希校验），
 * 没有副本就明说「站内暂无副本」；站内可作答的卷由 paperStructures.json 提供题面，本组件不解析题目。
 * 版权归各考试局（Pearson Edexcel / AQA / Cambridge International / College Board / 中国教育在线），
 * 来源与版权说明必须保留 —— 这不是装饰，删了就等于把别人的卷子包装成自己的。
 */
import { useCallback, useMemo, useState } from 'react';
import { View, Text, ScrollView } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { useT, type LangKey } from '@/store/language';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import { PAPER_BOARDS, groupUnits, totalPapers, type SessionRow } from '@/data/papers';
import { bindingForSubject, bindingForUnit, type PaperExamBinding } from '@/data/paperExamMap';
import { hasPaperStructure } from '@/services/paperExam';
import { hasSubjectivePaperUrl, subjectiveKeyFromUrl } from '@/services/paperSubjective';
import { downloadPaperToDevice } from '@/services/paperCache';
import { paperAssetFileName, resolvePaperUrl } from '@/services/paperAssets';
import { resourceFileName, resolveResourceUrl, resourceItemsForSubject, resourceRoleLabelKey } from '@/services/resourceLibrary';
import PaperReader, { type PaperReaderPaper } from '@/components/PaperReader';
import type { Board, Level } from '@/types/questionBank';
import { pressableProps } from '@/utils/a11y';
import styles from '@/pages/papers/index.module.scss';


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
  /** 点某套真题的「开考」：带原卷 PDF 进模拟考（2026-11-16）。
   *  与 onStartMock 的区别：那个是按考点从本地题库组卷，用户没导入题就开不了；
   *  这个直接拿真题原卷开考，站内只负责计时。 */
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

  const [unitBase, setUnitBase] = useState(groups[0].base);
  /** 应用内阅读浮层：打开哪套卷、默认看哪一栏（null = 不显示） */
  const [reader, setReader] = useState<PaperReaderPaper | null>(null);
  /** 正在下载的直链（同一时刻只允许一个，避免连点触发多次下载） */
  const [downloading, setDownloading] = useState('');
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


  /**
   * 在应用内打开这套卷（正文）。
   *
   * 为什么要「应用内」而不是跳外链：真题卷子对考生是**要反复看**的内容，
   * 跳到第三方站点等于把使用流中断在别人的页面上（还要再找回来）。
   * 这里用 PaperReader 浮层：H5 用浏览器 PDF 阅读器内嵌，小程序用微信原生文档预览。
   */
  const openReader = useCallback(
    (row: SessionRow, tab: 'qp' | 'ms') => {
      const url = tab === 'ms' ? row.ms : row.qp;
      if (!url) {
        Taro.showToast({ title: t('papers.reader.noLink'), icon: 'none' });
        return;
      }
      setReader({
        title: `${board.nameCn} ${subject.name} · ${row.code} · ${row.y}-${row.m}`,
        qp: row.qp || '',
        ms: row.ms || '',
        initialTab: tab
      });
    },
    [board.nameCn, subject.name, t]
  );

  /**
   * 「看题 + 自评」：开放题 / 过程分题**不能自动判分**（官方给的是给分点 / 等级描述，
   * 不是唯一答案）⇒ 站内这条链路只做两件事：摊开官方评分标准 + 用户自己评
   * （见 `pages/paperSelfAssess`）。
   *
   * 只有真的做过自评链路的卷才给这个入口 —— 不给假按钮。
   */
  const openSelfAssess = useCallback((row: SessionRow) => {
    const key = subjectiveKeyFromUrl(row.qp);
    if (!key) return;
    Taro.navigateTo({
      url: `/pages/paperSelfAssess/index?key=${encodeURIComponent(key)}`
    }).catch((err) => console.warn('[PaperLibrary] openSelfAssess failed:', err));
  }, []);

  /**
   * 下载原卷到**用户自己的设备**。
   *
   * 失败必须出声：CAIE 源站不开放跨域读取（实测没有 ACAO 头）⇒ 浏览器里做不到，
   * 这时要如实说「这个来源下载不了」，而不是让按钮点了没反应。
   */
  const onDownload = useCallback(
    async (row: SessionRow) => {
      if (!row.qp || downloading) return;
      setDownloading(row.qp);
      /* 优先本站托管副本（同源 ⇒ 一定能下成）；没有副本才用源站直链 */
      const resolvedPaper = resolvePaperUrl(row.qp);
      /* 没有站内副本 ⇒ 如实说「站内暂无副本」，**不外跳**（2026-12-10 用户指令：外链取消） */
      if (!resolvedPaper.url) {
        setDownloading('');
        Taro.showToast({ title: t('papers.downloadNoCopy'), icon: 'none', duration: 2500 });
        return;
      }
      const r = await downloadPaperToDevice(resolvedPaper.url, paperAssetFileName(row.qp) || undefined);
      setDownloading('');
      if (r.ok) {
        Taro.showToast({ title: t('papers.reader.downloaded'), icon: 'none', duration: 2500 });
        return;
      }
      const msg =
        r.reason === 'cors-blocked'
          ? t('papers.reader.downloadFailedCors')
          : r.reason === 'too-large'
            ? t('papers.reader.downloadFailedTooLarge')
            : r.reason === 'network'
              ? t('papers.reader.downloadFailedNetwork')
              : t('papers.reader.downloadFailedGeneric');
      Taro.showToast({ title: msg, icon: 'none', duration: 3000 });
    },
    [downloading, t]
  );

  /**
   * 点考点 → 题库已按「体系 + 学科 + 知识点」筛好（2026-12-03）。
   *
   * 为什么不「按章节拆卷」：本组件只存第三方链接，不存 PDF、不解析题目（见文件头）。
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

  /** 图书库：考试局官方原件（大纲 / 等级描述 / 考官报告 …），站内自托管副本。
   *  只有 CAIE 官方公开了这些文件 ⇒ 其它考试局这一块为空（不编造内容）。 */
  const resources = useMemo(
    () => (board.id === 'cie' ? resourceItemsForSubject(subject.id) : []),
    [board.id, subject.id]
  );
  /** 正在下载的资料（同一时刻只允许一个） */
  const [resDownloading, setResDownloading] = useState('');

  /** 下载一份资料到用户设备（优先本站副本 ⇒ 同源 ⇒ 一定能下成） */
  const onDownloadResource = useCallback(
    async (item: { url: string; title: string }) => {
      if (!item.url || resDownloading) return;
      setResDownloading(item.url);
      const resolvedResource = resolveResourceUrl(item.url);
      const r = await downloadPaperToDevice(resolvedResource.url, resourceFileName(item.url) || undefined);
      setResDownloading('');
      if (r.ok) {
        Taro.showToast({ title: t('resource.downloaded'), icon: 'none', duration: 2500 });
        return;
      }
      const msg =
        r.reason === 'cors-blocked'
          ? t('papers.reader.downloadFailedCors')
          : r.reason === 'too-large'
            ? t('papers.reader.downloadFailedTooLarge')
            : r.reason === 'network'
              ? t('papers.reader.downloadFailedNetwork')
              : t('papers.reader.downloadFailedGeneric');
      Taro.showToast({ title: msg, icon: 'none', duration: 3000 });
    },
    [resDownloading, t]
  );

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
                <View className={styles.rowActions}>
                  {onStartPaper && row.qp ? (
                    /* 能不能站内作答与作答页是同一个查表函数（hasPaperStructure）⇒ 两处不会分叉。
                     * 只有命中结构化题面的卷才给「站内作答」按钮。 */
                    hasPaperStructure(row.qp) ? (
                      <View
                        className={styles.action}
                        onClick={() =>
                          onStartPaper({
                            title: `${board.nameCn} ${subject.name} · ${row.code} · ${row.y}-${row.m}`,
                            qp: row.qp,
                            ms: row.ms || '',
                            // 真实体系/学科：AI 出题要用它去匹配题库闭集（alevel 的数学是 'mathematics' 不是 'maths'）
                            examSystem: (bindingForUnit(board.id, subject.id, active.base) || mockBinding)?.examSystem || 'alevel',
                            subject: (bindingForUnit(board.id, subject.id, active.base) || mockBinding)?.subject || 'mathematics',
                            board: boardMeta,
                            level: levelMeta
                          })
                        }
                        {...pressableProps(`${t('papers.inlineStart')}：${row.code} ${row.y}-${row.m}`)}
                      >
                        {/* 按钮文案必须说清这次点击会发生什么：
                         * 只有「有结构化题面」的卷才给这个按钮 —— 点了就是站内作答（可交卷、AI 按评分标准批改）。 */}
                        <Text className={styles.actionText}>{t('papers.inlineStart')}</Text>
                      </View>
                    ) : (
                      /* 仅原卷：不给假入口，也不做二次跳转 —— 之前点它会跳到作答页，
                       * 再被告知「这套卷还没有站内题目」；PDF 本来就由旁边的「试卷」按钮直达。 */
                      <Text className={styles.pdfOnlyTag}>{t('papers.pdfOnlyTag')}</Text>
                    )
                  ) : null}
                  {/* 2026-12-13：自评链路入口（只在真的做过自评的卷上出现）——
                      既有按钮的行为一个都没改，这里只多一个入口。 */}
                  {hasSubjectivePaperUrl(row.qp) ? (
                    <View
                      className={styles.actionGhost}
                      onClick={() => openSelfAssess(row)}
                      {...pressableProps(`${t('paperSelf.entry')}：${row.code} ${row.y}-${row.m}`)}
                    >
                      <Text className={styles.actionGhostText}>{t('paperSelf.entry')}</Text>
                    </View>
                  ) : null}
                  <View
                    className={classnames(styles.action, !row.qp && styles.actionDisabled)}
                    onClick={() => openReader(row, 'qp')}
                    {...pressableProps(`${t('papers.read')}：${row.code} ${row.y}-${row.m}`)}
                  >
                    <Text className={styles.actionText}>{t('papers.read')}</Text>
                  </View>
                  <View
                    className={classnames(styles.actionGhost, !row.ms && styles.actionDisabled)}
                    onClick={() => openReader(row, 'ms')}
                    {...pressableProps(`${t('papers.ms')}：${row.code} ${row.y}-${row.m}`)}
                  >
                    <Text className={styles.actionGhostText}>{t('papers.ms')}</Text>
                  </View>
                  <View
                    className={classnames(styles.actionGhost, (!row.qp || downloading) && styles.actionDisabled)}
                    onClick={() => void onDownload(row)}
                    {...pressableProps(`${t('papers.reader.download')}：${row.code} ${row.y}-${row.m}`)}
                  >
                    <Text className={styles.actionGhostText}>{t('papers.reader.download')}</Text>
                  </View>
                </View>
              </View>
            ))}
          </View>
        ))}
      </View>

      {/* 图书库：考试局官方原件（站内自托管副本）—— 只对 CAIE 有内容 */}
      {board.id === 'cie' ? (
        <View className={styles.tagBlock}>
          <Text className={styles.tagBlockTitle}>{t('resource.sectionTitle')}</Text>
          {resources.length === 0 ? (
            <Text className={styles.noteText}>{t('resource.empty')}</Text>
          ) : (
            <View className={styles.list}>
              {resources.map((item) => (
                <View key={item.id} className={styles.row}>
                  <View className={styles.rowLeft}>
                    <Text className={styles.rowDate}>
                      {t(resourceRoleLabelKey(item.role) as LangKey)}
                    </Text>
                    <Text className={styles.variantTag}>{item.title}</Text>
                  </View>
                  <View className={styles.rowActions}>
                    <View
                      className={classnames(styles.actionGhost, !!resDownloading && styles.actionDisabled)}
                      onClick={() => void onDownloadResource(item)}
                      {...pressableProps(`${t('resource.download')}：${item.title}`)}
                    >
                      <Text className={styles.actionGhostText}>{t('resource.download')}</Text>
                    </View>
                  </View>
                </View>
              ))}
            </View>
          )}
          <Text className={styles.noteText}>{t('resource.note')}</Text>
        </View>
      ) : null}

      {/* 外链已取消（2026-12-10）：这里只说清「哪些卷在站内、哪些还没有」，不提供任何站外出口 */}
      <View className={styles.note}>
        <Text className={styles.noteText}>{t('papers.sourceNote')}</Text>
        <Text className={styles.noteText}>{t('papers.builtinNote')}</Text>
      </View>

      {/* 应用内阅读浮层：正文 / 下载 / 离线缓存都在这里（不是新页面，IA 页数不变） */}
      {reader ? <PaperReader paper={reader} onClose={() => setReader(null)} /> : null}
    </View>
  );
}
