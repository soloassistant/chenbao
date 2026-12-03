/**
 * 一次性订阅消息授权（个人主体下**唯一**能把用户拉回来的触达通道）。
 *
 * 背景：PM 小程序竞品分析（2026-09-24）指出，个人主体拿不到长期订阅（仅政务/医疗/交通/金融/教育），
 * 也开不了服务号（个人只能注册订阅号且无法微信认证 → 模板消息不可用）。所以**一次性订阅的授权率，
 * 就是这款产品留存能力的上限**，且用户勾「拒绝并记住」后永久触达不到、不可逆。
 *
 * 设计要点：
 * - **只自动弹一次**：用户给出任何终态（accept/reject/ban）后不再自动弹，避免骚扰；
 *   但页面常驻的「订阅」按钮始终可手动触发（force=true）。
 * - **ban/filter（= 次数用尽或勾选「拒绝并记住」）→ 永久不再弹**，并且单独标记，便于排查触达率。
 * - 记录 attempts/accepts 计数 + 最近终态，用于评估授权率（当前是完全盲区）。
 * - 模板 id 若仍是占位符（TODO_*）则直接 noop 且**不计入统计**，避免污染授权率数据。
 * - storage 读写全 try/catch，失败只 warn，**绝不 throw**、绝不阻断晨报渲染。
 */
import Taro from '@tarojs/taro';
import { PRICE_ALERT_CONFIGURED, PRICE_ALERT_TEMPLATE_ID } from '@/config/subscribe';

const DENY_KEY = 'subscribeDeny';
const STAT_KEY = 'subscribeStat';
/** 降价提醒模板的授权记账（P-01 · 比价）：**独立于晨报模板**。
 *  ⚠️ 微信一次性订阅逐模板授权：晨报模板的「允许」只给晨报模板一次下发机会，
 *  对降价提醒模板无效。两者记账混在一起 ⇒ 用户拒绝过降价提醒会把晨报的
 *  自动弹窗也一起关掉（canPromptSubscribe 变 false），晨报推送就此静默失效。
 *  故降价提醒另起一套 key。 */
const PRICE_ALERT_DENY_KEY = 'subscribePriceAlertDeny';
const PRICE_ALERT_STAT_KEY = 'subscribePriceAlertStat';
/** 最近一次成功授权时间戳（X4 订阅到期管理基础设施） */
const AUTH_AT_KEY = 'mb-sub-auth-at';
/** 降价提醒模板最近一次成功授权时间戳（独立计时：授权机会按模板消耗） */
const PRICE_ALERT_AUTH_AT_KEY = 'mb-sub-price-alert-auth-at';

/**
 * X4 有效期口径：微信订阅消息**一次授权 ≈ 一条下发机会**，无长期订阅可用（个人主体），
 * 故按「一次授权的合理有效期 = 7 天」滚动看待：授权满 7 天即视同这条推送机会已耗尽，
 * 需要引导用户重新授权。常量集中在此，避免散落魔法数字。
 */
const SUBSCRIPTION_VALIDITY_DAYS = 7;
/** 临期阈值：授权龄 > 6 天（即进入第 7 天）视为临期，可触发续订提醒（由有效期口径推导：7-1=6） */
const SUBSCRIPTION_NEAR_EXPIRY_DAYS = SUBSCRIPTION_VALIDITY_DAYS - 1;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 记账作用域：晨报模板（默认）与降价提醒模板各自独立。
 * default = 晨报模板：保持既有行为与既有 storage key 不变（老用户的统计不断档）。
 */
export type SubscribeScope = 'briefing' | 'priceAlert';

function denyKeyOf(scope: SubscribeScope): string {
  return scope === 'priceAlert' ? PRICE_ALERT_DENY_KEY : DENY_KEY;
}
function statKeyOf(scope: SubscribeScope): string {
  return scope === 'priceAlert' ? PRICE_ALERT_STAT_KEY : STAT_KEY;
}
function authAtKeyOf(scope: SubscribeScope): string {
  return scope === 'priceAlert' ? PRICE_ALERT_AUTH_AT_KEY : AUTH_AT_KEY;
}

/** 记录最近一次成功授权时间（仅 accept 时调用；storage 失败只 warn，绝不 throw） */
function writeAuthAt(scope: SubscribeScope = 'briefing') {
  try {
    Taro.setStorageSync(authAtKeyOf(scope), Date.now());
  } catch (e) {
    console.warn('[subscribe] writeAuthAt failed:', e);
  }
}

/** 读取最近一次成功授权时间；从未授权或数据异常返回 0 */
function readAuthAt(scope: SubscribeScope = 'briefing'): number {
  try {
    const v = Taro.getStorageSync(authAtKeyOf(scope));
    return typeof v === 'number' && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

interface SubscribeDeny {
  /** 已自动弹过且用户给出过任何终态，不再自动弹 */
  prompted: boolean;
  /** 用户点过「拒绝」 */
  rejected: boolean;
  /** 微信返回 ban / filter（次数用尽或「拒绝并记住」，永久触达不到） */
  banned: boolean;
}

interface SubscribeStat {
  attempts: number;
  accepts: number;
  /** 最近一次终态，排查触达率用 */
  last: string;
}

const EMPTY_DENY: SubscribeDeny = { prompted: false, rejected: false, banned: false };
const EMPTY_STAT: SubscribeStat = { attempts: 0, accepts: 0, last: '' };

function readDeny(scope: SubscribeScope = 'briefing'): SubscribeDeny {
  try {
    return { ...EMPTY_DENY, ...(Taro.getStorageSync(denyKeyOf(scope)) || {}) };
  } catch {
    return { ...EMPTY_DENY };
  }
}
function writeDeny(d: SubscribeDeny, scope: SubscribeScope = 'briefing') {
  try {
    Taro.setStorageSync(denyKeyOf(scope), d);
  } catch (e) {
    console.warn('[subscribe] writeDeny failed:', e);
  }
}
function readStat(scope: SubscribeScope = 'briefing'): SubscribeStat {
  try {
    return { ...EMPTY_STAT, ...(Taro.getStorageSync(statKeyOf(scope)) || {}) };
  } catch {
    return { ...EMPTY_STAT };
  }
}
function writeStat(s: SubscribeStat, scope: SubscribeScope = 'briefing') {
  try {
    Taro.setStorageSync(statKeyOf(scope), s);
  } catch (e) {
    console.warn('[subscribe] writeStat failed:', e);
  }
}

/** 自动弹窗是否允许：仅当用户从未被问过、且未拒绝/未被封禁 */
export function canPromptSubscribe(scope: SubscribeScope = 'briefing'): boolean {
  const d = readDeny(scope);
  return !d.prompted && !d.rejected && !d.banned;
}

/**
 * 诊断用：返回当前订阅授权画像（触达率排查）。
 *
 * ⚠️ 消费点仅测试脚本：`.tmp-verify/lead-free-intel/sub-harness.js`（断言 attempts / accepts
 * 计数与终态迁移）。生产代码零消费 —— 保留是因为该脚本是验证资产。**未接 UI 时不要在页面里
 * 直接依赖它**；若将来要做触达率看板，请连同埋点一起设计，而不是直接读这两个私有 storage。
 */
export function getSubscribeProfile(): SubscribeDeny & SubscribeStat {
  return { ...readDeny(), ...readStat() };
}

/**
 * X4：距最近一次成功授权的天数。
 * 从未成功授权过返回 -1（区分「未授权」与「第 0 天」）。
 */
export function getSubscriptionAgeDays(): number {
  const at = readAuthAt();
  if (!at) return -1;
  return Math.floor((Date.now() - at) / DAY_MS);
}

/**
 * X4：订阅是否临期（授权龄 > SUBSCRIPTION_NEAR_EXPIRY_DAYS 天，即进入第 7 天）。
 * 从未授权过（age=-1）不算临期——首次弹窗由 canPromptSubscribe 的自动逻辑负责，
 * 临期判定只服务于「已授权但订阅机会已耗尽/将耗尽」的续订提醒。
 *
 * 建议接线点（UI 工单，不在本轮范围）：晨报页加载时若 isSubscriptionStale() 为 true，
 * 提示用户续订（i18n 键 subscribe.renew 已预置），用户点击后调 promptSubscribe(templateId, true)。
 */
export function isSubscriptionStale(): boolean {
  const age = getSubscriptionAgeDays();
  return age >= 0 && age > SUBSCRIPTION_NEAR_EXPIRY_DAYS;
}

export type SubscribeStatus = 'accept' | 'reject' | 'ban' | 'noop';

/**
 * 弹出订阅授权。
 * @param templateId 微信订阅消息模板 id（未配置为 TODO_* 时直接 noop，不污染统计）
 * @param force 为 true 时忽略「已弹过」限制（页面常驻按钮的手动触发用）
 * @param scope 记账作用域：晨报模板（默认）/ 降价提醒模板。
 *   ⚠️ 两者**必须分开**：微信一次性订阅逐模板授权，且授权机会按模板各自消耗；
 *   共用一套记账会让「拒绝过降价提醒」把晨报的自动弹窗一起关掉。
 * @returns 标准化终态
 */
export async function promptSubscribe(
  templateId: string,
  force = false,
  scope: SubscribeScope = 'briefing'
): Promise<SubscribeStatus> {
  if (!force && !canPromptSubscribe(scope)) return 'noop';
  if (!templateId || templateId.startsWith('TODO')) {
    console.warn('[subscribe] 模板 id 未配置（仍是占位符），跳过弹窗，不计入统计');
    return 'noop';
  }

  let res: Record<string, string> | undefined;
  try {
    // Taro 类型把仅支付宝的 entityIds 标为必填（weapp 运行时只需 tmplIds），双段断言屏蔽该类型缺陷
    res = (await Taro.requestSubscribeMessage({ tmplIds: [templateId] } as unknown as Taro.requestSubscribeMessage.Option)) as Record<string, string>;
  } catch {
    // 用户取消授权弹窗或系统失败：视为暂不订阅，不计入黑名单（下次可再问）
    return 'reject';
  }

  const code = res?.[templateId];
  const stat = readStat(scope);
  stat.attempts += 1;
  const deny = readDeny(scope);
  deny.prompted = true; // 任何终态后都不再自动弹

  if (code === 'accept') {
    stat.accepts += 1;
    stat.last = 'accept';
    writeAuthAt(scope); // X4：记录成功授权时间，供 getSubscriptionAgeDays/isSubscriptionStale 到期提醒使用
    writeStat(stat, scope);
    writeDeny(deny, scope);
    // N4：只写本地标记时，getBriefing 的定时下发条件（user.subscribeAccepted）永远为假，
    // 用户看到「订阅成功」但推送永不到达。这里把授权同步到云端档案。
    // ⚠️ 只有**晨报模板**的授权才写 subscribeAccepted：降价提醒模板的授权是
    //   另一个模板的一次下发机会，写进去等于用降价提醒的授权去开晨报推送
    //   （用户在购物页点了「允许」，第二天突然开始收晨报推送 —— 越权触达）。
    // 失败不阻断用户操作，但必须留痕（生产构建保留 console.error）。
    if (scope === 'briefing') {
      try {
        if (process.env.TARO_ENV === 'weapp') {
          void Taro.cloud.callFunction({
            name: 'updateSettings',
            data: { subscribeAccepted: true }
          }).catch((err: unknown) => {
            console.error('[subscribe] sync subscribeAccepted failed:', err);
          });
        }
      } catch (err) {
        console.error('[subscribe] sync subscribeAccepted threw:', err);
      }
    } else {
      // 降价提醒模板：授权标记写到**独立字段** priceAlertAccepted。
      // 服务端据此决定要不要推（没授权就推 ⇒ 必然 43101，白白消耗一次下发机会）。
      try {
        if (process.env.TARO_ENV === 'weapp') {
          void Taro.cloud.callFunction({
            name: 'updateSettings',
            data: { priceAlertAccepted: true }
          }).catch((err: unknown) => {
            console.error('[subscribe] sync priceAlertAccepted failed:', err);
          });
        }
      } catch (err) {
        console.error('[subscribe] sync priceAlertAccepted threw:', err);
      }
    }
    return 'accept';
  }
  if (code === 'ban' || code === 'filter') {
    deny.banned = true;
    stat.last = code;
    writeStat(stat, scope);
    writeDeny(deny, scope);
    return 'ban';
  }
  // reject 或其它值：记入 rejected，避免短时间内重复弹
  deny.rejected = true;
  stat.last = String(code || 'reject');
  writeStat(stat, scope);
  writeDeny(deny, scope);
  return 'reject';
}

/* ------------------------------------------------------------------ *
 * 降价提醒模板的授权入口（P-01 · 比价）
 * ------------------------------------------------------------------ */

/**
 * 为**降价提醒模板**申请订阅授权。
 *
 * ⚠️ 为什么必须独立于晨报模板：微信一次性订阅**逐模板**授权，
 *   晨报模板的「允许」只给晨报模板一次下发机会，对降价提醒模板无效。
 *   此前客户端只在晨报页申请过晨报模板的授权 ⇒ 云端 pushPriceAlert 必然收到 43101，
 *   提醒只在晨报内可见，推送形同虚设（模板 ID 配了也没用）。
 *
 * 模板未配置时直接 noop：此时提醒只落在晨报内展示（PRD P-01 允许的降级形态）。
 */
export async function promptPriceAlertSubscribe(force = false): Promise<SubscribeStatus> {
  if (!PRICE_ALERT_CONFIGURED) {
    console.warn('[subscribe] 降价提醒模板 id 未配置，跳过授权弹窗（提醒只落在晨报内展示）');
    return 'noop';
  }
  return promptSubscribe(PRICE_ALERT_TEMPLATE_ID, force, 'priceAlert');
}

/**
 * 降价提醒模板的授权是否临期（距上次成功授权超过 7 天 ⇒ 那次下发机会大概已耗尽）。
 * 从未授权过返回 -1（与晨报模板同口径）。
 */
export function getPriceAlertAuthAgeDays(): number {
  const at = readAuthAt('priceAlert');
  if (!at) return -1;
  return Math.floor((Date.now() - at) / DAY_MS);
}

/** 降价提醒模板的授权是否临期（授权龄 > 6 天）。 */
export function isPriceAlertAuthStale(): boolean {
  const age = getPriceAlertAuthAgeDays();
  return age >= 0 && age > SUBSCRIPTION_NEAR_EXPIRY_DAYS;
}
