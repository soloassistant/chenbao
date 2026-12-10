import { useEffect, useState } from 'react';
import { Text, View } from '@tarojs/components';
import Taro from '@tarojs/taro';
import {
    dismissSyncClockSkew,
    dismissSyncOwnerNotice,
    dismissSyncSizeNotice,
    getSyncClockSkew,
    getSyncConflicts,
    getSyncDisabledState,
    getSyncOwnerNotice,
    getSyncSizeNotice,
    resolveSyncConflicts,
    retrySync,
    subscribeSyncClockSkew,
    subscribeSyncConflicts,
    subscribeSyncDisabled,
    subscribeSyncOwnerNotice,
    subscribeSyncSizeNotice
  } from '@/services/cloudSync';
  import type { SyncClockSkewNotice, SyncDisabledState, SyncOwnerNotice, SyncSizeNotice } from '@/services/cloudSync';
import { useT } from '@/store/language';
import type { LangKey } from '@/store/language';
import { describeConflictItem, formatConflictBytes, formatConflictTime } from '@/utils/syncConflict';
import type { ConflictSideDescription, SyncConflict } from '@/utils/syncConflict';
import { LEDGER_KEYS } from '@/data/ledger';
import styles from './index.module.scss';

/**
 * 同步冲突提示与裁决（2026-10-19，cloudSync 冲突检测的 UI 出口）。
 *
 * 何时出现：拉取时发现**远端较新、且本机该键有尚未推送的修改**（两台设备各自改过）。
 * 此前这一步是静默覆盖——本机未上传的修改直接消失，用户无从知晓。
 *
 * 为什么挂「我的」页：冲突是账号/数据范畴的事，与订阅、注销同一语境；
 * 且提示要一直挂到用户裁决（未裁决 = 该键同步暂停），放常驻入口最不容易漏。
 *
 * 【逐条展示 + 逐条裁决（2026-11-29，G15）】
 * 改前是**整键**粒度：列表按 key 渲染、标签是「记账条目」这种键级名字，
 * 用户既看不出**是哪一条**在打架，裁决也会把**同键里没被改的那条**一起覆盖。
 * 现在每条冲突单列：显示「本机那条 / 云端那条」的可读摘要（金额+分类+日期、标题+时间），
 * 按钮只裁决这一条（key + itemId），同键其它条目原样不动。
 *
 * 无障碍：每条冲突的摘要行带 aria-label（**含摘要本身**）——
 * 只念「保留本机 / 采用云端」的话，读屏用户根本不知道自己在裁决哪一条。
 * 摘要行单行截断 + 省略号（320px 视口下不换行、不把操作按钮挤出屏幕）。
 */
/** 冲突按模块归类：45 个键平铺时用户不知道从哪下手，先按功能分组。
 *  映射只影响展示，不影响裁决语义（裁决是 per-conflict）。 */
function moduleOf(key: string): 'plan' | 'ledger' | 'shopping' | 'library' | 'learn' | 'settings' {
  if (/^(dailyPlanStore|calendar)/.test(key)) return 'plan';
  if (/^ledger/.test(key)) return 'ledger';
  if (/^shopping/.test(key)) return 'shopping';
  if (/^(collectionStore|browseHistory|news|hotspot)/.test(key)) return 'library';
  if (/^(learn|question|mock|paper)/.test(key)) return 'learn';
  return 'settings';
}

/** 记账分类 id → 名称（摘要里显示「餐饮」而不是 categoryId 原文）。
 *  为什么自己读而不调 loadCategories：它带一次性的「订阅」分类迁移**写库**副作用，
 *  渲染期写 storage 会把分类键标脏并触发一次推送 —— 裁决页不该有这种副作用。 */
function readCategoryNames(): Record<string, string> {
  try {
    const raw = Taro.getStorageSync(LEDGER_KEYS.categories);
    const list = Array.isArray(raw) ? raw : [];
    const out: Record<string, string> = {};
    for (const c of list) {
      if (c && typeof c.id === 'string' && typeof c.name === 'string') out[c.id] = c.name;
    }
    return out;
  } catch {
    return {};
  }
}

function SyncConflictHint() {
  const t = useT();
  const [conflicts, setConflicts] = useState<SyncConflict[]>(() => getSyncConflicts());
  const [ownerNotice, setOwnerNotice] = useState<SyncOwnerNotice | null>(() => getSyncOwnerNotice());
  const [sizeNotice, setSizeNotice] = useState<SyncSizeNotice | null>(() => getSyncSizeNotice());
  const [disabledState, setDisabledState] = useState<SyncDisabledState>(() => getSyncDisabledState());
  /** G12：设备时钟偏差提示（服务端时间与本机时间差得太多 ⇒ 同步判定不可信） */
  const [clockSkew, setClockSkew] = useState<SyncClockSkewNotice | null>(() => getSyncClockSkew());

  // subscribeSyncConflicts 订阅时立即回调一次当前快照，并返回取消订阅函数
  useEffect(() => subscribeSyncConflicts(setConflicts), []);
  // 换账号隔离提示：必须让用户看见（缺陷 B1 明确要求，不能静默）
  useEffect(() => subscribeSyncOwnerNotice(setOwnerNotice), []);
  // 单键超过 512KB 未同步：同样必须可见（缺陷 X5，云端会静默丢弃）
  useEffect(() => subscribeSyncSizeNotice(setSizeNotice), []);
  // 熔断（连续 5 次云端硬失败）：必须告诉用户「同步已暂停」，不能继续装作正常（缺陷 X6）
  useEffect(() => subscribeSyncDisabled(setDisabledState), []);
  // 时钟偏差：必须可见（否则用户的数据会被反复静默覆盖）
  useEffect(() => subscribeSyncClockSkew(setClockSkew), []);

  if (conflicts.length === 0 && !ownerNotice && !sizeNotice && !disabledState.disabled && !clockSkew) return null;

  const categoryNames = readCategoryNames();

  /** 同步键 → 可读标签（2026-12-09）。
   *  缺词时 t() 会**原样返回 i18n key**（`sync.key.briefingChatLog`），
   *  用户看到的就是一串内部标识 ⇒ 这里做最后一道兜底，绝不把内部键名当标题。
   *  门禁 verify:sync 负责保证 SYNC_KEYS ∪ LEGACY_SYNC_KEYS 全集都有中英标签。 */
  const syncKeyLabel = (key: string): string => {
    const labelKey = `sync.key.${key}` as LangKey;
    const label = t(labelKey);
    return !label || label === labelKey ? t('syncConflict.item.unknownKey') : label;
  };

  /** 结构类文案（列表/对象/文本…）：全部走词典，英文界面不出现中文兜底。 */
  const shapeOf = (side: ConflictSideDescription): string => {
    const n = String(side.count ?? 0);
    switch (side.kind) {
      case 'list':
        return t('syncConflict.item.kindList', { n });
      case 'object':
        return t('syncConflict.item.kindObject', { n });
      case 'text':
        return t('syncConflict.item.kindText', { n });
      case 'number':
        return t('syncConflict.item.kindNumber');
      case 'boolean':
        return t('syncConflict.item.kindBoolean');
      case 'empty':
        return t('syncConflict.item.kindEmpty');
      default:
        return '';
    }
  };

  /**
   * 一侧的完整显示文案（2026-12-09）。
   * 关键：`missing` 只在**确实没有**时出现；「快照没保存」走 too-large / unknown，
   * 不能再被翻译成「已删除」（键级冲突的判定前提就是本机有值）。
   * 「什么时候改的」放在条目下方的 itemMeta 行，避免把摘要挤出单行（320px 会截断时间）。
   */
  const sideText = (side: ConflictSideDescription, isLocal: boolean): string => {
    if (side.state === 'missing') {
      return t(isLocal ? 'syncConflict.item.localMissing' : 'syncConflict.item.remoteMissing');
    }
    const shape = shapeOf(side);
    const size = formatConflictBytes(side.bytes);
    let value: string;
    if (side.state === 'too-large') {
      value = t('syncConflict.item.tooLarge', {
        what: shape || t('syncConflict.item.content'),
        size: size || '—'
      });
    } else if (side.state === 'unsupported') {
      value = t('syncConflict.item.unsupported');
    } else if (side.state === 'unreadable') {
      value = t('syncConflict.item.unreadable');
    } else if (side.state === 'unknown') {
      // 老版本记录：形状/体积若能从当前存储补出来就一起显示，但如实说「摘要未保存」
      value = [shape, size, t('syncConflict.item.unknown')].filter(Boolean).join(' · ');
    } else {
      // present：有内容摘要就用摘要；列表/对象/长文本用「形状 + 体积」
      value = side.text || [shape, size].filter(Boolean).join(' · ') || t('syncConflict.item.unknown');
    }
    return t(isLocal ? 'syncConflict.item.local' : 'syncConflict.item.remote', { v: value });
  };

  /** 修改时间：键级用拉取记录的 localTs/remoteTs；
   *  条目级用**条目自己的** updatedAt/lastAt/lastAnsweredAt（见 describeConflictItem）。
   *  ⚠️ 条目级不能用 c.localTs/c.remoteTs：那是键级 meta / 云端整键时间，标到某一条上会误导。 */
  const timePartsOf = (desc: ReturnType<typeof describeConflictItem>): { local: string; remote: string } => {
    const local = formatConflictTime(desc.localSide.updatedAt);
    const remote = formatConflictTime(desc.remoteSide.updatedAt);
    return {
      local: local ? t('syncConflict.item.changedLocal', { t: local }) : '',
      remote: remote ? t('syncConflict.item.changedRemote', { t: remote }) : ''
    };
  };

  /**
   * 裁决**一条**冲突。
   *
   * 2026-11-29（G15）：这里传的是 `key + itemId`，不是只传 key ——
   * 改前只传 key ⇒ 整键裁决 ⇒ 同键里**没被改的那条**也被一起覆盖（本次要消灭的行为）。
   * itemId 为 undefined（键级冲突）时仍是整键语义 —— 向后兼容。
   */
  const resolveConflict = async (key: string, choice: 'local' | 'remote', itemId: string | undefined) => {
    try {
      await resolveSyncConflicts(choice, [{ key, itemId }]);
      Taro.showToast({
        title: t(choice === 'local' ? 'syncConflict.toastLocal' : 'syncConflict.toastRemote'),
        icon: 'none'
      });
    } catch (err) {
      // 裁决失败不静默：用户点了按钮要有反馈，否则会以为已生效
      console.error('[SyncConflictHint] resolve failed:', err);
      Taro.showToast({ title: t('syncConflict.failed'), icon: 'none' });
    }
  };

  const grouped = conflicts.reduce<Record<string, SyncConflict[]>>((acc, c) => {
    const g = moduleOf(c.key);
    (acc[g] = acc[g] || []).push(c);
    return acc;
  }, {});

  const handleResolveAll = async () => {
    // 45 个键换设备时可能一次冒出十几条；逐条点不现实。
    // 「较新者为准」= 每条各自比 remoteTs/localTs，而不是一刀切用云端。
    // 2026-11-29（G15）：批量同样**逐条**——每条只裁决它自己，
    // 不会因为同键还有别的条目就把它们一起改掉。
    const remoteItems = conflicts.filter((c) => c.remoteTs >= c.localTs).map((c) => ({ key: c.key, itemId: c.itemId }));
    const localItems = conflicts.filter((c) => c.remoteTs < c.localTs).map((c) => ({ key: c.key, itemId: c.itemId }));
    try {
      if (remoteItems.length) await resolveSyncConflicts('remote', remoteItems);
      if (localItems.length) await resolveSyncConflicts('local', localItems);
      Taro.showToast({ title: t('syncConflict.toastAll'), icon: 'none' });
    } catch (err) {
      console.error('[SyncConflictHint] resolve all failed:', err);
      Taro.showToast({ title: t('syncConflict.failed'), icon: 'none' });
    }
  };

  return (
    <View className={styles.hint}>
      {ownerNotice && (
        <View className={styles.ownerNotice}>
          <Text className={styles.title}>{t('syncConflict.ownerTitle')}</Text>
          <Text className={styles.desc}>{t('syncConflict.ownerDesc', { from: ownerNotice.from })}</Text>
          <Text className={styles.ownerDismiss} onClick={dismissSyncOwnerNotice}>
            {t('syncConflict.ownerDismiss')}
          </Text>
        </View>
      )}
      {disabledState.disabled && (
        <View className={styles.ownerNotice}>
          <Text className={styles.title}>{t('syncConflict.disabledTitle')}</Text>
          <Text className={styles.desc}>{t('syncConflict.disabledDesc', { n: String(disabledState.failures) })}</Text>
          <Text
            className={styles.ownerDismiss}
            onClick={async () => {
              const ok = await retrySync();
              Taro.showToast({
                title: t(ok ? 'syncConflict.disabledRetryOk' : 'syncConflict.disabledRetryFail'),
                icon: 'none'
              });
            }}
          >
            {t('syncConflict.disabledRetry')}
          </Text>
        </View>
      )}
      {sizeNotice && (
        <View className={styles.ownerNotice}>
          <Text className={styles.title}>{t('syncConflict.sizeTitle', { n: String(sizeNotice.items.length) })}</Text>
          <Text className={styles.desc}>{t('syncConflict.sizeDesc')}</Text>
          <Text className={styles.ownerDismiss} onClick={dismissSyncSizeNotice}>
            {t('syncConflict.sizeDismiss')}
          </Text>
        </View>
      )}
      {/* G12（2026-11-27）：设备时钟与服务端偏差过大 ⇒ 「谁更新」不可信，
          已改为由用户裁决；必须让用户看见并去校准时间（否则数据会一直被覆盖）。 */}
      {clockSkew && (
        <View className={styles.ownerNotice}>
          <Text className={styles.title}>{t('syncConflict.clockSkewTitle')}</Text>
          <Text className={styles.desc}>
            {t('syncConflict.clockSkewDesc', { n: String(Math.round(Math.abs(clockSkew.skewMs) / 60000)) })}
          </Text>
          <Text className={styles.ownerDismiss} onClick={dismissSyncClockSkew}>
            {t('syncConflict.clockSkewDismiss')}
          </Text>
        </View>
      )}
      {conflicts.length > 0 && (
        <>
          <Text className={styles.title}>{t('syncConflict.title')}</Text>
          <Text className={styles.desc}>{t('syncConflict.desc')}</Text>
          <Text className={styles.action} onClick={() => void handleResolveAll()}>
            {t('syncConflict.resolveAll')}
          </Text>
        </>
      )}
      {Object.entries(grouped).map(([group, list]) => (
        <View key={group}>
          <Text className={styles.group}>{t(`syncConflict.group.${group}` as LangKey)}</Text>
          {/* 模块内再按**同步键**分组：sync.key.<键> 作分组标题，
              组里才是**一条条**冲突（此前标题就是键级名字，用户看不出是哪一条）。 */}
          {Object.entries(
            list.reduce<Record<string, SyncConflict[]>>((acc, c) => {
              (acc[c.key] = acc[c.key] || []).push(c);
              return acc;
            }, {})
          ).map(([key, items]) => (
            <View key={key}>
              <Text className={styles.keyTitle}>
                {syncKeyLabel(key)} · {t('syncConflict.itemCount', { n: String(items.length) })}
              </Text>
              {items.map((c) => {
                // 逐条裁决：闭包把「**这一条**的 itemId」绑进去 ⇒ 按钮只传键与选择，
                // 但作用范围只有这一条（同键其它条目原样不动）。
                const handleResolve = (targetKey: string, choice: 'local' | 'remote') =>
                  resolveConflict(targetKey, choice, c.itemId);
                // 摘要：记账给「金额+分类+日期」，收藏/日程给「标题(+时间)」；
                // 只含标识性字段，**不含备注/正文原文**（见 describeConflictItem）。
                // 解析不出来时按 side.state 给可区分降级（值太大/类型不支持/解析失败），
                // 并把键级冲突的形状、体积、修改时间一并带上。
                const desc = describeConflictItem(c.key, c.itemId, c.localValue, c.remoteValue, {
                  categoryNames,
                  localSnapshot: c.localSnapshot,
                  remoteSnapshot: c.remoteSnapshot,
                  localTs: c.localTs,
                  remoteTs: c.remoteTs
                });
                const localText = sideText(desc.localSide, true);
                const remoteText = sideText(desc.remoteSide, false);
                const timeParts = timePartsOf(desc);
                const timeLine = [timeParts.local, timeParts.remote].filter(Boolean).join(' · ');
                // 无障碍名必须**含摘要**：只念「保留本机/采用云端」，读屏用户不知道在裁决哪一条。
                const aria = t('syncConflict.item.aria', {
                  local: timeLine ? `${localText}（${timeLine}）` : localText,
                  remote: remoteText
                });
                return (
                  <View className={styles.item} key={`${c.key}#${c.itemId ?? ''}`} aria-label={aria}>
                    <View className={styles.itemBody}>
                      <Text className={styles.itemSummary} aria-label={localText}>{localText}</Text>
                      <Text className={styles.itemSummary} aria-label={remoteText}>{remoteText}</Text>
                      {timeLine && (
                        <Text className={styles.itemMeta}>
                          {timeParts.local && <Text className={styles.itemMetaPart}>{timeParts.local}</Text>}
                          {timeParts.local && timeParts.remote && <Text className={styles.itemMetaPart}> · </Text>}
                          {timeParts.remote && <Text className={styles.itemMetaPart}>{timeParts.remote}</Text>}
                        </Text>
                      )}
                    </View>
                    <View className={styles.itemActions}>
                      {/* 用 Text 而非 Button：flex 行内的 Button 受 taro-button-core 默认 width:100%
                          影响会挤占兄弟元素（项目既有坑）；文本按钮与 mine 页 linkText 模式一致 */}
                      <Text className={styles.action} onClick={() => void handleResolve(c.key, 'local')}>
                        {t('syncConflict.keepLocal')}
                      </Text>
                      <Text className={styles.actionRemote} onClick={() => void handleResolve(c.key, 'remote')}>
                        {t('syncConflict.takeRemote')}
                      </Text>
                    </View>
                  </View>
                );
              })}
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

export default SyncConflictHint
