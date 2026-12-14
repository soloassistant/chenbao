/**
 * PaperReader —— 真题「应用内阅读」层（正文 / 下载 / 离线缓存）。
 *
 * ## 为什么是「层」而不是「页」
 *
 * 本应用的 IA 有页数棘轮（新增路由会被门禁拦），所以阅读器是**覆盖在真题列表上的浮层**，
 * 不新增路由、不改 IA 结构。
 *
 * ## 两端做法不同，是平台限制不是偷懒
 *
 *   · **H5**：在页面上挂一个 `<iframe>`，让浏览器自带的 PDF 阅读器把卷子渲染在应用内。
 *     卷子是第三方站点的 PDF（版权属各考试局），我们**不解析、不存副本**，
 *     只是让浏览器按它自己的方式显示 —— 读完关掉，什么都没留在我们的仓库里。
 *   · **微信小程序**：小程序没有内嵌网页的通用能力（`web-view` 只对企业主体开放），
 *     但有 `openDocument` 官方原生文档预览 ⇒ 用它把 PDF 在微信里打开（同样是应用内）。
 *
 * ## 失败必须出声
 *
 * 下载 / 缓存都可能失败（源站不给跨域读、网络断、文件太大），
 * 每一种失败都有对应的人话文案，**不允许**出现「点了没反应」或假装成功。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Image } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { useT } from '@/store/language';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import {
  cachePaper,
  downloadPaperToDevice,
  isPaperCached,
  removeCachedPaper,
  resolveLocalPaperUrl
} from '@/services/paperCache';
import { canEmbedInApp } from '@/data/paperEmbed';
import { paperAssetFileName, resolvePaperUrl } from '@/services/paperAssets';
import { findMultiPaperAsset, multiPaperImageUrls } from '@/services/paperMultiAssets';
import { pressableProps } from '@/utils/a11y';
import styles from './index.module.scss';

const isH5 = process.env.TARO_ENV === 'h5';

export interface PaperReaderPaper {
  /** 卷面标题 */
  title: string;
  /** 试卷直链 */
  qp: string;
  /** 答案 / 评分标准直链（可空） */
  ms: string;
  /** 打开时默认看哪一栏（列表里点「答案」进来时用） */
  initialTab?: 'qp' | 'ms';
}

export interface PaperReaderProps {
  /** 要读的卷；null = 不显示浮层 */
  paper: PaperReaderPaper | null;
  onClose: () => void;
}

type TabId = 'qp' | 'ms';

/** H5：把 iframe 挂到页面上（不用 JSX 标签 —— 标签在小程序端没有对应组件） */
function mountH5Frame(url: string): () => void {
  if (typeof document === 'undefined') return () => {};
  const iframe = document.createElement('iframe');
  iframe.src = url;
  iframe.title = 'paper-reader';
  iframe.setAttribute('data-paper-reader', '1');
  iframe.style.position = 'fixed';
  iframe.style.left = '0';
  iframe.style.right = '0';
  iframe.style.top = '96px';
  iframe.style.bottom = '0';
  iframe.style.width = '100%';
  iframe.style.height = 'calc(100% - 96px)';
  iframe.style.border = '0';
  iframe.style.background = '#ffffff';
  iframe.style.zIndex = '999';
  document.body.appendChild(iframe);
  return () => {
    if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
  };
}

export default function PaperReader({ paper, onClose }: PaperReaderProps) {
  const t = useT();
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();

  const [tab, setTab] = useState<TabId>('qp');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [cached, setCached] = useState(false);
  /** 该来源是否拒绝被内嵌（实测：CAIE 在 iframe 里回 403）⇒ 不能假装能读 */
  const [embedBlocked, setEmbedBlocked] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const blobUrlRef = useRef('');

  const currentUrl = paper ? (tab === 'ms' ? paper.ms : paper.qp) : '';

  /**
   * 实际要用的地址：**优先本站托管副本**（同源 ⇒ 一定能内嵌读、一定能下载），
   * 没有副本才用源站直链（能否读由源站决定，界面上要如实说）。
   */
  const paperTarget = useMemo(
    () => resolvePaperUrl(currentUrl),
    [currentUrl]
  );
  /**
   * **图片型卷**（高考：原件是整卷拼图，不是 PDF）。
   *
   * 站内自托管的高考卷，其「原件」是若干张 PNG（实测每个卷 4~7 张）
   * ⇒ 不能挂 iframe（浏览器 PDF 阅读器读不了 PNG），也不能假装「没有副本」。
   * ⇒ 这里按页渲染成图（同源地址 ⇒ 一定能显示）。
   */
  const multiAsset = useMemo(() => findMultiPaperAsset(currentUrl), [currentUrl]);
  const isImagePaper = !!multiAsset && multiAsset.kind === 'image';
  const imagePages = useMemo(
    () => (isImagePaper ? multiPaperImageUrls(currentUrl, isH5 ? 'h5' : 'weapp') : []),
    [isImagePaper, currentUrl]
  );

  /** 是否走了本站副本（用于界面如实说明「这份从哪儿来」；图片型也是本站副本） */
  const selfHosted = paperTarget.selfHosted || isImagePaper;

  /* 换卷 / 换 tab ⇒ 重置状态 */
  useEffect(() => {
    setTab(paper?.initialTab === 'ms' && paper?.ms ? 'ms' : 'qp');
    setMsg('');
    setBusy(false);
    setCached(false);
    setEmbedBlocked(false);
  }, [paper?.title, paper?.qp, paper?.initialTab]);

  /* 缓存标记：进层时查一次（键 = 实际使用的地址：副本优先） */
  useEffect(() => {
    if (!paper) return;
    setCached(isPaperCached(resolvePaperUrl(paper.qp).url));
  }, [paper]);

  /* H5：把 PDF 挂进 iframe；优先读本地副本（离线可用），没有再读网络源 */
  useEffect(() => {
    if (!paper || !isH5) return;
    /* 图片型卷（高考）：渲染成页图，不挂 iframe。 */
    if (isImagePaper) return;
    let disposed = false;
    const url = paperTarget.url;
    if (!url) return;
    /* 先清掉上一次的 */
    if (cleanupRef.current) {
      cleanupRef.current();
      cleanupRef.current = null;
    }
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = '';
    }

    resolveLocalPaperUrl(url).then((local) => {
      if (disposed) {
        if (local && local.startsWith('blob:')) URL.revokeObjectURL(local);
        return;
      }
      if (local) {
        /* 本地副本是 blob: URL（用完要 revoke），小程序端是本地文件路径 */
        if (local.startsWith('blob:')) blobUrlRef.current = local;
        cleanupRef.current = mountH5Frame(local);
        return;
      }
      /* 源站拒绝被内嵌（实测：CAIE 在 iframe 里回 403）⇒ 不挂 iframe，
       * 也不能让用户对着一个 403 错误页发呆：明说 + 给「新标签打开」。
       * ⚠️ 本站托管副本是同源地址 ⇒ 一定能内嵌，不走这条判断。 */
      if (!selfHosted && !canEmbedInApp(url)) {
        setEmbedBlocked(true);
        return;
      }
      cleanupRef.current = mountH5Frame(url);
    });
    return () => {
      disposed = true;
    };
  }, [paper, paperTarget.url, selfHosted, isImagePaper]);

  /* 卸载时把 iframe 与 blob URL 收干净 */
  useEffect(
    () => () => {
      if (cleanupRef.current) cleanupRef.current();
      cleanupRef.current = null;
      if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = '';
    },
    []
  );

  /* 小程序端：用微信原生文档预览打开（downloadFile → openDocument） */
  const openInWeapp = useCallback(
    async (url: string) => {
      const taro = Taro as unknown as {
        downloadFile?: (o: { url: string }) => Promise<{ tempFilePath?: string }>;
        openDocument?: (o: { filePath: string; showMenu?: boolean; fileType?: string }) => Promise<unknown>;
      };
      if (typeof taro.downloadFile !== 'function' || typeof taro.openDocument !== 'function') {
        setMsg(t('papers.reader.unsupported'));
        return;
      }
      setBusy(true);
      setMsg(t('papers.reader.opening'));
      try {
        const r = await taro.downloadFile({ url });
        if (!r?.tempFilePath) throw new Error('no tempFilePath');
        await taro.openDocument({ filePath: r.tempFilePath, showMenu: true, fileType: 'pdf' });
        setMsg(t('papers.reader.opened'));
      } catch {
        setMsg(t('papers.reader.openFailed'));
      } finally {
        setBusy(false);
      }
    },
    [t]
  );

  /* 小程序端：切 tab 时打开对应文档 */
  useEffect(() => {
    if (!paper || isH5) return;
    if (!paperTarget.url) return;
    void openInWeapp(paperTarget.url);
  }, [paper, paperTarget.url, openInWeapp]);

  /** 下载到设备（优先本站副本 ⇒ 同源 ⇒ 一定能下成） */
  const onDownload = useCallback(async () => {
    if (!paperTarget.url || busy) return;
    setBusy(true);
    setMsg(t('papers.reader.downloading'));
    const r = await downloadPaperToDevice(paperTarget.url, paperAssetFileName(currentUrl) || undefined);
    setBusy(false);
    if (r.ok) {
      setMsg(
        isH5
          ? t('papers.reader.downloaded')
          : t('papers.reader.downloadedWeapp')
      );
      setCached(true);
      return;
    }
    switch (r.reason) {
      case 'cors-blocked':
        setMsg(t('papers.reader.downloadFailedCors'));
        break;
      case 'too-large':
        setMsg(t('papers.reader.downloadFailedTooLarge'));
        break;
      case 'network':
        setMsg(t('papers.reader.downloadFailedNetwork'));
        break;
      case 'not-pdf':
        setMsg(t('papers.reader.downloadFailedNotPdf'));
        break;
      default:
        setMsg(t('papers.reader.downloadFailedGeneric'));
    }
  }, [currentUrl, paperTarget.url, busy, t]);

  /** 缓存到本地（离线可读） */
  const onCache = useCallback(async () => {
    if (!paperTarget.url || busy) return;
    if (cached) {
      await removeCachedPaper(paperTarget.url);
      setCached(false);
      setMsg(t('papers.reader.cacheRemoved'));
      return;
    }
    setBusy(true);
    setMsg(t('papers.reader.caching'));
    const r = await cachePaper(paperTarget.url);
    setBusy(false);
    if (r.ok) {
      setCached(true);
      setMsg(t('papers.reader.cached'));
      return;
    }
    switch (r.reason) {
      case 'cors-blocked':
        setMsg(t('papers.reader.cacheFailedCors'));
        break;
      case 'too-large':
        setMsg(t('papers.reader.cacheFailedTooLarge'));
        break;
      case 'network':
        setMsg(t('papers.reader.cacheFailedNetwork'));
        break;
      case 'not-pdf':
        setMsg(t('papers.reader.cacheFailedNotPdf'));
        break;
      default:
        setMsg(t('papers.reader.cacheFailedGeneric'));
    }
  }, [paperTarget.url, busy, cached, t]);

  if (!paper) return null;

  const hasMs = !!paper.ms;

  return (
    <View className={classnames(styles.overlay, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.header}>
        <View className={styles.back} onClick={onClose} {...pressableProps(t('papers.reader.close'))}>
          <Text className={styles.backText}>{t('papers.reader.close')}</Text>
        </View>
        <Text className={styles.title}>{paper.title}</Text>
      </View>

      <View className={styles.tabRow}>
        <Text
          className={tab === 'qp' ? `${styles.tab} ${styles.tabActive}` : styles.tab}
          onClick={() => setTab('qp')}
          {...pressableProps(t('papers.reader.tabPaper'))}
        >
          {t('papers.reader.tabPaper')}
        </Text>
        {hasMs ? (
          <Text
            className={tab === 'ms' ? `${styles.tab} ${styles.tabActive}` : styles.tab}
            onClick={() => setTab('ms')}
            {...pressableProps(t('papers.reader.tabMark'))}
          >
            {t('papers.reader.tabMark')}
          </Text>
        ) : null}
        {cached ? <Text className={styles.cachedTag}>{t('papers.reader.cachedTag')}</Text> : null}
      </View>

      {/* H5：PDF 由上面挂进页面的 iframe 渲染；小程序端：微信原生文档预览已打开 */}
      {isH5 && embedBlocked ? (
        /* 外链已取消（2026-12-10）：不给「在新标签打开原卷」这个站外出口，
         * 只如实说明限制 —— 不能让人对着错误页发呆，也不能谎称「能读」。 */
        <View className={styles.blockedBox}>
          <Text className={styles.blockedText}>{t('papers.reader.embedBlocked')}</Text>
        </View>
      ) : null}
      {isH5 && !paperTarget.url && !isImagePaper ? (
        /* 站内还没有这份卷的副本 ⇒ 明说读不了（**不外跳**） */
        <View className={styles.blockedBox}>
          <Text className={styles.blockedText}>{t('papers.reader.noLocalCopy')}</Text>
        </View>
      ) : null}
      {/* 图片型卷（高考）：原件是整卷拼图 ⇒ 按页渲染（同源地址 ⇒ 一定能显示） */}
      {isImagePaper ? (
        <View className={styles.imagePages}>
          {imagePages.map((src, i) => (
            <View key={`${src}-${i}`} className={styles.imagePage}>
              <Image className={styles.imageFrame} src={src} mode='widthFix' />
            </View>
          ))}
        </View>
      ) : null}
      {!isH5 ? (
        <View className={styles.hint}>
          <Text className={styles.hintText}>{t('papers.reader.weappHint')}</Text>
        </View>
      ) : null}
      {/* 走本站副本时如实说明「这份从哪儿来」（2026-12-08：CAIE 源站不给跨域读，
       *  站内可读可下载靠的就是这份经哈希校验的本站副本） */}
      {selfHosted ? (
        <View className={styles.hint}>
          <Text className={styles.hintText}>{t('papers.reader.selfHosted')}</Text>
        </View>
      ) : null}

      <View className={styles.actions}>
        {isImagePaper ? (
          /* 图片型卷没有「单个文件」可下载/缓存 ⇒ 不给这两个按钮（不给点了没反应的假入口）。 */
          <View className={styles.hint}>
            <Text className={styles.hintText}>{t('papers.reader.imagePages')}</Text>
          </View>
        ) : (
          <>
            <View
              className={styles.action}
              onClick={() => void onDownload()}
              {...pressableProps(t('papers.reader.download'))}
            >
              <Text className={styles.actionText}>{t('papers.reader.download')}</Text>
            </View>
            <View
              className={styles.actionGhost}
              onClick={() => void onCache()}
              {...pressableProps(t('papers.reader.cache'))}
            >
              <Text className={styles.actionGhostText}>
                {cached ? t('papers.reader.cacheRemove') : t('papers.reader.cache')}
              </Text>
            </View>
          </>
        )}
      </View>

      {msg ? (
        <View className={styles.msgBox}>
          <Text className={styles.msgText}>{msg}</Text>
        </View>
      ) : null}

      <View className={styles.note}>
        <Text className={styles.noteText}>{t('papers.reader.sourceNote')}</Text>
      </View>
    </View>
  );
}
