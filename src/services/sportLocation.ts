/**
 * 运动记录的定位采集层（H5 + 小程序两条真实路径）。
 *
 * ★ 2026-12-10 轨迹不可用的根因就在这一层：
 *   旧实现只写了 `navigator.geolocation`。小程序运行时**没有 navigator**，
 *   于是运动页在小程序端永远走 `unsupported` 分支 —— 记录能存，但 samples 恒为空，
 *   详情页只能显示「这次没有轨迹点」。app.config.ts 里其实早就声明了 getLocation 权限，
 *   只是从来没被调用过。
 *
 * 本文件把「怎么采点」与「页面怎么用点」分开：
 *   · H5：navigator.geolocation.watchPosition（需要安全上下文；非 https 会直接 PERMISSION_DENIED）
 *   · weapp：Taro.getLocation + 5 秒轮询（用已声明的 getLocation，不额外扩大隐私声明面；
 *     不用 onLocationChange —— 它要再登记一项 requiredPrivateInfos，代价大于收益）
 *   · 失败原因分类**如实**：非安全上下文 / 拒绝 / 超时 / 不可用 / 不支持，
 *     不再把「超时」说成「定位被拒绝」（旧实现的错误文案就是这么误导用户的）。
 */
import Taro from '@tarojs/taro';
import { classifyLocationError, type LocateFailReason } from '@/utils/permission';

export type GeoFailReason = LocateFailReason;

export interface GeoPoint {
  lat: number;
  lng: number;
  /** 米；取不到就是 undefined（不填一个假精度） */
  accuracy?: number;
}

/** 轮询间隔：与数据层 5 秒抽稀一致；再密也不会多存点，只会更费电 */
const WEAPP_POLL_MS = 5000;

/** 这个环境理论上能不能采点（用于「开始」前的提示，不做权限判断） */
export function geoSupported(): boolean {
  if (process.env.TARO_ENV === 'weapp') {
    return typeof (Taro as unknown as { getLocation?: unknown }).getLocation === 'function';
  }
  return typeof navigator !== 'undefined' && !!navigator.geolocation;
}

/** H5 的 geolocation 错误码 → 原因 */
function h5Fail(error: GeolocationPositionError): GeoFailReason {
  const msg = String(error?.message || '');
  if (typeof window !== 'undefined' && window.isSecureContext === false) return 'insecure';
  if (error?.code === 1) return /secure/i.test(msg) ? 'insecure' : 'denied';
  if (error?.code === 3) return 'timeout';
  return 'unavailable';
}

/**
 * 开始采点。返回 stop()，调用方负责在暂停/结束/卸载时调用（幂等）。
 * onPoint 可能被高频调用；抽稀由调用方做（它才知道暂停状态）。
 */
export function startTrack(
  onPoint: (p: GeoPoint) => void,
  onFail: (reason: GeoFailReason) => void
): () => void {
  if (process.env.TARO_ENV === 'weapp') {
    let stopped = false;
    const tick = () => {
      if (stopped) return;
      Taro.getLocation({ type: 'wgs84', isHighAccuracy: true, highAccuracyExpireTime: 4000 })
        .then((pos) => {
          if (stopped) return;
          const acc = (pos as unknown as { accuracy?: number }).accuracy;
          onPoint({
            lat: pos.latitude,
            lng: pos.longitude,
            ...(typeof acc === 'number' && Number.isFinite(acc) ? { accuracy: acc } : {})
          });
        })
        .catch((err) => {
          if (stopped) return;
          onFail(classifyLocationError(err));
        });
    };
    tick();
    const timer = setInterval(tick, WEAPP_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  if (!geoSupported()) {
    onFail('unsupported');
    return () => undefined;
  }
  // 非安全上下文：浏览器必拒，先如实告知，不发起一次注定失败的请求
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    onFail('insecure');
    return () => undefined;
  }
  const id = navigator.geolocation.watchPosition(
    (pos) => {
      const acc = pos.coords.accuracy;
      onPoint({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        ...(typeof acc === 'number' && Number.isFinite(acc) ? { accuracy: acc } : {})
      });
    },
    (err) => onFail(h5Fail(err)),
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
  );
  return () => {
    try {
      navigator.geolocation.clearWatch(id);
    } catch {
      /* 已清除 */
    }
  };
}
