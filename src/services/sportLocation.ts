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
 *
 * ★ 高精度只是「请系统尽力」，不是保证：
 *   · 系统只回经纬度与 accuracy（米）；拿不到频段、星座、卫星编号或信噪比，
 *     也无法指定频段/星座。不要在这里或界面宣称双频/全星座/亚米级/RTK。
 *   · enableHighAccuracy / isHighAccuracy 可能被系统忽略（省电模式、室内、
 *     iOS 只给模糊位置、微信内置浏览器未实现 geolocation 等），所以页面必须
 *     把 accuracy 显示出来，并在精度不够时降级。
 *
 * ★ 环境事实（不要用桌面浏览器模拟就宣称可用）：
 *   微信内置浏览器里 H5 的 geolocation 经常拿不到（宿主未实现或直接拒绝）；
 *   这条只能在真机微信里验证。桌面 Chrome 的定位模拟只证明代码路径，不证明
 *   微信里可用。
 *
 * ★ 耗电与超时：
 *   · 页面在暂停/结束/卸载时会调用 stop()，不在这里常驻；
 *   · H5 的 timeout 20 秒覆盖冷启动；超时重试一次，仍失败才报 timeout；
 *   · weapp 每次 getLocation 的 highAccuracyExpireTime = 10 秒（见常量注释），
 *     失败一次立即重试一次；轮询是串行的，不会堆叠并发请求。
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

/**
 * 微信高精度超时：10 秒。
 *
 * 依据：微信要求该值 3000ms 以上才有效；采样间隔 5 秒，取 2 倍间隔（10 秒）
 * 让每次 getLocation 有足够时间等到卫星定位，而不是 3 秒就退回基站/网络定位
 * （那种点精度常 >100 米）。再大（>15 秒）会让每次调用长时间占着 GNSS，
 * 耗电和等待都线性增加。
 */
const WEAPP_HIGH_ACCURACY_EXPIRE_MS = 10_000;

/**
 * H5 单次定位超时：20 秒。
 *
 * 依据：W3C geolocation 的 timeout 覆盖「开始取点 → 回调」的全过程；冷启动
 * TTFF 常见 5–30 秒。20 秒比页面 15 秒的收敛决策更长（不会在用户还没等到
 * 任何点时就先判超时），又比无限等待短。超时后重试一次，避免把一次冷启动
 * 超时说成「定位被拒绝」。
 */
const H5_GEO_TIMEOUT_MS = 20_000;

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
    let timer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    let reported = false;

    const tick = async (): Promise<void> => {
      if (stopped) return;
      try {
        const pos = await Taro.getLocation({
          type: 'wgs84',
          isHighAccuracy: true,
          highAccuracyExpireTime: WEAPP_HIGH_ACCURACY_EXPIRE_MS
        });
        if (stopped) return;
        failures = 0;
        reported = false;
        const acc = (pos as unknown as { accuracy?: number }).accuracy;
        onPoint({
          lat: pos.latitude,
          lng: pos.longitude,
          ...(typeof acc === 'number' && Number.isFinite(acc) && acc > 0 ? { accuracy: acc } : {})
        });
      } catch (err) {
        if (stopped) return;
        failures += 1;
        // 失败一次立即重试一次（冷启动/系统忙）；连续两次才向页面报分档
        if (failures >= 2) {
          const reason = classifyLocationError(err);
          if (!reported) {
            reported = true;
            onFail(reason);
          }
          // 权限被拒/环境不支持：继续轮询只会反复弹错，直接停
          if (reason === 'denied' || reason === 'insecure' || reason === 'unsupported') {
            stopped = true;
            return;
          }
        }
      } finally {
        if (!stopped) {
          timer = setTimeout(tick, failures === 1 ? 0 : WEAPP_POLL_MS);
        }
      }
    };

    void tick();
    return () => {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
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

  let stopped = false;
  let watchId: number | null = null;
  let retried = false;

  /**
   * maximumAge: 0 ⇒ 不吃缓存，强制取新点；
   * enableHighAccuracy: true ⇒ 请求 GPS/高精度源（浏览器可以不照做）。
   */
  const options: PositionOptions = {
    enableHighAccuracy: true,
    maximumAge: 0,
    timeout: H5_GEO_TIMEOUT_MS
  };

  const clear = (): void => {
    if (watchId !== null) {
      try {
        navigator.geolocation.clearWatch(watchId);
      } catch {
        /* 已清除 */
      }
      watchId = null;
    }
  };

  const begin = (): void => {
    if (stopped) return;
    try {
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          if (stopped) return;
          // 成功拿到点后重置超时重试：下一次冷启动/超时仍可再重试一次
          retried = false;
          const acc = pos.coords.accuracy;
          onPoint({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            ...(typeof acc === 'number' && Number.isFinite(acc) && acc > 0 ? { accuracy: acc } : {})
          });
        },
        (err) => {
          if (stopped) return;
          // code 3 = TIMEOUT：冷启动允许重试一次，不要一次失败就报「被拒绝」
          if (err?.code === 3 && !retried) {
            retried = true;
            clear();
            begin();
            return;
          }
          onFail(h5Fail(err));
        },
        options
      );
    } catch {
      onFail('unsupported');
    }
  };

  begin();
  return () => {
    stopped = true;
    clear();
  };
}
