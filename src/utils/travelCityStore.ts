/**
 * 全球城市表的按需加载（2026-12-10）。
 *
 * 为什么不 import：3000+ 城的表约 370 KB（gzip 后约 100 KB），打进主包会让首屏为
 * 「打开旅行页才需要的数据」付钱，微信小程序主包还有 2 MB 硬上限。
 * 所以表放 `src/assets/travel/cities.json`，由 .tools/copy-assets.js 拷进产物，
 * 页面打开时才请求一次，之后进程内缓存。
 *
 * 端差异（如实写清楚，别假装都一样）：
 *   · H5：Taro.request 走 XHR，同源相对路径能直接拉到；
 *   · 微信小程序：包内 JSON 不能用 request 读（要域名白名单），本期**未接分包**，
 *     会走到 catch ⇒ status = 'failed'，页面明说「全球城市表没加载，只认中国城市」，
 *     **不静默降级、也不假装认出了境外城市**。
 *
 * 失败不抛错：调用方拿到 null 就走老 48 城 + 明确提示，而不是让整页挂掉。
 */
import { useEffect, useState } from 'react';
import Taro from '@tarojs/taro';
import { buildCityIndex, type CityIndex, type CityTableData } from '@/data/travelCityIndex';

export type CityTableStatus = 'loading' | 'ready' | 'failed';

const TABLE_URL = 'assets/travel/cities.json';

let cached: CityIndex | null = null;
let inflight: Promise<CityIndex | null> | null = null;

/** 拉一次并建索引；失败返回 null（只记一次，不重试打网络）。 */
export function loadCityTable(): Promise<CityIndex | null> {
  if (cached) return Promise.resolve(cached);
  if (inflight) return inflight;
  inflight = Taro.request({
    url: TABLE_URL,
    method: 'GET',
    dataType: 'json',
    timeout: 15000
  })
    .then((res) => {
      const raw = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
      const table = raw as CityTableData;
      if (res.statusCode !== 200 || !table || !Array.isArray(table.cities)) {
        throw new Error(`city table unavailable (status ${res.statusCode})`);
      }
      cached = buildCityIndex(table);
      return cached;
    })
    .catch(() => null)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** 页面用的钩子：挂载即请求一次；返回索引与加载状态。 */
export function useCityTable(): { index: CityIndex | null; status: CityTableStatus } {
  const [index, setIndex] = useState<CityIndex | null>(cached);
  const [status, setStatus] = useState<CityTableStatus>(cached ? 'ready' : 'loading');

  useEffect(() => {
    if (cached) return undefined;
    let alive = true;
    void loadCityTable().then((idx) => {
      if (!alive) return;
      setIndex(idx);
      setStatus(idx ? 'ready' : 'failed');
    });
    return () => {
      alive = false;
    };
  }, []);

  return { index, status };
}
