import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import classnames from 'classnames';
import { View, Text, Input, ScrollView } from '@tarojs/components';
import Taro, { useRouter } from '@tarojs/taro';
import { apiGetBriefing, apiGetLibrary, apiNewsSearch } from '@/services/api';
import { formatEventTime } from '@/utils/date';
import { openExternalPage } from '@/utils/externalLink';
import { buildSearchFocusUrl, readSearchFocus } from '@/utils/searchFocus';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import type { Briefing, CollectionItem, HotspotNews } from '@/types';
import { useT, useLanguageStore } from '@/store/language';
import FlowNextSteps from '@/components/FlowNextSteps';
import styles from './index.module.scss';

/** H5 预览端：nativeProps 键盘语义仅在 H5 生效（小程序端忽略，无副作用） */
const isH5 = process.env.TARO_ENV === 'h5';

interface SearchResult {
  events: Briefing['events'];
  todos: Briefing['todos'];
  collections: CollectionItem[];
}

function SearchPage() {
  const t = useT();
  const lang = useLanguageStore((s) => s.lang);
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();
  const router = useRouter();
  /** 从目标页返回时恢复关键词与 ScrollView 位置（URL query 传入，非全局变量） */
  const initialFocus = useRef(readSearchFocus(router.params)).current;
  const [keyword, setKeyword] = useState(initialFocus.keyword);
  const scrollPos = useRef(initialFocus.scroll);
  const [restoreTop, setRestoreTop] = useState<number | undefined>(initialFocus.scroll || undefined);
  /**
   * 搜索范围（2026-10-24 新增）：本站 = 日程/待办/收藏纯本地过滤；
   * 全网 = webSearch 云函数 action='searchNews'（Bing News RSS + LLM 兜底）。
   * 此前本页只做本地过滤，apiNewsSearch 一直没被调用 —— "搜索"实际只能搜到自己的数据。
   */
  const [scope, setScope] = useState<'local' | 'web'>('local');
  /**
   * 2026-12-07 B9：H5 不提供「全网」检索。
   *
   * H5 的 invoke() 对 webSearch 一律立即抛错（dataSource 的 RPC 白名单在 H5 为空），
   * apiNewsSearch 恒返回 null ⇒ 这个 tab 永远只会显示「暂不可用」，等于把
   * 「能力没有」伪装成「你没搜到」。H5 直接不渲染它；小程序端保持原样。
   */
  const hasWebScope = !isH5;
  /** B4：全网检索失败后的手动重试（不重试就只能改关键词） */
  const [webRetry, setWebRetry] = useState(0);
  const [webItems, setWebItems] = useState<HotspotNews[] | null>(null);
  const [webLoading, setWebLoading] = useState(false);
  const [webFailed, setWebFailed] = useState(false);
  const webSeq = useRef(0);
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [library, setLibrary] = useState<CollectionItem[]>([]);
  const [loading, setLoading] = useState(true);
  /**
   * ★ 2026-11-29 失败态（常驻）。
   *
   * 改前行为：初始加载失败只 `showToast`（1.5s 后消失），页面随即与
   * 「找不回任何东西」的空态**无法区分**，且**没有重试入口**
   * （useEffect deps 为 []，只跑一次 ⇒ 失败后永远不再拉）。
   * ⇒ 用户看到「搜不到」，实际是「没加载上」。
   *
   * 现在：失败 ⇒ 一条**常驻**的可点错误块（点一下重试），不再只靠 toast。
   */
  const [loadError, setLoadError] = useState(false);

  const loadData = useCallback(async () => {
    setLoadError(false);
    setLoading(true);
    try {
      const [b, lib] = await Promise.all([apiGetBriefing(), apiGetLibrary()]);
      setBriefing(b);
      setLibrary(lib);
    } catch (err) {
      // 错误痕迹与是否已卸载无关，始终记录
      console.error('[SearchPage] load data failed:', err);
      // toast 只是提醒；真正的载体是下面那条常驻错误块（带重试）
      setLoadError(true);
      Taro.showToast({ title: t('common.loadFailed'), icon: 'none' });
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadData();
    // loadData 依赖 t（语言切换会重建它），但本页的职责只是加载数据，
    // 语言切换无需重跑请求 ⇒ 这里刻意只跑一次（与改前一致）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const result: SearchResult = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return { events: [], todos: [], collections: [] };
    const hit = (text?: string) => !!text && text.toLowerCase().includes(kw);
    return {
      events: (briefing?.events || []).filter((e) => hit(e.title) || hit(e.location)),
      todos: (briefing?.todos || []).filter((todo) => hit(todo.title)),
      collections: library.filter((c) => hit(c.title) || hit(c.summary) || c.tags.some(hit))
    };
  }, [keyword, briefing, library]);

  const total = result.events.length + result.todos.length + result.collections.length;

  /**
   * 全网检索（2026-10-24 接上）：`apiNewsSearch` 早已实现（webSearch 云函数
   * action='searchNews'，Bing News RSS + LLM 联网兜底），但本页此前从未调用 —— 用户
   * 搜什么都只能搜到自己的日程/待办/收藏。
   *
   * 语义三分（失败 ≠ 空是本项目反复修过的坑，这里必须分开）：
   *   · null  → 通道不可用（云端未就绪 / 未登录 / 网络失败）→ 如实提示，不伪装成"没搜到"
   *   · []    → 真没搜到 → 正常空态
   *   · items → 展示
   */
  useEffect(() => {
    const kw = keyword.trim();
    if (scope !== 'web' || !kw) {
      setWebItems(null);
      setWebFailed(false);
      setWebLoading(false);
      return;
    }
    const seq = ++webSeq.current;
    setWebLoading(true);
    setWebFailed(false);
    // 防抖 400ms：别每敲一个字就打一次云函数（也有配额成本）
    const timer = setTimeout(() => {
      apiNewsSearch(kw)
        .then((items) => {
          if (seq !== webSeq.current) return; // 旧请求晚到，不覆盖新结果
          if (items === null) {
            setWebFailed(true);
            setWebItems(null);
          } else {
            setWebItems(items);
          }
        })
        .finally(() => {
          if (seq === webSeq.current) setWebLoading(false);
        });
    }, 400);
    return () => clearTimeout(timer);
  }, [keyword, scope, webRetry]);

  const scopeLabel = useCallback(
    (k: 'local' | 'web') =>
      lang === 'en' ? (k === 'local' ? 'In-app' : 'Web') : k === 'local' ? '本站' : '全网',
    [lang]
  );

  /**
   * 明确的返回入口（2026-10-15 补）。
   *
   * 此前本页只有顶部一个 Input，**页内没有任何返回控件**；H5 下 TabRouter 不渲染原生
   * 导航栏，所以空结果态下用户「看不到回去的路」——实测巡检只能靠敲首页地址退出。
   * 这里显式放一个返回键：优先 navigateBack（保留来源页状态），栈里只剩本页时
   * 兜底 reLaunch 回晨报，避免走进死路。
   */
  const handleBack = useCallback(() => {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      Taro.navigateBack().catch(() => {
        Taro.reLaunch({ url: '/pages/briefing/index' });
      });
      return;
    }
    Taro.reLaunch({ url: '/pages/briefing/index' });
  }, []);

  /** 点击结果 → 归属页定位；目标页是 tabBar 页，navigateTo 失败时用 reLaunch 带参兜底。 */
  const openResult = useCallback(
    (route: string, id: string, extra?: Record<string, string>) => {
      const url = buildSearchFocusUrl(route, id, keyword, scrollPos.current, extra);
      Taro.navigateTo({ url }).catch(() => {
        Taro.reLaunch({ url });
      });
    },
    [keyword]
  );

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.searchBar}>
        <View className={styles.backButton} onClick={handleBack}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>{t('common.back')}</Text>
        </View>
        <Input
          className={styles.searchInput}
          value={keyword}
          placeholder={t('search.placeholder')}
          focus
          confirmType='search'
          // 2026-11-04：H5 键盘语义（搜索键 + 放大镜）；原生小程序忽略 nativeProps。
          // 实测此前只剩 type=search，inputmode/enterkeyhint 均为 null（软键盘回退成普通回车）。
          nativeProps={isH5 ? { inputMode: 'search', enterKeyHint: 'search' } : undefined}
          onInput={(e) => setKeyword(e.detail.value)}
          onConfirm={() => setKeyword((k) => k.trim())}
        />
      </View>

      {/* 搜索范围切换：本站（日程/待办/收藏，纯本地）· 全网（webSearch.searchNews）
          2026-12-07 B9：H5 无全网通道，整块不渲染 —— 不给一个永远失败的入口。 */}
      {hasWebScope ? (
        <View className={styles.scopeTabs}>
          {(['local', 'web'] as const).map((k) => (
            <View
              key={k}
              className={`${styles.scopeTab} ${scope === k ? styles.scopeTabActive : ''}`}
              onClick={() => setScope(k)}
            >
              <Text className={scope === k ? styles.scopeTabTextActive : styles.scopeTabText}>
                {scopeLabel(k)}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {/* ★ 2026-11-29 常驻错误行：加载失败时一直挂在这里（可点重试），
          不再只靠 1.5s 的 toast —— 否则失败与「真的没搜到」无法区分。 */}
      {loadError ? (
        <View className={styles.hint} onClick={() => void loadData()}>
          <Text className={styles.hintIcon}>📡</Text>
          <Text>{t('search.loadFailedTitle')}</Text>
          <Text className={styles.hintSub}>{t('search.loadFailedHint')}</Text>
          <Text className={styles.hintSub}>{`${t('common.retry')} ›`}</Text>
        </View>
      ) : null}

      {loading ? (
        <View className={styles.hint}>
          <Text>{t('search.loading')}</Text>
        </View>
      ) : !keyword.trim() ? (
        <View className={styles.hint}>
          <Text className={styles.hintIcon}>🔍</Text>
          <Text>{t('search.empty')}</Text>
        </View>
      ) : scope === 'web' ? (
        webLoading ? (
          <View className={styles.hint}>
            <Text>{t('search.loading')}</Text>
          </View>
        ) : webFailed ? (
          <View className={styles.hint} onClick={() => setWebRetry((n) => n + 1)}>
            <Text className={styles.hintIcon}>📡</Text>
            <Text>{t('search.webUnavailable')}</Text>
            <Text className={styles.hintSub}>{`${t('common.retry')} ›`}</Text>
          </View>
        ) : webItems && webItems.length > 0 ? (
          <ScrollView scrollY className={styles.results}>
            <View className={styles.group}>
              <Text className={styles.groupTitle}>{`${scopeLabel('web')} · ${webItems.length}`}</Text>
              {webItems.map((item) => (
                <View
                  key={item.id}
                  className={styles.row}
                  onClick={() => {
                    if (!item.url) {
                      Taro.showToast({
                        title: lang === 'en' ? 'No source link for this item' : '该条暂无原文链接',
                        icon: 'none'
                      });
                      return;
                    }
                    void openExternalPage(item.url);
                  }}
                >
                  <Text className={styles.rowMain}>{item.title}</Text>
                  <Text className={styles.rowMeta}>{item.source}</Text>
                </View>
              ))}
            </View>
          </ScrollView>
        ) : (
          <View className={styles.hint}>
            <Text className={styles.hintIcon}>🫙</Text>
            <Text>{t('search.noResult', { q: keyword.trim() })}</Text>
            <Text className={styles.hintSub}>{t('search.tryExamples')}</Text>
          </View>
        )
      ) : total === 0 ? (
        <View className={styles.hint}>
          <Text className={styles.hintIcon}>🫙</Text>
          <Text>{t('search.noResult', { q: keyword.trim() })}</Text>
          <Text className={styles.hintSub}>{t('search.tryExamples')}</Text>
        </View>
      ) : (
        <ScrollView
          scrollY
          className={styles.results}
          scrollTop={restoreTop}
          onScroll={(e) => {
            scrollPos.current = e.detail.scrollTop;
            if (restoreTop !== undefined) setRestoreTop(undefined);
          }}
        >
          {result.events.length > 0 ? (
            <View className={styles.group}>
              <Text className={styles.groupTitle}>{t('search.groupEvents', { n: result.events.length })}</Text>
              {result.events.map((evt) => (
                <View
                  key={evt.id}
                  className={styles.row}
                  onClick={() => openResult('/pages/calendar/index', evt.id, { focusDate: evt.startTime.slice(0, 10) })}
                >
                  <Text className={styles.rowMain}>{evt.title}</Text>
                  <Text className={styles.rowMeta}>{formatEventTime(evt.startTime)}</Text>
                </View>
              ))}
            </View>
          ) : null}

          {result.todos.length > 0 ? (
            <View className={styles.group}>
              <Text className={styles.groupTitle}>{t('search.groupTodos', { n: result.todos.length })}</Text>
              {result.todos.map((todo) => (
                <View key={todo.id} className={styles.row} onClick={() => openResult('/pages/briefing/index', todo.id)}>
                  <Text className={styles.rowMain}>{todo.title}</Text>
                  <Text className={styles.rowMeta}>{todo.dueDate ? formatEventTime(todo.dueDate) : t('search.noDue')}</Text>
                </View>
              ))}
            </View>
          ) : null}

          {result.collections.length > 0 ? (
            <View className={styles.group}>
              <Text className={styles.groupTitle}>{t('search.groupFavorites', { n: result.collections.length })}</Text>
              {result.collections.map((item) => (
                <View key={item.id} className={styles.row} onClick={() => openResult('/pages/library/index', item.id)}>
                  <Text className={styles.rowMain}>{item.title}</Text>
                  <Text className={styles.rowMeta}>{item.tags.join(' / ') || item.sourceType}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </ScrollView>
      )}
      <FlowNextSteps from='search' />
    </View>
  );
}

export default SearchPage;
