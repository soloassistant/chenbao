/**
 * 签证口径与三态（2026-12-10）。
 *
 * ★ 口径只有一个：**中国普通护照**。其他护照类型（公务/外交/港澳特区护照等）不在本模型里，
 *   页面上必须写明这一点 —— 免得拿公务护照的免签去套普通护照。
 *
 * ★ 三态（用户要的就是这三种，不要更多）：
 *   · free    免签：必须写停留天数；
 *   · evisa   落地签 / 电子签：写清是哪一种，能确定的停留天数才写；
 *   · advance 需提前办理：签证类型与停留期由签证决定，**不写死天数**。
 *   无法确认的国家/城市 → visa 为 null，页面回到「需自行核实」，不许猜。
 *
 * ★ 每条必须带：核对于（YYYY-MM）+ 来源（页面类别，不是「网上查到」）。
 *   来源只认四类官方/权威页面，枚举写在 VISA_SOURCE_LABEL 里；门禁按类别核对
 *   sourceZh 里是否真的写了那个机构。写不出机构名 = 这条不该存在。
 *
 * ★ **不写**材料清单、费用、办理周期：各领区、各签证中心不同，写死必错。
 *   门禁会扫 visa.noteZh / sourceZh 里的「费用 / 办理周期 / 工作日 / 材料清单」等词。
 *
 * ★ 时效：签证政策会变，尤其是有明确截止日的临时安排。
 *   核对月与当前月相差超过 VISA_FRESH_MONTHS 个月，页面就要挂「政策可能已变」。
 *   阈值取 6 个月的理由：免签/互免安排多以年度为周期发布、延期或终止，半年内跨过
 *   一个公告周期的概率低；超过半年（尤其跨年）就必须重新核对。它是「该复核了」的
 *   触发点，不是「数据有效」的承诺 —— 页面另有常驻的「以官方为准」。
 */
import type { TravelCity } from './travelCities';

export type TravelVisaStatus = 'free' | 'evisa' | 'advance';

/** 来源类别：只收官方/权威页面，不收媒体、博客、旅行社软文。 */
export type TravelVisaSourceKind = 'mfa-cn' | 'embassy' | 'immigration' | 'visa-centre';

export interface TravelVisa {
  status: TravelVisaStatus;
  /** 免签/电子签允许停留天数；advance 必须为 null（停留期由签证决定，写死就是编） */
  stayDays: number | null;
  /** 核对于：YYYY-MM（官方页面版本月或查阅月，月份粒度） */
  checkedYm: string;
  sourceKind: TravelVisaSourceKind;
  /** 中文来源：必须以类别对应的机构名开头，例如「中国领事服务网 · …」 */
  sourceZh: string;
  sourceEn: string;
  /** 限定说明（不写材料/费用/周期） */
  noteZh: string;
  noteEn: string;
}

/** 来源类别的标准称谓（门禁用它核对 sourceZh 有没有真的写出机构）。 */
export const VISA_SOURCE_LABEL: Record<TravelVisaSourceKind, { zh: string; en: string }> = {
  'mfa-cn': { zh: '中国领事服务网', en: 'China Consular Service' },
  embassy: { zh: '驻华使领馆', en: 'Embassy or consulate in China' },
  immigration: { zh: '移民与边境部门', en: 'Immigration and border authority' },
  'visa-centre': { zh: '官方签证受理中心', en: 'Official visa application centre' }
};

/** 超过这个月数就提示「政策可能已变」。理由见文件头。 */
export const VISA_FRESH_MONTHS = 6;

/**
 * 按国家给出的签证结论（2026-12-10 核对）。
 *
 * 依据：
 *   · 中国领事服务网《中外互免签证协定一览表》2026-07-16 版（附件 2026-10-14 更新）：
 *     新加坡普通护照互免（2024-02-09 生效）、泰国普通护照互免（2024-03-01 生效）；
 *     日本/韩国/越南/法国/意大利/西班牙只列外交、公务（或欧盟通行证）互免，
 *     普通护照不在互免范围内；
 *   · 新加坡 ICA「Visa Guidelines」（2026-12 查阅）：中国普通护照不在需签证名单；
 *   · 英国 gov.uk「Standard Visitor」（2026-12 查阅）：需在出行前申请签证。
 *
 * 注意：**同一个国家共用一条**，城市笔记只引用不复制 —— 免得五个日本城市各写一份，
 * 改一处漏四处。唯一例外是韩国济州：济州岛有单独的入境安排，本模型不把它并进韩国本土，
 * 它的 state 是「需自行核实」（见 travelCityNotes.ts 里 jeju 的 visa: null）。
 */
export const COUNTRY_VISA: Record<string, TravelVisa> = {
  JP: {
    status: 'advance',
    stayDays: null,
    checkedYm: '2026-07',
    sourceKind: 'mfa-cn',
    sourceZh: '中国领事服务网 · 中外互免签证协定一览表（2026-07 版）：普通护照不在互免范围内',
    sourceEn:
      'China Consular Service - mutual visa exemption list (Jul 2026): ordinary passports are not covered',
    noteZh: '赴日需提前向日本驻华使领馆申请签证；停留期以签发的签证为准。',
    noteEn: 'Apply at a Japanese embassy or consulate in China before travelling; the visa sets the stay.'
  },
  KR: {
    status: 'advance',
    stayDays: null,
    checkedYm: '2026-07',
    sourceKind: 'mfa-cn',
    sourceZh: '中国领事服务网 · 中外互免签证协定一览表（2026-07 版）：仅外交、公务护照互免',
    sourceEn:
      'China Consular Service - mutual visa exemption list (Jul 2026): diplomatic and service passports only',
    noteZh: '普通护照需提前办理签证；停留期以签发的签证为准。',
    noteEn: 'Ordinary passports need a visa applied for in advance; the visa sets the stay.'
  },
  TH: {
    status: 'free',
    stayDays: 30,
    checkedYm: '2026-07',
    sourceKind: 'mfa-cn',
    sourceZh: '中国领事服务网 · 中外互免签证协定一览表（2026-07 版）：中泰普通护照互免，2024-03-01 生效',
    sourceEn:
      'China Consular Service - mutual visa exemption list (Jul 2026): China-Thailand ordinary passports, in force since 1 Mar 2024',
    noteZh: '免签入境单次停留一般不超过 30 日；超过 30 日需按当地规定办理居留手续。',
    noteEn: 'Visa-free entry is normally limited to 30 days; longer stays need a local permit.'
  },
  SG: {
    status: 'free',
    stayDays: 30,
    checkedYm: '2026-12',
    sourceKind: 'immigration',
    sourceZh: '新加坡移民与关卡局（ICA）· 签证指南（2026-12 查阅）：中国普通护照不在需签证名单',
    sourceEn:
      'Singapore ICA - visa guidelines (checked Dec 2026): PRC ordinary passports are not on the visa-required list',
    noteZh: '中新互免签证协定 2024-02-09 生效，停留一般不超过 30 日；入境仍以口岸批注为准。',
    noteEn:
      'The mutual exemption took effect on 9 Feb 2024 with a stay normally capped at 30 days; the border still decides.'
  },
  VN: {
    status: 'evisa',
    stayDays: 90,
    checkedYm: '2026-07',
    sourceKind: 'mfa-cn',
    sourceZh: '中国领事服务网 · 中外互免签证协定一览表（2026-07 版）：越南仅外交、公务、公务普通护照互免',
    sourceEn:
      'China Consular Service - mutual visa exemption list (Jul 2026): Vietnam exempts diplomatic and service passports only',
    noteZh: '普通护照需签证，可在越南移民局电子签门户申请电子签（evisa.gov.vn），最长停留 90 日。',
    noteEn:
      'Ordinary passports need a visa; an e-visa can be applied for on Vietnam immigration e-visa portal (evisa.gov.vn), up to 90 days.'
  },
  FR: {
    status: 'advance',
    stayDays: null,
    checkedYm: '2026-07',
    sourceKind: 'mfa-cn',
    sourceZh: '中国领事服务网 · 中外互免签证协定一览表（2026-07 版）：法国仅外交护照、欧盟通行证互免',
    sourceEn:
      'China Consular Service - mutual visa exemption list (Jul 2026): France exempts diplomatic passports only',
    noteZh: '普通护照需提前办理申根签证；停留期以签发的签证为准。',
    noteEn: 'Ordinary passports need a Schengen visa in advance; the visa sets the stay.'
  },
  IT: {
    status: 'advance',
    stayDays: null,
    checkedYm: '2026-07',
    sourceKind: 'mfa-cn',
    sourceZh: '中国领事服务网 · 中外互免签证协定一览表（2026-07 版）：意大利仅外交护照、欧盟通行证互免',
    sourceEn:
      'China Consular Service - mutual visa exemption list (Jul 2026): Italy exempts diplomatic passports only',
    noteZh: '普通护照需提前办理申根签证；停留期以签发的签证为准。',
    noteEn: 'Ordinary passports need a Schengen visa in advance; the visa sets the stay.'
  },
  ES: {
    status: 'advance',
    stayDays: null,
    checkedYm: '2026-07',
    sourceKind: 'mfa-cn',
    sourceZh: '中国领事服务网 · 中外互免签证协定一览表（2026-07 版）：西班牙仅外交护照、欧盟通行证互免',
    sourceEn:
      'China Consular Service - mutual visa exemption list (Jul 2026): Spain exempts diplomatic passports only',
    noteZh: '普通护照需提前办理申根签证；停留期以签发的签证为准。',
    noteEn: 'Ordinary passports need a Schengen visa in advance; the visa sets the stay.'
  },
  GB: {
    status: 'advance',
    stayDays: null,
    checkedYm: '2026-12',
    sourceKind: 'immigration',
    sourceZh: '英国签证与移民局（UKVI）· 标准访客签证页面（2026-12 查阅）：需在出行前申请',
    sourceEn:
      'UK Visas and Immigration - Standard Visitor page (checked Dec 2026): apply before travel',
    noteZh: '中国普通护照不适用免签，需在线申请标准访客签证；停留期以签发的签证为准。',
    noteEn: 'PRC ordinary passports are not visa-free; apply online for a Standard Visitor visa; the visa sets the stay.'
  }
};

/** YYYY-MM → {y, m}；非法返回 null。 */
export function parseCheckedYm(ym: string): { y: number; m: number } | null {
  const hit = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
  if (!hit) return null;
  const y = Number(hit[1]);
  const m = Number(hit[2]);
  if (y < 2020 || y > 2100 || m < 1 || m > 12) return null;
  return { y, m };
}

/** 核对月距 now 的整月数；非法返回 null。 */
export function visaAgeMonths(checkedYm: string, now: Date): number | null {
  const p = parseCheckedYm(checkedYm);
  if (!p) return null;
  return (now.getFullYear() - p.y) * 12 + (now.getMonth() + 1 - p.m);
}

/** 是否该提示「政策可能已变」。日期非法时按过期处理（宁可多提醒）。 */
export function isVisaStale(visa: TravelVisa | null | undefined, now: Date): boolean {
  if (!visa) return false;
  const age = visaAgeMonths(visa.checkedYm, now);
  return age === null ? true : age > VISA_FRESH_MONTHS;
}

/** 三态 → 文案键（联合类型，别写成 string：词典键是字面量联合，写 string 会过不了 tsc）。 */
export type TravelVisaStatusKey = 'travel.visaStatus.free' | 'travel.visaStatus.evisa' | 'travel.visaStatus.advance';

export function visaStatusKey(status: TravelVisaStatus): TravelVisaStatusKey {
  return `travel.visaStatus.${status}` as TravelVisaStatusKey;
}

/** 城市 → 国家签证结论（只有已知国家才有；其余返回 null ⇒ 需自行核实）。 */
export function visaForCountry(city: TravelCity | null | undefined): TravelVisa | null {
  if (!city) return null;
  return COUNTRY_VISA[city.country] ?? null;
}
