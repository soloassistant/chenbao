/**
 * 能力表（capability）—— 「这个功能对当前用户开不开」的**唯一判定处**。
 *
 * 为什么要有这一层：会员能力散落在页面里判断（`if (isPro && ...)`）会出三种事故：
 *   ① 判定口径漂移：一页允许、另一页拒绝，用户看到自相矛盾的两个结论；
 *   ② 未知态被当成「允许」：权益请求还在路上/失败了，页面先按免费放行，
 *      等结果回来又收回去（等于把「拿不到结论」当成了「没有结论」）；
 *   ③ 改判定要改 N 个页面，必然漏一个。
 *
 * 规则（与 services/entitlement.ts 的分工）：
 *   · 权益的**事实源**在 entitlement（服务端 orders / getUsage），本文件不碰它的实现；
 *   · 本文件只回答「这个能力当前可不可用」，并且**未知一律 fail-closed**：
 *     没拿到服务端结论 = unknown，调用方必须当作「不可用」渲染，并给出重试入口；
 *   · 新增会员能力：在 CAPABILITY_TABLE 登记一行，页面用 useCapability(id)，
 *     不许在页面里写 `hasProEntitlement()` 之类的散判断。
 */
import { useCallback, useEffect, useState } from 'react';
import { readEntitlement, refreshEntitlement, type Entitlement } from './entitlement';

/** 能力 id：命名规则 `<模块>.<能力>`，新增时同步登记到表里 */
export type CapabilityId = 'sport.aiReview';

export interface CapabilityDef {
  id: CapabilityId;
  /** 是否会员能力（false = 所有人可用，仍然走这张表，便于以后改口径） */
  requiresPro: boolean;
}

/**
 * 能力表。**只登记、不判断** —— 判定逻辑在 resolveCapability，只有一处。
 * 新增会员能力：在表里加一行 + 页面用 useCapability(id)，不要另写判断。
 */
export const CAPABILITY_TABLE: Record<CapabilityId, CapabilityDef> = {
  'sport.aiReview': { id: 'sport.aiReview', requiresPro: true }
};

export type CapabilityState = 'checking' | 'allowed' | 'denied' | 'unknown';

export type CapabilityReason =
  /** 服务端结论：有权益 */
  | 'pro-active'
  /** 服务端结论：确定没有权益（未订阅 / 已过期） */
  | 'not-pro'
  /** 拿不到服务端结论（网络/服务不可用）—— fail-closed */
  | 'entitlement-unavailable'
  /** 还没查过 */
  | 'not-checked';

export interface CapabilityDecision {
  state: CapabilityState;
  reason: CapabilityReason;
}

/** 本模块自己的「查过没有」状态：entitlement 的初始值 source='none' 分不清
 *  「确定未订阅」和「还没查」—— 不补这一位，首屏会把会员误判成非会员。 */
let checked = false;
let last: Entitlement = readEntitlement();

export function markEntitlementChecked(ent: Entitlement): void {
  checked = true;
  last = ent;
}

/** 纯函数：给定权益事实 + 是否查过 → 能力结论。未知一律 fail-closed。 */
export function resolveCapability(
  id: CapabilityId,
  ent: Entitlement,
  hasChecked: boolean
): CapabilityDecision {
  const def = CAPABILITY_TABLE[id];
  if (!def) return { state: 'unknown', reason: 'entitlement-unavailable' };
  if (!def.requiresPro) return { state: 'allowed', reason: 'pro-active' };
  if (!hasChecked) return { state: 'checking', reason: 'not-checked' };
  if (ent.source === 'unavailable') return { state: 'unknown', reason: 'entitlement-unavailable' };
  if (ent.active) return { state: 'allowed', reason: 'pro-active' };
  return { state: 'denied', reason: 'not-pro' };
}

/** 同步读当前结论（给非 React 调用方用） */
export function readCapability(id: CapabilityId): CapabilityDecision {
  return resolveCapability(id, last, checked);
}

/**
 * 查一次权益并缓存结论。**永不 reject**：失败就是 source='unavailable' ⇒ unknown。
 * 页面上的「重试」按钮直接调它。
 */
export async function refreshCapability(): Promise<void> {
  try {
    const ent = await refreshEntitlement();
    markEntitlementChecked(ent);
  } catch (err) {
    // refreshEntitlement 内部已兜底；这里再兜一层，保证「抛错」也变成 unknown 而不是崩溃
    console.warn('[capability] refresh failed:', err);
    markEntitlementChecked({ active: false, expiredAt: null, source: 'unavailable' });
  }
}

export interface UseCapabilityResult extends CapabilityDecision {
  /** 重新查一次（unknown / denied 时给用户的出口） */
  retry: () => void;
  retrying: boolean;
}

/**
 * 页面唯一入口：`const ai = useCapability('sport.aiReview')`。
 * 首次挂载时若还没查过权益 → 自动查一次；查询期间 state='checking'（fail-closed，不渲染能力内容）。
 */
export function useCapability(id: CapabilityId): UseCapabilityResult {
  const [decision, setDecision] = useState<CapabilityDecision>(() => readCapability(id));
  const [retrying, setRetrying] = useState(false);

  const run = useCallback(() => {
    let alive = true;
    setRetrying(true);
    void refreshCapability().then(() => {
      if (!alive) return;
      setDecision(readCapability(id));
      setRetrying(false);
    });
    return () => {
      alive = false;
    };
  }, [id]);

  useEffect(() => {
    if (checked) {
      setDecision(readCapability(id));
      return;
    }
    const cancel = run();
    return cancel;
  }, [id, run]);

  const retry = useCallback(() => {
    void run();
  }, [run]);

  return { ...decision, retry, retrying };
}
