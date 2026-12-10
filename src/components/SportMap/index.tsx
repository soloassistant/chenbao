/**
 * SportMap —— 运动轨迹地图（免 key 瓦片 + 三层降级）。
 *
 * 为什么不用高德/百度 SDK：这两个都要 key，且高德个人认证的使用场景被官方限定为
 * 「研发选型 / 测试 / 学习」，正式运营落在企业认证场景（见 docs/问题总表与解决方法.md），
 * 本项目主体尚未注册 ⇒ 现在能拿到的 key 不能合规用于上线。所以走**公开栅格瓦片**：
 * OpenStreetMap 标准瓦片，无需 key、无 SDK、无第三方脚本。
 *
 * 三层降级（缺一层就算没做完）：
 *   ① 瓦片能拉到 → 真地图（OSM 栅格）+ 轨迹线 + 起终点 + 比例尺
 *   ② 瓦片拉不到（离线 / 被墙 / 403 / 超时）→ 同一个坐标系里画简笔轨迹
 *      （线 + 起终点 + 比例尺），并写明「地图瓦片不可用，已改为简笔轨迹」
 *   ③ 连坐标都没有 → 明确空态（说明为什么没有），**不白屏、不画假线**
 *
 * ★ 精度降级（2026-12-10）：
 *   代表精度 >50 米时**不画线**，只画采样点（bad）；30–50 米画虚线（warn），
 *   页面同时提示「轨迹仅供参考」。精度来自系统 accuracy，不猜、不补。
 *   漂移点由 utils/sportGeo 的速度上限剔除；导入文件/手动补点不套用该过滤
 *   （它们不是本机连续采样，手动补点已显式标注「两点直线」）。
 *
 * 首屏不阻塞：瓦片在挂载后下一帧才开始请求，且简笔轨迹先画出来（瓦片只是背景）。
 * 地图只出现在详情/记录中视图，不在首页。
 *
 * 跨端：轨迹层用 base64 SVG 的 `<Image>`（H5 与小程序都认），不用裸 `<svg>`
 * （小程序不支持未知标签）。小程序端 OSM 不在 request 合法域名里，瓦片会失败 ⇒
 * 自动落到简笔轨迹，这是**预期行为**，不是故障。
 *
 * 隐私：轨迹坐标不出浏览器。瓦片请求只带 z/x/y 索引（不含经纬度、不含用户标识），
 * `referrerPolicy=no-referrer`。瓦片索引本身隐含大致区域 —— 任何在线底图都必然如此，
 * 这是「不上传 GPS 原始坐标」能做到的最大限度，README 里如实写明。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Image } from '@tarojs/components';
import { useT } from '@/store/language';
import { useThemeStore, useThemeMode } from '@/store/theme';
import type { RunSample, SportType } from '@/data/sport';
import {
  buildTrackSegments,
  samplesBand,
  smoothTrackPoints
} from '@/utils/sportGeo';
import type { AccuracyBand, TrackPoint, TrackSegment } from '@/utils/sportGeo';
import { MAP_H, MAP_W, TILE, layoutTrack, tilesFor, trackOverlaySvg } from './geo';
import styles from './index.module.scss';

/** 免 key 瓦片源。换源只改这一处（并同步 README 的署名与使用条款）。 */
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_ATTRIBUTION = '© OpenStreetMap';

export interface SportMapProps {
  samples: RunSample[];
  type: SportType;
  /** 记录中：还没有终点，不画终点标记 */
  recording?: boolean;
  /** 本次记录的代表精度分档；缺省按 samples 的 acc 中位数算（旧记录 = unknown） */
  band?: AccuracyBand;
  /**
   * 是否套用「漂移点剔除」。默认 true（本机连续采样）。
   * 导入文件/手动补点传 false：它们不是本机连续采样，不能拿跑步速度上限二次裁剪。
   */
  filterDrift?: boolean;
}

/** base64：小程序 `<image>` 对 URL 编码的 SVG 支持不稳，base64 两端都认。
 *  自己实现（不用 btoa）：小程序运行时没有 btoa，而 try/catch 到 URL 编码那条路
 *  在 weapp 上会渲染成空白 —— 宁可多十行，也不要在小程序端静默没有轨迹。
 *  SVG 内容全是 ASCII（数字/英文），逐字符编码不会踩多字节问题。 */
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function base64Ascii(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 3) {
    const c1 = input.charCodeAt(i);
    const c2 = i + 1 < input.length ? input.charCodeAt(i + 1) : NaN;
    const c3 = i + 2 < input.length ? input.charCodeAt(i + 2) : NaN;
    const e1 = c1 >> 2;
    const e2 = ((c1 & 3) << 4) | (Number.isNaN(c2) ? 0 : c2 >> 4);
    const e3 = Number.isNaN(c2) ? 64 : ((c2 & 15) << 2) | (Number.isNaN(c3) ? 0 : c3 >> 6);
    const e4 = Number.isNaN(c3) ? 64 : c3 & 63;
    out += B64[e1] + B64[e2] + (e3 === 64 ? '=' : B64[e3]) + (e4 === 64 ? '=' : B64[e4]);
  }
  return out;
}

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${base64Ascii(svg)}`;
}

/** 类型只决定 CSS 里取哪一组**已有令牌**，不引入新的硬编码色值 */
function typeClass(type: SportType): string {
  if (type === 'ride') return styles.typeRide;
  if (type === 'walk') return styles.typeWalk;
  return styles.typeRun;
}

export default function SportMap({ samples, type, recording, band, filterDrift = true }: SportMapProps) {
  const t = useT();
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();

  const coords = useMemo(
    () =>
      (samples || []).filter(
        (s) =>
          typeof s.lat === 'number' &&
          typeof s.lng === 'number' &&
          Number.isFinite(s.lat) &&
          Number.isFinite(s.lng)
      ) as Array<RunSample & { lat: number; lng: number }>,
    [samples]
  );

  /** 没有传 band 时按 acc 中位数算；旧记录/导入文件没有 acc ⇒ unknown（不冒充精度） */
  const resolvedBand: AccuracyBand = band ?? samplesBand(samples);

  /**
   * 连续采样按速度上限切段（同时剔除漂移点）；导入/手动轨迹原样成段，
   * 只做画线平滑（点数不变，不插值）。
   */
  const segments = useMemo<TrackSegment[]>(() => {
    if (resolvedBand === 'bad') return [];
    if (!filterDrift) {
      const points: TrackPoint[] = coords.map((s) => ({
        lat: s.lat,
        lng: s.lng,
        t: s.t,
        ...(typeof s.acc === 'number' && Number.isFinite(s.acc) && s.acc > 0 ? { acc: s.acc } : {})
      }));
      return points.length ? [{ points, smoothed: smoothTrackPoints(points) }] : [];
    }
    return buildTrackSegments(coords, type);
  }, [coords, resolvedBand, filterDrift, type]);

  /**
   * 画布范围用「实际要画出来的点」：
   * bad = 全部采样点；其余 = 过滤后的段。全部被判漂移时退回全部点（避免整图空掉，
   * 此时按 bad 只画点，不连线）。
   */
  const effectiveBand: AccuracyBand =
    resolvedBand !== 'bad' && segments.length === 0 && coords.length > 1 ? 'bad' : resolvedBand;
  const displayCoords = useMemo<Array<{ lat: number; lng: number }>>(
    () => (effectiveBand === 'bad' ? coords : segments.flatMap((s) => s.points)),
    [effectiveBand, coords, segments]
  );

  const layout = useMemo(() => layoutTrack(displayCoords), [displayCoords]);

  /* ---------------- 瓦片：挂载后下一帧再请求 ---------------- */
  const [tilesOn, setTilesOn] = useState(false);
  const [tileState, setTileState] = useState<'idle' | 'loading' | 'ok' | 'failed'>('idle');
  /** 已加载成功的瓦片（按 key）。失败的保持透明，不露破图图标。 */
  const [ready, setReady] = useState<Record<string, boolean>>({});
  const loadedRef = useRef(0);
  const failedRef = useRef(0);

  useEffect(() => {
    if (!layout) return;
    loadedRef.current = 0;
    failedRef.current = 0;
    setReady({});
    setTileState('loading');
    const raf =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(() => setTilesOn(true))
        : (setTimeout(() => setTilesOn(true), 16) as unknown as number);
    // 6 秒一张都没回来 = 不可用（离线/被墙/超时）。别让人对着一片灰等下去。
    const timer = setTimeout(() => {
      if (loadedRef.current === 0) {
        setTilesOn(false);
        setTileState('failed');
      }
    }, 6000);
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
      else clearTimeout(raf as unknown as ReturnType<typeof setTimeout>);
      clearTimeout(timer);
    };
  }, [layout]);

  const tiles = useMemo(() => (layout && tilesOn ? tilesFor(layout, 12) : []), [layout, tilesOn]);

  const onTileError = () => {
    failedRef.current += 1;
    // 一张都没成功、失败数已覆盖当前要的瓦片 → 立刻降级，不等 6 秒
    if (loadedRef.current === 0 && failedRef.current >= Math.min(2, tiles.length || 1)) {
      setTilesOn(false);
      setTileState('failed');
    }
  };

  /** 轨迹层：单张 base64 SVG。颜色全部来自主题令牌（theme.strong / color / deep） */
  const overlayUrl = useMemo(() => {
    if (!layout) return '';
    const line = resolved === 'dark' ? theme.onDark : theme.strong;
    const start = resolved === 'dark' ? theme.onDark : theme.color;
    const end = resolved === 'dark' ? theme.onDark : theme.deep;
    // 描边光晕取主题自带的浅底/实心色，不写字面色值（新增硬编码颜色是被禁止的）
    const halo = resolved === 'dark' ? theme.solid : theme.soft;
    const svg = trackOverlaySvg(
      layout,
      segments,
      coords,
      { line, start, end, halo },
      { band: effectiveBand, recording }
    );
    return svgDataUrl(svg);
  }, [layout, segments, coords, effectiveBand, theme, resolved, recording]);

  if (!layout) {
    return (
      <View className={styles.empty}>
        <Text className={styles.emptyTitle}>{t('sport.mapEmpty')}</Text>
        <Text className={styles.emptyHint}>{t('sport.mapEmptyHint')}</Text>
      </View>
    );
  }

  return (
    <View>
      <View
        className={`${styles.map} ${typeClass(type)} ${tileState === 'failed' ? styles.mapPlain : ''}`}
        data-map-mode={tileState === 'failed' ? 'sketch' : 'map'}
        data-track-band={effectiveBand}
      >
      {tilesOn ? (
        <View className={styles.tiles}>
          {tiles.map((tile) => (
            <Image
              key={tile.key}
              className={ready[tile.key] ? `${styles.tile} ${styles.tileReady}` : styles.tile}
              src={TILE_URL.replace('{z}', String(tile.z))
                .replace('{x}', String(tile.x))
                .replace('{y}', String(tile.y))}
              mode='scaleToFill'
              style={{
                left: `${(tile.left / MAP_W) * 100}%`,
                top: `${(tile.top / MAP_H) * 100}%`,
                width: `${(TILE / MAP_W) * 100}%`,
                height: `${(TILE / MAP_H) * 100}%`
              }}
              lazyLoad
              onLoad={() => {
                loadedRef.current += 1;
                setReady((prev) => ({ ...prev, [tile.key]: true }));
                if (tileState !== 'ok') setTileState('ok');
              }}
              onError={onTileError}
            />
          ))}
        </View>
      ) : null}

      {/* 轨迹永远画：瓦片只是背景，拿不到也不影响「这条线是什么」 */}
      <Image className={styles.overlay} src={overlayUrl} mode='scaleToFill' />

      {tileState === 'ok' ? <Text className={styles.attribution}>{TILE_ATTRIBUTION}</Text> : null}
      </View>
      {/* 降级说明放在地图**下面**：压在图上会挡住起点标记，而且没有哪条边一定空着 */}
      {tileState === 'failed' ? (
        <Text className={styles.fallbackNote}>{t('sport.mapFallback')}</Text>
      ) : null}
    </View>
  );
}
