import { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Input, Picker, Switch, Button } from '@tarojs/components';
import type { CommonEvent, PickerTimeProps, PickerSelectorProps } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { useUserStore } from '@/store/user';
import { brandVars, useThemeStore, useThemeMode, themeModeClass, THEME_PRESETS } from '@/store/theme';
import type { ThemeMode } from '@/store/theme';
import { useUiScaleStore, UI_SCALE_PRESETS } from '@/store/uiScale';
import { useT, useLanguageStore, LANG_OPTIONS } from '@/store/language';
import type { LangKey } from '@/store/language';
import { disabledAttr } from '@/utils/buttonDisabled';
import { hasKeyboard, requestHotkeyHelp, useEscapeKey } from '@/hooks/useHotkeys';
import { lockBackgroundScroll } from '@/utils/scrollRestore';
import { resolveCityName } from '@/utils/weather';
import { getTtsPrefs, saveTtsPrefs, TTS_RATE_OPTIONS } from '@/utils/tts';
import type { TtsPrefs, TtsVoiceMode } from '@/utils/tts';
import PromptModal from '@/components/PromptModal';
import VaultImportModal from '@/components/VaultImportModal';
import { collectVault, buildVaultFilename, pickVaultKeys, type VaultPayload } from '@/utils/dataVault';
import { screenVaultContent } from '@/utils/vaultContentGuard';
import { guardUserText } from '@/utils/userTextGuard';
import { SYNC_KEYS, isKeyUnchangedSinceSync, listSyncKeys, mergeSpecsForKeys, reportSyncConflicts } from '@/services/cloudSync';
import { LEDGER_LEGACY_ENTRIES_KEY } from '@/data/ledgerShards';
import { filterSyncFamilyKeys } from '@/utils/syncKeyFamily';
import { planVaultImport, type VaultImportReportItem } from '@/utils/mergeItems';
import { SYNC_MERGE_SPECS } from '@/utils/mergeItems';
import { readWatchKeywords, saveWatchKeywords } from '@/utils/intelWatchStore';
import { getHotspotPayload, resetHotspotCache, apiSavePrefs, apiGetPrefs } from '@/services/cloud';
import { readDisabledSources, setSourceEnabled } from '@/utils/sourcePrefs';
import SubPageHeader from '@/components/SubPageHeader';
import { fromNow } from '@/utils/date';
import { pressableProps } from '@/utils/a11y';
import { getPersonalization, setPersonalization } from '@/utils/permission';
import { clearMemory, deleteMemory, readMemory, setMemoryEnabled, truncateSummary } from '@/utils/memory';
import type { MemoryItem, MemoryStore } from '@/utils/memory';
import { clearBlockRules, listBlockRules, restoreBlockRule } from '@/utils/blocklist';
import type { BlockDimension, BlockRule } from '@/utils/blocklist';
import { readPrefs, updatePrefs, isInDnd } from '@/utils/prefs';
import type { UserPrefs, PushFreq } from '@/utils/prefs';
import { CITY_TEXT } from '../mine/feedbackText';
import styles from '../mine/index.module.scss';

/**
 * 偏好设置（2026-10-26 从「我的」页拆出；2026-12-10 归并全部设置项）。
 *
 * 为什么拆（2026-10-26）：原「我的」页里这张通用设置卡高 366px（6 行），
 * 加上订阅卡 526px，两块占了整页 1780px 的一半 —— 而它们都不是「打开 App 要看的东西」。
 * 拆出后「我的」页回到身份页，改设置这件事变成一次明确的进入。
 *
 * 为什么再归并（2026-12-10）：拆页只搬了「通用设置卡」6 行，推送偏好 / 未成年人模式 /
 * AI 个性化 / 外观**仍留在「我的」页**，于是同一页里既有设置项又有「偏好设置」入口 ——
 * 用户看到的是一件事两个入口（同一页两套设置面）。本轮把「我的」页里**所有设置类交互**
 * 搬到这里，「我的」只留一行「偏好设置」入口。
 *
 * 界线：这里放**会影响下一次打开长什么样 / 会改行为**的偏好。
 *   · 放这里：称呼、推送时间、晨报提醒、所在城市、语速、音色、追踪关键词、资讯来源、
 *     推送数量与免打扰/模块开关/周末设置、未成年人模式、AI 个性化（偏好标签/回复风格/
 *     记忆/精选/个性化推荐/屏蔽清单）、外观（主题色/显示模式/界面大小/语言）、
 *     快捷键、数据保险箱；
 *   · 不放这里：账号与合规（改密/协议/注销/退出登录）、意见反馈、最近登录 ——
 *     那些是**账号事实与法务入口**，不是偏好；它们留在「我的」（账号页）。
 *
 * ⚠️ 存储键与写入方式与「我的」页原实现完全一致（`user-settings` / `user-city` / TTS 偏好 /
 *    `mb-prefs` / `ai-memory` / `mb_news_blocklist` / `mb_personalization`），
 *    否则老用户的设置会在升级后"丢一次"。搬页不改数据契约。
 */
const CUSTOM_SETTINGS_KEY = 'user-settings';

interface CustomSettings {
  replyStyle: string;
  newsEnabled: boolean;
  morningReminderEnabled: boolean;
}

const DEFAULT_CUSTOM: CustomSettings = {
  replyStyle: '均衡',
  newsEnabled: true,
  morningReminderEnabled: true
};

function loadCustom(): CustomSettings {
  try {
    return { ...DEFAULT_CUSTOM, ...(Taro.getStorageSync(CUSTOM_SETTINGS_KEY) || {}) };
  } catch (err) {
    console.warn('[PrefsPage] load custom failed:', err);
    return DEFAULT_CUSTOM;
  }
}

/** V-05 语速三档文案（取值来自 utils/tts.ts 的 TTS_RATE_OPTIONS） */
const TTS_RATE_LABEL: Record<'slow' | 'standard' | 'fast', LangKey> = {
  slow: 'tts.rateSlow',
  standard: 'tts.rateStandard',
  fast: 'tts.rateFast'
};

/** V-07 音色策略：跟随场景 / 固定音色 */
const TTS_VOICE_MODES: Array<{ id: TtsVoiceMode; labelKey: LangKey }> = [
  { id: 'auto', labelKey: 'tts.voiceAuto' },
  { id: 'fixed', labelKey: 'tts.voiceFixed' }
];

const isWeapp = process.env.TARO_ENV === 'weapp';
const isH5 = process.env.TARO_ENV === 'h5';

/* ==================================================================== */
/* 2026-12-10 从「我的」页搬入的四组设置：常量与查表                     */
/* 常量原样搬移（值、键名、默认值都不改），只改它们所在的文件。          */
/* ==================================================================== */

/** 危险操作确认按钮统一色值（设计文档第六章 B）—— 原在「我的」页，随删除类设置项一起搬入 */
const DANGER_COLOR = '#E85D2A';

const PREF_TAG_LABEL: Record<string, LangKey> = {
  '科技': 'mine.prefTech',
  '效率工具': 'mine.prefProductivity',
  '财经': 'mine.prefFinance',
  '健康': 'mine.prefHealth',
  '科学': 'mine.prefScience',
  '文化': 'mine.prefCulture',
  '出行': 'mine.prefTravel',
  '生活': 'mine.prefLife',
  'AI': 'mine.prefAi'
};

const REPLY_STYLE_LABEL: Record<string, LangKey> = {
  '简洁': 'mine.replyConcise',
  '均衡': 'mine.replyBalanced',
  '详细': 'mine.replyDetailed'
};

const UI_SCALE_LABEL: Record<string, LangKey> = {
  small: 'mine.uiSizeSmall',
  standard: 'mine.uiSizeStandard',
  large: 'mine.uiSizeLarge',
  xlarge: 'mine.uiSizeXlarge'
};

/** N-03 屏蔽维度文案（来源 / 话题标签，复用热点页同一组 key） */
const BLOCK_DIMENSION_LABEL: Record<BlockDimension, LangKey> = {
  source: 'library.blockSource',
  tag: 'library.blockTag'
};

/** X3 推送数量三档 */
const PUSH_FREQ_OPTIONS: Array<{ id: PushFreq; labelKey: LangKey }> = [
  { id: 'low', labelKey: 'settings.pushFreqLow' },
  { id: 'mid', labelKey: 'settings.pushFreqMid' },
  { id: 'high', labelKey: 'settings.pushFreqHigh' }
];

/** X3 四个推送模块（顺序即展示顺序） */
const PUSH_MODULES = ['weather', 'events', 'news', 'review'] as const;

const PUSH_MODULE_LABEL: Record<(typeof PUSH_MODULES)[number], LangKey> = {
  weather: 'settings.moduleWeather',
  events: 'settings.moduleEvents',
  news: 'settings.moduleNews',
  review: 'settings.moduleReview'
};

const PREF_TAGS = ['科技', '效率工具', '财经', '健康', '出行', '生活', 'AI', '科学', '文化'];
const REPLY_STYLES = ['简洁', '均衡', '详细'];

/** 显示模式三档（跟随系统/浅色/深色） */
const THEME_MODES: { id: ThemeMode; zh: string; en: string }[] = [
  { id: 'system', zh: '跟随系统', en: 'System' },
  { id: 'light', zh: '浅色', en: 'Light' },
  { id: 'dark', zh: '深色', en: 'Dark' }
];

/** 导入报告里每种处置的展示标签（2026-11-29 G14）。
 *  ⚠️ 暂时写死中文：i18n 词典在 src/store/language.ts，**不在本次改动范围内**。
 *  已登记的待补项：① 新增 `prefs.vaultReport.*` 中英键；
 *  ② 把 `prefs.vaultImportDesc` 的「导入会覆盖同名数据」改成「导入会合并」（语义已变）。 */
const VAULT_ACTION_LABEL: Record<VaultImportReportItem['action'], string> = {
  merged: '已合并',
  applied: '已采用备份值',
  kept: '保留本机值',
  skipped: '已跳过',
  failed: '写入失败'
};

function PrefsPage() {
  const { mode, resolved, setMode } = useThemeMode();
  const { profile, saveSettings } = useUserStore();
  const { theme, setTheme } = useThemeStore();
  const { id: scaleId, setScale } = useUiScaleStore();
  const t = useT();
  const { lang, setLang } = useLanguageStore();

  const [nickname, setNickname] = useState('');
  // 2026-11-19：昵称 Input 改为「值就绪后再挂载」。
  // Taro 的 Input 用 @Watch('value') 同步到内部 inputRef；档案是异步取的，
  // 若 value 在 inputRef 挂上之前变化，watchValue 会读 undefined.value 抛 TypeError
  // （verify:routes 在 prefs 稳定复现，390/640 两档都红）。
  const [nicknameReady, setNicknameReady] = useState(false);
  const [custom, setCustom] = useState<CustomSettings>(DEFAULT_CUSTOM);
  const [ttsPrefs, setTtsPrefs] = useState<TtsPrefs>({ rate: 1.0, voiceMode: 'auto' });
  const [city, setCity] = useState(() => {
    try {
      return String(Taro.getStorageSync('user-city') || '');
    } catch {
      return '';
    }
  });
  const [cityOpen, setCityOpen] = useState(false);
  const [cityDraft, setCityDraft] = useState('');
  const [cityChecking, setCityChecking] = useState(false);

  /* ===== 2026-12-10 从「我的」页搬入的状态（默认值与语义与原实现一致）===== */
  /** 偏好标签（主题兴趣）：原「我的」页也是从空数组起步，选中即写 profile.preferences */
  const [prefs, setPrefs] = useState<string[]>([]);
  const [memory, setMemory] = useState<MemoryStore>({ enabled: true, items: [] });
  const [blocks, setBlocks] = useState<BlockRule[]>([]);
  const [personalOn, setPersonalOn] = useState(true);
  const [appPrefs, setAppPrefs] = useState<UserPrefs>(() => readPrefs());
  const [dndActive, setDndActive] = useState(false);
  /** X11 家长密码弹层：set = 首次开启设置密码；verify = 关闭前校验 */
  const [pinOverlay, setPinOverlay] = useState<null | { mode: 'set' | 'verify' }>(null);
  const [pinInput, setPinInput] = useState('');
  /** 分区折叠（原「我的」页同一套交互）：低频区默认收起 */
  const [foldAi, setFoldAi] = useState(false);
  const [foldPush, setFoldPush] = useState(false);

  useEffect(() => {
    if (!profile) return;
    // 先把值写进 state，再让 Input 在下一拍挂载 —— 初次渲染就带着最终值，
    // 不触发 value 变更，也就不会撞上 Taro 的 inputRef 竞态。
    setNickname(profile.nickname || '');
    const timer = setTimeout(() => setNicknameReady(true), 0);
    return () => clearTimeout(timer);
  }, [profile]);

  useEffect(() => {
    setCustom(loadCustom());
    setTtsPrefs(getTtsPrefs());
    // 从「我的」页搬入：这些是本机偏好，挂载即读（与原来进入「我的」页时同口径）
    setPersonalOn(getPersonalization());
    setMemory(readMemory());
    setBlocks(listBlockRules());
    setAppPrefs(readPrefs());
  }, []);

  const persistCustom = (patch: Partial<CustomSettings>) => {
    const next = { ...custom, ...patch };
    setCustom(next);
    try {
      Taro.setStorageSync(CUSTOM_SETTINGS_KEY, next);
    } catch (err) {
      console.error('[PrefsPage] persist custom failed:', err);
    }
  };

  const handleBlurNickname = async () => {
    const name = nickname.trim();
    if (!profile) return;
    if (name === profile.nickname) return;
    // 清空昵称不能静默 return —— 用户会以为「已保存为空」，实际什么也没发生。
    if (!name) {
      Taro.showToast({ title: t('mine.nicknameEmpty'), icon: 'none' });
      setNickname(profile.nickname);
      return;
    }
    // 公开面（昵称会出现在晨报/我的页）先过共享检查；block 时保留草稿让用户改，不静默丢。
    const ok = await guardUserText(name, 'nickname', lang, {
      keepLabel: lang === 'zh' ? '仍然使用' : 'Use anyway'
    });
    if (!ok) return;
    void saveSettings({ nickname: name });
  };

  // Picker mode='time' 的 onChange 事件：value 即 'HH:mm'（Taro 官方事件类型）
  const handleChangeTime = (e: CommonEvent<PickerTimeProps.ChangeEventDetail>) => {
    void saveSettings({ briefingTime: e.detail.value });
  };

  const handlePickRate = (rate: number) => {
    setTtsPrefs(saveTtsPrefs({ rate }));
  };

  const handlePickVoiceMode = (voiceMode: TtsVoiceMode) => {
    setTtsPrefs(saveTtsPrefs({ voiceMode }));
  };

  // 语速/音色改为「一行当前值 + 半屏选择」：首屏从 5 个平铺 chip 收到 2 个行入口
  const openRatePicker = async () => {
    try {
      const res = await Taro.showActionSheet({
        itemList: TTS_RATE_OPTIONS.map((opt) => t(TTS_RATE_LABEL[opt.id]))
      });
      const opt = TTS_RATE_OPTIONS[res.tapIndex];
      if (opt) handlePickRate(opt.rate);
    } catch {
      /* 用户取消，不处理 */
    }
  };

  const openVoicePicker = async () => {
    try {
      const res = await Taro.showActionSheet({
        itemList: TTS_VOICE_MODES.map((opt) => t(opt.labelKey))
      });
      const picked = TTS_VOICE_MODES[res.tapIndex];
      if (picked) handlePickVoiceMode(picked.id);
    } catch {
      /* 用户取消，不处理 */
    }
  };

  const cityCopy = CITY_TEXT[lang];
  /** 未设置时如实标注「默认」—— 别让用户以为定位成功过 */
  const cityLabel = city || cityCopy.defaultTag;

  const openCityEditor = () => {
    setCityDraft(city);
    setCityOpen(true);
  };

  /**
   * 保存天气城市。存的是 **Open-Meteo 回传的规范地名**，不是用户原文。
   * 先校验再落库 —— 「已保存」必须意味着「下游 geocode 一定能解析出这个城市」，
   * 否则用户会得到一条看起来成功、实际天气还是错的消息。
   */
  const handleSaveCity = async () => {
    if (cityChecking) return;
    const name = cityDraft.trim();
    if (!name) {
      Taro.showToast({ title: cityCopy.empty, icon: 'none' });
      return;
    }
    setCityChecking(true);
    let canonical: string | null = null;
    try {
      canonical = await resolveCityName(name);
    } catch (err) {
      console.error('[PrefsPage] resolveCity failed:', err);
      canonical = null;
    }
    setCityChecking(false);
    if (!canonical) {
      Taro.showToast({ title: cityCopy.notFound, icon: 'none', duration: 2400 });
      return;
    }
    try {
      Taro.setStorageSync('user-city', canonical);
    } catch (err) {
      // 写盘失败不能报成功：提示重试，并保持弹层打开（草稿还在）
      console.error('[PrefsPage] save city failed:', err);
      Taro.showToast({ title: cityCopy.saveFailed, icon: 'none' });
      return;
    }
    setCity(canonical);
    setCityOpen(false);
    Taro.showToast({ title: `${cityCopy.savedPrefix}：${canonical}`, icon: 'none', duration: 2200 });
  };

  /** 键盘快捷键面板由 App 持有（全局单例），本页只发一个打开请求 */
  const handleOpenHotkeys = () => requestHotkeyHelp();

  // ===== 数据保险箱（2026-10-31）：全量导出 / 导入（docs 评估 §7.2 F + 设置缺口②）=====
  // 键清单单一事实源 = cloudSync.SYNC_KEYS；读取/校验在 VaultImportModal（readVaultText），
  // 页面只做白名单过滤与写入
  // （结构/版本不对一律拒绝，绝不「尽量恢复」——这是唯一会覆盖用户数据的路径）。
  const [vaultImportOpen, setVaultImportOpen] = useState(false);
  /** 导入报告（2026-11-29 G14）：逐键说明「合并了 / 采用了 / 保留了 / 跳过了」 */
  const [vaultReport, setVaultReport] = useState<VaultImportReportItem[]>([]);

  const handleVaultExport = async () => {
    const entries: Record<string, unknown> = {};
    // 2026-12-02：键族成员（记账账本的按月分片）是**动态键**，不在 SYNC_KEYS 里 ⇒
    //   只遍历 SYNC_KEYS 会把整个账本漏出备份（用户以为备份了，换机后账没了）。
    for (const k of listSyncKeys()) {
      try {
        entries[k] = Taro.getStorageSync(k);
      } catch {
        entries[k] = null;
      }
    }
    // 旧版备份里的账本是单键 'ledgerEntries'：本机迁移后这个键通常已不存在，
    //   但**别处**的旧备份里可能有 ⇒ 导出时带上（值为空也无害）。
    if (entries[LEDGER_LEGACY_ENTRIES_KEY] === undefined) {
      try {
        entries[LEDGER_LEGACY_ENTRIES_KEY] = Taro.getStorageSync(LEDGER_LEGACY_ENTRIES_KEY);
      } catch {
        entries[LEDGER_LEGACY_ENTRIES_KEY] = null;
      }
    }
    const { payload, dropped } = collectVault(entries);
    const json = JSON.stringify(payload, null, 2);
    if (process.env.TARO_ENV === 'h5') {
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = buildVaultFilename();
      // 必须先挂到 DOM 再 click（与记账导出同款，游离节点个别浏览器不触发下载）
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } else {
      await Taro.setClipboardData({ data: json });
    }
    if (dropped.length) {
      Taro.showToast({ title: t('prefs.vaultDropped').replace('{n}', String(dropped.length)), icon: 'none', duration: 2400 });
    }
  };

  /**
   * 写入已校验的备份（校验/读取已在 VaultImportModal 完成）。
   * 返回 { ok:false } 时弹层保持打开并显示原因 —— 写盘失败不许报成功。
   */
  const handleVaultImport = async (payload: VaultPayload): Promise<{ ok: boolean; message?: string }> => {
    /* 缺陷 X4：只写白名单（SYNC_KEYS）。备份是唯一会覆盖用户数据的入口，
       手工编辑过的 JSON 不得借此写入 `cloud-sync-owner` / `cloud-sync-meta` /
       合规同意 / 订阅缓存等业务外键。跳过多少条必须如实告诉用户。 */
    /* 2026-12-02（按月分片）：白名单不再只有 SYNC_KEYS —— 还要放行
       ① 旧版备份里的账本单键（导入后由数据层迁移成分片）；
       ② 备份里自带的**分片键**（动态键，本机可能还没有 ⇒ 不能只按本机现有键放行）。 */
    const { accepted, skipped } = pickVaultKeys(payload.keys, [
      ...SYNC_KEYS,
      // 旧版备份的账本单键：导入后由数据层一次性迁移成分片 ✓
      LEDGER_LEGACY_ENTRIES_KEY,
      // 备份里自带的分片键（动态键，本机可能还没有 ⇒ 不能只按本机现有键放行）
      ...filterSyncFamilyKeys(Object.keys(payload.keys || {}))
    ]);
    if (Object.keys(accepted).length === 0) {
      const msg = t('prefs.vaultImportNothing').replace('{m}', String(skipped.length));
      Taro.showToast({ title: msg, icon: 'none', duration: 2600 });
      return { ok: false, message: msg };
    }
    /* C01：导入是绕过表单校验的写入点。先过共享内容检查，再进合并计划；
       被剔除的条目逐条并入下面的导入报告，不静默丢。 */
    const screened = screenVaultContent(accepted);
    const acceptedClean = screened.values;
    if (Object.keys(acceptedClean).length === 0) {
      const nothingMsg = t('prefs.vaultImportNothing').replace(
        '{m}',
        String(skipped.length + screened.dropped.length)
      );
      setVaultReport(
        screened.dropped.map((d) => ({ key: d.key, action: 'skipped' as const, detail: d.detail }))
      );
      setVaultImportOpen(false);
      Taro.showToast({
        title: nothingMsg,
        icon: 'none',
        duration: 2600
      });
      return { ok: false, message: nothingMsg };
    }
    /* 2026-11-29（G14）：**不再整键覆盖**。
       改前：`for (const k of keys) Taro.setStorageSync(k, accepted[k])`
       —— 导入一份**旧备份**会把本机该键整体替换成旧值（本机较新的数据直接没了），
       且与云端可能不一致。
       改后：按键类型分派（语义抄 Bitwarden 的 ImportResult：能导的都导了 + 逐条回报）：
         · 集合型键（记账/收藏/日程/学习/题库）→ 条目级合并，两端条目都保留；
         · 对象型键 → 深度合并，叶子取新；
         · 标量/设置型键 → 「本机有更新则不覆盖；本机自上次同步以来未动过才采用备份值」。
       条目级冲突（两端同一条内容不同且判不出新旧）→ 进**现有**的 SyncConflict 队列，
       由「我的」页的 SyncConflictHint 裁决（不另造一套弹窗）。 */
    const locals: Record<string, unknown> = {};
    for (const k of Object.keys(accepted)) {
      try {
        locals[k] = Taro.getStorageSync(k);
      } catch {
        locals[k] = undefined;
      }
    }
    const plan = planVaultImport({
      backup: acceptedClean,
      locals,
      untouched: (key) => isKeyUnchangedSinceSync(key),
      // 2026-12-02：分片键（ledgerEntries#2026-12）要按**基键**的规则做条目级合并 ——
      //   否则导入一次备份就把本机该月的账目**整键覆盖**掉（= 丢账）。
      specs: { ...SYNC_MERGE_SPECS, ...mergeSpecsForKeys(Object.keys(accepted)) }
    });
    // 逐键写入并**真实计数**：失败不许计进「已恢复」，也不许仍报整单成功
    const written: string[] = [];
    const failed: string[] = [];
    for (const k of Object.keys(plan.values)) {
      try {
        Taro.setStorageSync(k, plan.values[k]);
        written.push(k);
      } catch (err) {
        failed.push(k);
        console.error('[PrefsPage] vault import write failed:', k, err);
      }
    }
    // 冲突进同一个队列（复用 SyncConflictHint 的 UI 机制）
    if (plan.conflicts.length > 0) {
      const now = Date.now();
      reportSyncConflicts(
        plan.conflicts.map((c) => ({
          key: c.key,
          itemId: c.itemId,
          remoteTs: now,
          remoteValue: c.remote,
          localTs: now,
          localValue: c.local,
          at: now
        }))
      );
    }
    // 逐键报告（含白名单外被跳过的键 —— 跳过多少必须如实告诉用户）
    const report: VaultImportReportItem[] = plan.report.slice();
    for (const d of screened.dropped) {
      report.push({ key: d.key, action: 'skipped', detail: d.detail });
    }
    if (skipped.length > 0) {
      report.push({ key: '—', action: 'skipped', detail: `跳过 ${skipped.length} 个不在白名单的键` });
    }
    if (failed.length > 0) {
      report.push({
        key: '—',
        action: 'failed',
        detail: `写入失败 ${failed.length} 项：${failed.slice(0, 3).join(' / ')}${failed.length > 3 ? ' …' : ''}`
      });
    }
    setVaultReport(report);
    // 写盘失败：弹层保持打开、不报「已恢复」——用户可以重试或先导出排查
    if (failed.length > 0) {
      const msg = t('prefs.vaultImportWriteFailed')
        .replace('{n}', String(written.length))
        .replace('{m}', String(failed.length));
      Taro.showToast({ title: msg, icon: 'none', duration: 3200 });
      return { ok: false, message: msg };
    }
    setVaultImportOpen(false);
    if (plan.conflicts.length > 0) {
      // 有冲突要用户裁决：明确告诉用户去哪裁决，不能只报「导入成功」
      Taro.showToast({
        title: `${t('syncConflict.title')}（${plan.conflicts.length}）`,
        icon: 'none',
        duration: 3000
      });
      return { ok: true };
    }
    Taro.showToast({
      title: skipped.length
        ? t('prefs.vaultImportOkSkipped').replace('{n}', String(written.length)).replace('{m}', String(skipped.length))
        : t('prefs.vaultImportOk').replace('{n}', String(written.length)),
      icon: skipped.length ? 'none' : 'success',
      duration: skipped.length ? 2800 : 2200
    });
    return { ok: true };
  };

  // ===== 资讯来源开关（2026-11-02，产品评估 §P0-2）=====
  // 源清单来自热点载荷的 sources 元信息（与服务端同一份，不另维护一份写死的列表）
  const [hotSources, setHotSources] = useState<{ name: string; count: number }[]>([]);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [disabledSources, setDisabledSources] = useState<string[]>(() => readDisabledSources());
  useEffect(() => {
    let cancelled = false;
    // 2026-11-03（J9）：热点页筛选条的「来源 ⚙」带 ?focus=sources 进来时，直接展开来源面板。
    if (Taro.getCurrentInstance()?.router?.params?.focus === 'sources') setSourcesOpen(true);
    getHotspotPayload()
      .then((p) => {
        if (cancelled || !p) return;
        setHotSources((p.sources || []).filter((s) => s && s.name).map((s) => ({ name: s.name, count: s.count || 0 })));
      })
      .catch((err) => console.warn('[prefs] load hotspot sources failed:', err));
    return () => {
      cancelled = true;
    };
  }, []);
  const handleToggleSource = (name: string, enabled: boolean) => {
    const res = setSourceEnabled(name, enabled, hotSources.map((s) => s.name));
    if (!res.ok) {
      Taro.showToast({ title: t('prefs.sourcesMin'), icon: 'none' });
      return;
    }
    setDisabledSources(readDisabledSources());
    // 缓存里存的是「已过滤」结果，改完必须清一次，否则 5 分钟内仍是旧列表
    resetHotspotCache();
  };

  // ===== 追踪关键词（2026-10-31，产品评估 §7.2 E）：命中进晨报「追踪」区 =====
  const [watchWords, setWatchWords] = useState<string[]>(() => readWatchKeywords());
  const [watchOpen, setWatchOpen] = useState(false);
  const [watchDraft, setWatchDraft] = useState('');

  const handleWatchSave = async (raw: string) => {
    const words = saveWatchKeywords(raw);
    setWatchWords(words);
    setWatchOpen(false);
    Taro.showToast({
      title: words.length ? t('prefs.watchSaved').replace('{n}', String(words.length)) : t('prefs.watchCleared'),
      icon: 'success',
      duration: 2000,
    });
  };

  /* ==================================================================== */
  /* 2026-12-10 从「我的」页搬入：AI 个性化 / 外观 / 推送 / 未成年人模式    */
  /* 逻辑逐字搬移（读写时机、键名、默认值、开关语义不变），只改了所在文件。 */
  /* ==================================================================== */

  /** 偏好标签：最多 5 个是产品口径，超了要说出来（静默丢弃会让人以为选上了） */
  const handleTogglePref = (tag: string) => {
    if (prefs.includes(tag)) {
      const next = prefs.filter((p) => p !== tag);
      setPrefs(next);
      void saveSettings({ preferences: next });
      return;
    }
    if (prefs.length >= 5) {
      Taro.showToast({ title: t('mine.prefMax'), icon: 'none' });
      return;
    }
    const next = [...prefs, tag];
    setPrefs(next);
    void saveSettings({ preferences: next });
  };

  const handleReplyStyle = (e: CommonEvent<PickerSelectorProps.ChangeEventDetail>) => {
    const idx = Number(e.detail.value);
    persistCustom({ replyStyle: REPLY_STYLES[idx] || '均衡' });
  };

  const memorySummary = useMemo(() => t('mine.memoryCount', { n: memory.items.length }), [memory, t]);

  /** P1-E 记忆溯源次行文案：chat 来源显示「时间 · 来自「短语」」，seed 显示「时间 · 初始化内置」，旧数据缺字段兜底「—」 */
  const memoryItemMeta = (item: MemoryItem): string => {
    const date = item.createdAt ? fromNow(item.createdAt) : '';
    const snippet = item.sourceSnippet ? item.sourceSnippet : '';
    if (!date && !snippet) return '—';
    if (item.source === 'seed' || !snippet) {
      return t('mine.memoryMetaSeed', { date: date || '—' });
    }
    return t('mine.memoryMetaChat', { date, snippet });
  };

  /* ---------------- C-03 个性化推荐开关 ---------------- */
  const handleTogglePersonal = (on: boolean) => {
    setPersonalOn(on);
    setPersonalization(on);
    if (!on) {
      Taro.showToast({ title: t('library.personalOffToast'), icon: 'none' });
    }
  };

  /* ---------------- M-01 / M-02 记忆管理三入口 ---------------- */
  const handleToggleMemory = (on: boolean) => {
    setMemoryEnabled(on);
    setMemory(readMemory());
  };

  /** ① 逐条删除（二次确认） */
  const handleDeleteMemoryItem = (item: MemoryItem) => {
    Taro.showModal({
      title: t('mine.memoryDeleteTitle'),
      content: t('mine.memoryDeleteBody', { text: truncateSummary(item.content) }),
      cancelText: t('cancel'),
      confirmText: t('mine.memoryItemDelete'),
      confirmColor: DANGER_COLOR,
      success: (res) => {
        if (!res.confirm) return;
        deleteMemory(item.id);
        setMemory(readMemory());
      }
    });
  };

  /** ② 清空全部记忆（二次确认，明示条数与不可恢复） */
  const handleClearMemory = () => {
    Taro.showModal({
      title: t('mine.memoryClearTitle'),
      content: t('mine.memoryClearBody', { n: memory.items.length }),
      cancelText: t('cancel'),
      confirmText: t('mine.memoryClearConfirm'),
      confirmColor: DANGER_COLOR,
      success: (res) => {
        if (!res.confirm) return;
        clearMemory();
        setMemory(readMemory());
      }
    });
  };

  /* ---------------- N-03 资讯偏好（屏蔽清单管理） ---------------- */
  const handleRestoreBlock = (rule: BlockRule) => {
    setBlocks(restoreBlockRule(rule.id));
  };

  const handleClearBlocks = () => {
    Taro.showModal({
      title: t('library.blockClear'),
      content: t('library.blockClearConfirm'),
      cancelText: t('cancel'),
      confirmText: t('library.blockClear'),
      confirmColor: DANGER_COLOR,
      success: (res) => {
        if (!res.confirm) return;
        clearBlockRules();
        setBlocks(listBlockRules());
      }
    });
  };

  /* ---------------- 偏好云上报（仅 weapp；失败静默，不影响本机写入） ---------------- */
  const prefsReportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (prefsReportTimerRef.current) clearTimeout(prefsReportTimerRef.current);
    },
    []
  );
  /** 设置变更后的 1s 防抖上报：连续切换只上报最后一次 */
  const queuePrefsReport = (next: UserPrefs) => {
    if (!isWeapp) return;
    if (prefsReportTimerRef.current) clearTimeout(prefsReportTimerRef.current);
    prefsReportTimerRef.current = setTimeout(() => {
      prefsReportTimerRef.current = null;
      // apiSavePrefs 内部已 catch 返回 false，此处再兜一层确保不外抛
      apiSavePrefs(next).catch(() => {});
    }, 1000);
  };
  /** 统一偏好提交入口：本机落盘 + 触发防抖云上报 */
  const commitPrefs = (patch: Partial<UserPrefs>): UserPrefs => {
    const next = updatePrefs(patch);
    setAppPrefs(next);
    queuePrefsReport(next);
    return next;
  };
  // 进入设置页时拉云端偏好合并（仅 weapp，页面首载一次）。
  // 合并取舍：UserPrefs 没有可靠的「更新时间」字段可判本地/云端谁更新（云端 updatedAt 与本机时钟不可比），
  // 二选一采用「云端存在即覆盖本地」——云端值是本端最后一次成功上报的快照，单设备场景与本地一致；
  // 换机/重装场景以云端为准可让偏好跟随账号，代价是本机清数据后的新改动可能被云端旧值盖回。
  useEffect(() => {
    if (!isWeapp) return;
    apiGetPrefs()
      .then((cloudPrefs) => {
        if (!cloudPrefs) return;
        setAppPrefs(updatePrefs(cloudPrefs));
      })
      .catch(() => {
        /* 静默：apiGetPrefs 内部已吞异常并记录、失败返回 null（services/cloud.ts:240），
           拉不到云端偏好就沿用本地值，属预期降级，不打扰用户 */
      });
  }, []);

  // 偏好变化后重算免打扰状态，辅助说明用
  useEffect(() => {
    setDndActive(isInDnd());
  }, [appPrefs]);

  /* ---------------- L2 AI 精选开关（与资讯页共享 mb-prefs，实时生效） ---------------- */
  const handleToggleAiFilter = (on: boolean) => {
    commitPrefs({ aiFilterEnabled: on });
  };

  /* ---------------- X3 推送偏好 ---------------- */
  const handlePickPushFreq = (freq: PushFreq) => {
    commitPrefs({ pushFreq: freq });
  };

  const handlePickDndStart = (e: CommonEvent<PickerTimeProps.ChangeEventDetail>) => {
    commitPrefs({ dndStart: e.detail.value });
  };

  const handlePickDndEnd = (e: CommonEvent<PickerTimeProps.ChangeEventDetail>) => {
    commitPrefs({ dndEnd: e.detail.value });
  };

  const handleToggleModule = (key: (typeof PUSH_MODULES)[number], on: boolean) => {
    commitPrefs({ modules: { ...appPrefs.modules, [key]: on } });
  };

  /* ---------------- X11 未成年人模式（家长控制，辅助性质非安全凭据） ---------------- */
  const closePinOverlay = () => {
    setPinOverlay(null);
    setPinInput('');
  };

  /** 开启：未设密码先走设置弹层（弹层内数字键盘 Input）；已设密码直接开启。关闭：必须先校验密码 */
  const handleToggleMinorMode = (on: boolean) => {
    if (on) {
      if (appPrefs.parentPin) {
        commitPrefs({ minorMode: true });
      } else {
        setPinInput('');
        setPinOverlay({ mode: 'set' });
      }
    } else {
      setPinInput('');
      setPinOverlay({ mode: 'verify' });
    }
  };

  const handlePinSubmit = () => {
    const overlay = pinOverlay;
    if (!overlay) return;
    const pin = pinInput.trim();
    if (!/^\d{4}$/.test(pin)) {
      Taro.showToast({ title: t('mine.need4Digit'), icon: 'none' });
      return;
    }
    if (overlay.mode === 'set') {
      // parentPin 仅用于家长控制的辅助校验，非安全凭据（本机存储可被清除）
      commitPrefs({ parentPin: pin, minorMode: true });
      Taro.showToast({ title: t('settings.parentPinSet'), icon: 'success' });
      closePinOverlay();
    } else {
      if (pin !== appPrefs.parentPin) {
        Taro.showToast({ title: t('mine.pinWrong'), icon: 'none' });
        setPinInput('');
        return;
      }
      commitPrefs({ minorMode: false });
      Taro.showToast({ title: t('mine.minorExited'), icon: 'none' });
      closePinOverlay();
    }
  };

  /** 密码遗忘：重置入口，双重确认并诚实提示控制为辅助性质 */
  const handleResetParentPin = () => {
    Taro.showModal({
      title: t('settings.pinReset'),
      content: t('settings.pinResetConfirm'),
      cancelText: t('cancel'),
      confirmText: t('mine.continue'),
      confirmColor: DANGER_COLOR,
      success: (res) => {
        if (!res.confirm) return;
        Taro.showModal({
          title: t('mine.pinResetAgain'),
          content: t('mine.pinResetBody'),
          cancelText: t('cancel'),
          confirmText: t('mine.pinResetConfirm'),
          confirmColor: DANGER_COLOR,
          success: (res2) => {
            if (!res2.confirm) return;
            commitPrefs({ parentPin: '', minorMode: false });
            Taro.showToast({ title: t('mine.pinReset'), icon: 'none' });
          }
        });
      }
    });
  };

  const renderRow = (label: string, valueNode: React.ReactNode, onClick?: () => void) => (
    <View className={styles.row} onClick={onClick}>
      <Text className={styles.rowLabel}>{label}</Text>
      <View className={styles.rowValue}>{valueNode}</View>
    </View>
  );

  /* ================================================================== */
  /* 弹层：Esc 关闭 + 背景滚动锁（2026-11-29）                          */
  /* ================================================================== */
  /**
   * Esc 关掉城市编辑半屏（改前行为：本页 docMask **只接了背景点击**，
   * 按 Esc 毫无反应）。PromptModal 由组件自己处理 Esc。
   * 2026-12-10：家长密码弹层随未成年人模式一起搬入，同样接 Esc（层栈只让最上层响应）。
   */
  useEscapeKey(() => setCityOpen(false), cityOpen);
  useEscapeKey(closePinOverlay, pinOverlay !== null);

  /**
   * 弹层打开时锁住背景滚动（改前行为：弹层开着时遮罩下的页面仍能被滚轮滚走）。
   */
  const anyDialogOpen = cityOpen || pinOverlay !== null;
  useEffect(() => {
    if (!anyDialogOpen) return;
    return lockBackgroundScroll();
  }, [anyDialogOpen]);

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <SubPageHeader />
      <View className={styles.card}>
        <Text className={styles.cardTitle}>{t('mine.settingGeneral')}</Text>
        {/* 周报与晨报存档入口（2026-10-31，产品评估 §7.2 A/B）：个人数据视图，v1 先挂在设置页，
            IA 是否独立成「我的」入口留给下一轮（我的页高度已顶满，别硬塞）。 */}
        {renderRow(
          t('prefs.reportEntry'),
          <>
            <Text className={styles.valueHint}>{t('prefs.reportEntryDesc')}</Text>
            <Text className={styles.arrow}>›</Text>
          </>,
          () => void Taro.navigateTo({ url: '/pages/report/index' })
        )}
        {renderRow(
          t('mine.nickname'),
          nicknameReady ? (
            <Input
              className={styles.input}
              value={nickname}
              maxlength={12}
              placeholder={t('mine.nicknamePlaceholder')}
              onInput={(e) => setNickname(e.detail.value)}
              onBlur={handleBlurNickname}
            />
          ) : (
            <Text className={styles.valueText}>{nickname || '—'}</Text>
          )
        )}
        {isWeapp ? (
          <Picker mode='time' value={profile?.briefingTime || '07:30'} onChange={handleChangeTime}>
            {renderRow(
              t('mine.briefingTime'),
              <>
                <Text className={styles.valueText}>{profile?.briefingTime || '07:30'}</Text>
                <Text className={styles.arrow}>›</Text>
              </>
            )}
          </Picker>
        ) : (
          // H5 没有定时推送，时间选择器同样是死控件：整行不显示，避免设置一个不会生效的时间。
          null
        )}
        {renderRow(
          t('mine.briefingRemind'),
          isWeapp ? (
            <Switch
              checked={custom.morningReminderEnabled}
              color={theme.color}
              onChange={(e) => persistCustom({ morningReminderEnabled: e.detail.value })}
            />
          ) : (
            // 2026-12-01 审查 P0：H5 没有定时推送（无 Service Worker / 无服务端 web push），
            // 这个开关此前默认为「开」，用户开了也永远收不到提醒 —— 假开关。
            // 网页版如实显示「暂不支持」，需要提醒的引导去小程序。
            <Text className={styles.valueText}>{t('prefs.remindH5')}</Text>
          )
        )}
        {!isWeapp ? <Text className={styles.platformHint}>{t('prefs.remindH5Hint')}</Text> : null}
        {/* 追踪关键词：命中进晨报「追踪」区；存 intel-watchlist（与自选股 watchlist 是两码事） */}
        {renderRow(
          t('prefs.watchTitle'),
          <>
            <Text className={styles.valueText}>
              {watchWords.length ? t('prefs.watchCount').replace('{n}', String(watchWords.length)) : t('prefs.watchOff')}
            </Text>
            <Text className={styles.arrow}>›</Text>
          </>,
          () => {
            setWatchDraft(watchWords.join('，'));
            setWatchOpen(true);
          }
        )}
        {/* 资讯来源（2026-11-02）：关掉的源整条不进列表。
            过滤在 services/cloud 的载荷出口一处收口，这里只负责改偏好 + 清缓存。 */}
        {renderRow(
          t('prefs.sourcesTitle'),
          <>
            <Text className={styles.valueText}>
              {disabledSources.length
                ? t('prefs.sourcesOff').replace('{n}', String(disabledSources.length))
                : t('prefs.sourcesAll')}
            </Text>
            <Text className={styles.arrow}>{sourcesOpen ? '⌄' : '›'}</Text>
          </>,
          () => setSourcesOpen((v) => !v)
        )}
        {sourcesOpen
          ? hotSources.map((s) => (
              <View key={s.name} className={styles.row}>
                <Text className={styles.rowLabel}>{s.name}</Text>
                <Text className={styles.valueText}>{t('prefs.sourcesCount').replace('{n}', String(s.count))}</Text>
                <Switch
                  checked={!disabledSources.includes(s.name)}
                  color={theme.color}
                  onChange={(e) => handleToggleSource(s.name, e.detail.value)}
                />
              </View>
            ))
          : null}
        {/* 天气城市：手动兜底，拒绝定位不再等于「永远是北京」。
            文案复用既有的 sync.key.user-city（'所在城市' / 'City'），不新增 i18n 键。 */}
        {renderRow(
          t('sync.key.user-city'),
          <>
            <Text className={styles.valueText}>{cityLabel}</Text>
            <Text className={styles.arrow}>›</Text>
          </>,
          openCityEditor
        )}
        {/* V-05 语速 / V-07 音色：各收成一行当前值，点开半屏选择 */}
        {renderRow(
          t('tts.rateLabel'),
          <>
            <Text className={styles.valueText}>
              {t(TTS_RATE_LABEL[TTS_RATE_OPTIONS.find((opt) => opt.rate === ttsPrefs.rate)?.id ?? 'standard'])}
            </Text>
            <Text className={styles.arrow}>›</Text>
          </>,
          () => void openRatePicker()
        )}
        {renderRow(
          t('tts.voiceLabel'),
          <>
            <Text className={styles.valueText}>
              {t(
                TTS_VOICE_MODES.find((opt) => opt.id === ttsPrefs.voiceMode)?.labelKey ?? 'tts.voiceAuto'
              )}
            </Text>
            <Text className={styles.arrow}>›</Text>
          </>,
          () => void openVoicePicker()
        )}
        {/* 微信端同声传译插件无 rate/pitch 参数（PRD Q2 已知限制），显式标注 */}
        {isWeapp ? <Text className={styles.platformHint}>{t('perm.platformUnsupported')}</Text> : null}
      </View>

      {/* ===== AI 个性化与外观（2026-12-10 从「我的」页搬入）=====
          原「我的」页里它是折叠区第一块；搬到这里后仍是折叠区（低频调整），
          JSX 与默认收起状态原样保留 —— 用户看到的交互不变，只是位置变了。 */}
      <View className={styles.foldHeadCard} onClick={() => setFoldAi(!foldAi)}>
        <Text className={styles.foldIcon}>🤖</Text>
        <Text className={styles.foldTitle}>{t('mine.settingAi')}</Text>
        <Text className={styles.foldCaret}>{foldAi ? '▾' : '›'}</Text>
      </View>
      {foldAi ? (
        <>
      <View className={styles.card}>
        <Text className={styles.cardTitle}>{t('mine.settingAi')}</Text>
        <View className={styles.row}>
          <Text className={styles.rowLabel}>{t('mine.prefTags')}</Text>
          <Text className={styles.valueHint}>{t('mine.prefMax')}</Text>
        </View>
        <View className={styles.tagList}>
          {PREF_TAGS.map((tag) => (
            <View
              key={tag}
              className={classnames(styles.tag, prefs.includes(tag) && styles.tagActive)}
              onClick={() => handleTogglePref(tag)}
            >
              <Text className={classnames(styles.tagText, prefs.includes(tag) && styles.tagTextActive)}>
                {t(PREF_TAG_LABEL[tag] || '')}
              </Text>
            </View>
          ))}
        </View>
        <Picker
          mode='selector'
          range={REPLY_STYLES.map((s) => t(REPLY_STYLE_LABEL[s]))}
          value={REPLY_STYLES.indexOf(custom.replyStyle)}
          onChange={handleReplyStyle}
        >
          {renderRow(
            t('mine.replyStyle'),
            <>
              <Text className={styles.valueText}>{t(REPLY_STYLE_LABEL[custom.replyStyle] || '')}</Text>
              <Text className={styles.arrow}>›</Text>
            </>
          )}
        </Picker>

        {/* ===== M-01 / M-02 记忆管理三入口 ===== */}
        <View className={styles.memoryBlock}>
          <View className={styles.row}>
            <Text className={styles.rowLabel}>{t('mine.aiMemory')}</Text>
            <Text className={styles.valueText}>{memorySummary}</Text>
          </View>
          {/* M-01 说明条：常驻，明示「开关 ≠ 删除」 */}
          <View className={styles.noticeBar}>
            <Text className={styles.noticeBarText}>{t('mine.memoryNotice')}</Text>
          </View>
          {/* ③ 全局开关：关闭后 AI 不再读写，已有条目保留 */}
          <View className={styles.row}>
            <View className={styles.rowMain}>
              <Text className={styles.rowLabel}>{t('mine.memorySwitch')}</Text>
              <Text className={styles.valueHint}>{t('mine.memorySwitchHint')}</Text>
            </View>
            <Switch
              checked={memory.enabled}
              color={theme.color}
              onChange={(e) => handleToggleMemory(e.detail.value)}
            />
          </View>
          {/* ① 逐条删除：每条右侧红色文字按钮（与开关间距 ≥12px，见 scss .memoryList） */}
          {memory.items.length > 0 ? (
            <View className={styles.memoryList}>
              {memory.items.map((item) => (
                <View className={styles.memoryItem} key={item.id}>
                  <View className={styles.memoryMain}>
                    <Text className={styles.memoryText}>{item.content}</Text>
                    {/* P1-E 溯源次行：时间 + 来源短语；旧数据缺字段时兜底「—」 */}
                    <Text className={styles.memoryMeta}>
                      {memoryItemMeta(item)}
                    </Text>
                  </View>
                  <Text className={styles.memoryDelete} onClick={() => handleDeleteMemoryItem(item)}>
                    {t('mine.memoryItemDelete')}
                  </Text>
                </View>
              ))}
            </View>
          ) : (
            <Text className={styles.memoryEmpty}>{t('mine.memoryEmpty')}</Text>
          )}
          {/* ② 清空全部记忆 */}
          <View className={styles.memoryActions}>
            <Text className={styles.dangerText} onClick={handleClearMemory}>
              {t('mine.memoryClearTitle')}
            </Text>
          </View>
          {/* L4 记忆隐私声明：合规要求逐字展示键值，纯声明不可交互 */}
          <Text className={styles.memoryPrivacy}>
            {process.env.TARO_ENV === 'weapp' ? t('settings.memoryPrivacyWeapp') : t('settings.memoryPrivacy')}
          </Text>
        </View>
        {renderRow(
          t('mine.hotNews'),
          <Switch
            checked={custom.newsEnabled}
            color={theme.color}
            onChange={(e) => persistCustom({ newsEnabled: e.detail.value })}
          />
        )}
        {/* C-03 个性化推荐开关（与热点页右上角入口共享 mb_personalization） */}
        <View className={styles.row}>
          <View className={styles.rowMain}>
            <Text className={styles.rowLabel}>{t('mine.personalLabel')}</Text>
            <Text className={styles.valueHint}>{t('mine.personalHint')}</Text>
          </View>
          <Switch checked={personalOn} color={theme.color} onChange={(e) => handleTogglePersonal(e.detail.value)} />
        </View>
        {/* L2 AI 精选开关：与资讯页共享 mb-prefs，变更即时落盘实时生效 */}
        <View className={styles.row}>
          <View className={styles.rowMain}>
            <Text className={styles.rowLabel}>{t('settings.aiFilter')}</Text>
            <Text className={styles.valueHint}>{t('settings.aiFilterDesc')}</Text>
          </View>
          <Switch
            checked={appPrefs.aiFilterEnabled}
            color={theme.color}
            onChange={(e) => handleToggleAiFilter(e.detail.value)}
          />
        </View>
        {/* N-03 资讯偏好：已屏蔽的来源 / 标签，逐条可恢复 */}
        <View className={styles.subSection}>
          <Text className={styles.subSectionTitle}>{t('library.blockSection')}</Text>
          {blocks.map((rule) => (
            <View className={styles.blockItem} key={rule.id}>
              <Text className={styles.blockDim}>{t(BLOCK_DIMENSION_LABEL[rule.dimension])}</Text>
              <Text className={styles.blockValue}>{rule.value}</Text>
              <Text className={styles.linkText} onClick={() => handleRestoreBlock(rule)}>
                {t('library.blockRestore')}
              </Text>
            </View>
          ))}
          {/* 空态：屏蔽清单为空时给出占位文案，避免整块空白被误认为加载失败 */}
          {blocks.length === 0 ? (
            <Text className={styles.valueHint}>{t('mine.blockEmpty')}</Text>
          ) : null}
          {blocks.length > 0 ? (
            <View className={styles.memoryActions}>
              <Text className={styles.dangerText} onClick={handleClearBlocks}>
                {t('library.blockClear')}
              </Text>
            </View>
          ) : null}
        </View>
      </View>

        </>
      ) : null}

      {/* 外观（2026-12-10 从「我的」页搬入）：主题色 / 显示模式 / 界面大小 / 语言。
          原页面是常开卡片（不是折叠区），这里保持常开 —— 外观改动即时可见，不需要二次展开。 */}
      <View className={styles.card}>
        <Text className={styles.cardTitle}>{t('mine.settingAppearance')}</Text>
        <View className={styles.row}>
          <Text className={styles.rowLabel}>{t('mine.uiColor')}</Text>
          <View className={styles.swatchList}>
            {THEME_PRESETS.map((preset) => (
              <View
                key={preset.id}
                className={classnames(styles.swatch, theme.id === preset.id && styles.swatchActive)}
                style={{ background: preset.color }}
                onClick={() => setTheme(preset.id)}
                {...pressableProps(`${t('mine.uiColor')}：${preset.name}`)}
              >
                {theme.id === preset.id ? <Text className={styles.swatchCheck}>✓</Text> : null}
              </View>
            ))}
          </View>
        </View>
        {/* 显示模式：跟随系统 / 浅色 / 深色（默认跟随系统） */}
        <View className={styles.row}>
          <Text className={styles.rowLabel}>{lang === 'en' ? 'Appearance mode' : '显示模式'}</Text>
          <View className={styles.scaleList}>
            {THEME_MODES.map((item) => (
              <View
                key={item.id}
                className={classnames(styles.scaleChip, mode === item.id && styles.scaleChipActive)}
                onClick={() => setMode(item.id)}
              >
                <Text className={classnames(styles.scaleText, mode === item.id && styles.scaleTextActive)}>
                  {lang === 'en' ? item.en : item.zh}
                </Text>
              </View>
            ))}
          </View>
        </View>
        {/* 界面大小：H5 端通过 --ui-scale 调节 rem 基准，即时生效（weapp 端 rpx 字号暂不支持全局缩放） */}
        {isH5 ? (
          <View className={styles.row}>
            <Text className={styles.rowLabel}>{t('mine.uiSize')}</Text>
            <View className={styles.scaleList}>
              {UI_SCALE_PRESETS.map((p) => (
                <View
                  key={p.id}
                  className={classnames(styles.scaleChip, scaleId === p.id && styles.scaleChipActive)}
                  onClick={() => setScale(p.id)}
                >
                  <Text className={classnames(styles.scaleText, scaleId === p.id && styles.scaleTextActive)}>
                    {t(UI_SCALE_LABEL[p.id])}
                  </Text>
                </View>
              ))}
            </View>
          </View>
        ) : null}
        {/* 语言切换：中 / EN，全局即时生效 */}
        <View className={styles.row}>
          <Text className={styles.rowLabel}>{t('mine.uiLang')}</Text>
          <View className={styles.scaleList}>
            {LANG_OPTIONS.map((opt) => (
              <View
                key={opt.id}
                className={classnames(styles.scaleChip, lang === opt.id && styles.scaleChipActive)}
                onClick={() => setLang(opt.id)}
              >
                <Text className={classnames(styles.scaleText, lang === opt.id && styles.scaleTextActive)}>
                  {opt.label}
                </Text>
              </View>
            ))}
          </View>
        </View>
      </View>

      {/* ===== 推送偏好（2026-12-10 从「我的」页搬入）：折叠区，默认收起 ===== */}
      <View className={styles.foldHeadCard} onClick={() => setFoldPush(!foldPush)}>
        <Text className={styles.foldIcon}>🔔</Text>
        <Text className={styles.foldTitle}>{t('settings.push')}</Text>
        <Text className={styles.foldCaret}>{foldPush ? '▾' : '›'}</Text>
      </View>
      {foldPush ? (
        <>
      {/* ===== 竞品分析 X3 / X6：推送偏好（数量三档 / 免打扰 / 模块开关 / 周末设置） ===== */}
      <View className={styles.card}>
        <Text className={styles.cardTitle}>{t('settings.push')}</Text>
        {/* 2026-10-26 诚实性：本卡片全部偏好（数量三档/免打扰/模块开关/周末免打扰）都作用于
            **消息推送**，而当前版本没有推送通道（订阅消息模板 id 仍是占位、模板未申请）。
            不标注会让人以为「设置了免打扰就真不会被吵」——实际这些开关暂不产生任何行为。
            推送落地后删掉这一行即可（连带门禁断言一起删）。 */}
        <Text className={styles.pushNote}>{t('settings.pushNote')}</Text>
        {/* ① 推送数量三档 */}
        <View className={styles.row}>
          <Text className={styles.rowLabel}>{t('settings.pushFreq')}</Text>
          <View className={styles.scaleList}>
            {PUSH_FREQ_OPTIONS.map((opt) => (
              <View
                key={opt.id}
                className={classnames(styles.scaleChip, appPrefs.pushFreq === opt.id && styles.scaleChipActive)}
                onClick={() => handlePickPushFreq(opt.id)}
              >
                <Text
                  className={classnames(styles.scaleText, appPrefs.pushFreq === opt.id && styles.scaleTextActive)}
                >
                  {t(opt.labelKey)}
                </Text>
              </View>
            ))}
          </View>
        </View>
        {/* ② 免打扰时段：起 / 止两个 time picker（跨零点由 isInDnd 处理） */}
        <View className={styles.row}>
          <View className={styles.rowMain}>
            <Text className={styles.rowLabel}>{t('settings.dnd')}</Text>
            {dndActive ? <Text className={styles.valueHint}>{t('settings.dndActive')}</Text> : null}
          </View>
          <View className={styles.scaleList}>
            <Picker mode='time' value={appPrefs.dndStart} onChange={handlePickDndStart}>
              <View className={styles.scaleChip}>
                <Text className={styles.scaleText}>{appPrefs.dndStart}</Text>
              </View>
            </Picker>
            <Text className={styles.dndSep}>–</Text>
            <Picker mode='time' value={appPrefs.dndEnd} onChange={handlePickDndEnd}>
              <View className={styles.scaleChip}>
                <Text className={styles.scaleText}>{appPrefs.dndEnd}</Text>
              </View>
            </Picker>
          </View>
        </View>
        {/* ③ 四个模块开关 */}
        {PUSH_MODULES.map((key) => (
          <View className={styles.row} key={key}>
            <Text className={styles.rowLabel}>{t(PUSH_MODULE_LABEL[key])}</Text>
            <Switch
              checked={appPrefs.modules[key]}
              color={theme.color}
              onChange={(e) => handleToggleModule(key, e.detail.value)}
            />
          </View>
        ))}
        {/* ④ 周末免打扰 */}
        <View className={styles.row}>
          <Text className={styles.rowLabel}>{t('settings.weekendQuiet')}</Text>
          <Switch
            checked={appPrefs.weekendQuiet}
            color={theme.color}
            onChange={(e) => commitPrefs({ weekendQuiet: e.detail.value })}
          />
        </View>
        {/* X6 周末轻量版 */}
        <View className={styles.row}>
          <View className={styles.rowMain}>
            <Text className={styles.rowLabel}>{t('settings.weekendEdition')}</Text>
            <Text className={styles.valueHint}>{t('settings.weekendEditionDesc')}</Text>
          </View>
          <Switch
            checked={appPrefs.weekendEdition}
            color={theme.color}
            onChange={(e) => commitPrefs({ weekendEdition: e.detail.value })}
          />
        </View>
      </View>

      {/* ===== 竞品分析 X11：未成年人模式（设置侧，家长控制为辅助性质非安全凭据） ===== */}
      <View className={styles.card}>
        <Text className={styles.cardTitle}>{t('settings.minorMode')}</Text>
        <View className={styles.row}>
          <View className={styles.rowMain}>
            <Text className={styles.rowLabel}>{t('settings.minorMode')}</Text>
            <Text className={styles.valueHint}>{t('settings.minorModeDesc')}</Text>
          </View>
          <Switch
            checked={appPrefs.minorMode}
            color={theme.color}
            onChange={(e) => handleToggleMinorMode(e.detail.value)}
          />
        </View>
        <View className={styles.row}>
          <Text className={styles.rowLabel}>{t('settings.parentPin')}</Text>
            <Text className={styles.valueText}>{appPrefs.parentPin ? t('settings.parentPinSet') : t('settings.parentPinNotSet')}</Text>
        </View>
        {appPrefs.parentPin ? (
          <View className={styles.memoryActions}>
            <Text className={styles.dangerText} onClick={handleResetParentPin}>
              {t('settings.pinReset')}
            </Text>
          </View>
        ) : null}
      </View>

        </>
      ) : null}

      {/* 天气城市编辑弹层（与反馈/促销码共用半屏语言与控件样式，不引入第三套观感） */}
      {cityOpen ? (
        <View className={styles.docMask} onClick={() => setCityOpen(false)}>
          <View className={classnames(styles.docPanel, styles.fbPanel)} onClick={(e) => e.stopPropagation()}>
            <Text className={styles.docTitle}>{t('sync.key.user-city')}</Text>
            <Text className={styles.fbIntro}>{cityCopy.hint}</Text>
            <Input
              className={styles.fbInput}
              value={cityDraft}
              maxlength={20}
              placeholder={cityCopy.placeholder}
              onInput={(e) => setCityDraft(e.detail.value)}
            />
            <View className={styles.fbActions}>
              <Button className={styles.fbCancel} onClick={() => setCityOpen(false)}>
                {t('cancel')}
              </Button>
              <Button
                className={styles.fbSubmit}
                disabled={disabledAttr(cityChecking)}
                onClick={() => void handleSaveCity()}
              >
                {cityChecking ? cityCopy.saving : cityCopy.save}
              </Button>
            </View>
          </View>
        </View>
      ) : null}
      {/* X11 家长密码弹层（2026-12-10 随未成年人模式从「我的」页搬入）：
          数字键盘 Input，双端一致（showModal editable 在 H5 兼容性不可靠） */}
      {pinOverlay ? (
        <View className={styles.docMask} onClick={closePinOverlay}>
          <View className={styles.docPanel} onClick={(e) => e.stopPropagation()}>
            <Text className={styles.docTitle}>
              {pinOverlay.mode === 'set' ? t('settings.pinSetTitle') : t('settings.pinVerifyTitle')}
            </Text>
            <Text className={styles.pinHint}>
              {pinOverlay.mode === 'set' ? t('mine.pinSetupHint') : t('mine.pinEnterHint')}
            </Text>
            <Input
              className={styles.pinInput}
              type='number'
              password
              maxlength={4}
              value={pinInput}
              placeholder={t('mine.pinPlaceholder')}
              onInput={(e) => setPinInput(e.detail.value)}
            />
            <View className={styles.pinActions}>
              <Button className={styles.pinCancel} onClick={closePinOverlay}>
                {t('cancel')}
              </Button>
              <Button className={styles.docClose} onClick={handlePinSubmit}>
                {t('mine.savePassword')}
              </Button>
            </View>
          </View>
        </View>
      ) : null}
      {/* ===== 键盘快捷键（2026-10-27，仅桌面浏览器）=====
          快捷键是「看不见的功能」：没有可查的入口，等于只服务于写它的人。
          点开与按 `?` 打开的是同一个面板（面板本体挂在 App，是全局单例，这里只发请求）。
          ⚠️ 放这里而不是「我的」页：我的页三个入口已经把高度顶到 1.8 屏上限的 99%
          （640 视口 1427/1440px），再塞一张卡等于给下一个人埋雷；
          而且「键位表」本来就属于设置项，不属于身份信息。 */}
      {hasKeyboard() ? (
        <View className={styles.card}>
          {renderRow(
            t('hotkeys.title'),
            <>
              <Text className={styles.valueHint}>{t('hotkeys.entryDesc')}</Text>
              <Text className={styles.arrow}>›</Text>
            </>,
            handleOpenHotkeys
          )}
        </View>
      ) : null}

      {/* ===== 数据保险箱（2026-10-31）=====
          日程/待办/收藏/记忆/学习进度都是用户资产，此前没有任何「带走数据」的入口。
          放 prefs 不放「我的」：它是配置行为，且我的页高度已顶满（见 hotkeys 卡的注释）。
          键清单单一事实源 = cloudSync.SYNC_KEYS；导入先过 readVaultText（VaultImportModal），拒绝即拒绝。 */}
      <View className={styles.card}>
        <Text className={styles.cardTitle}>{t('prefs.vaultTitle')}</Text>
        {renderRow(
          t('prefs.vaultExport'),
          <>
            <Text className={styles.valueHint}>{t('prefs.vaultExportHint')}</Text>
            <Text className={styles.arrow}>›</Text>
          </>,
          () => void handleVaultExport()
        )}
        {renderRow(
          t('prefs.vaultImport'),
          <>
            <Text className={styles.valueHint}>{t('prefs.vaultImportHint')}</Text>
            <Text className={styles.arrow}>›</Text>
          </>,
          () => setVaultImportOpen(true)
        )}
        {/* 导入报告（2026-11-29 G14）：逐键说明「合并了 / 采用了 / 保留了 / 跳过了」。
            导入不再整键覆盖，所以「哪些没被覆盖」必须让用户看得见。 */}
        {vaultReport.length > 0 ? (
          <View>
            <Text className={styles.valueHint}>{t('prefs.vaultImport')} · {vaultReport.length}</Text>
            {vaultReport.map((r, i) => (
              <Text key={`${r.key}-${i}`} className={styles.valueHint}>
                {r.key} · {VAULT_ACTION_LABEL[r.action]}（{r.detail}）
              </Text>
            ))}
          </View>
        ) : null}
        {/* 小程序端没有 KV 同步层：导出只到剪贴板、导入只恢复本机，不能沿用“云端备份”口径 */}
        {process.env.TARO_ENV === 'weapp' ? (
          <Text className={styles.valueHint}>{t('data.vaultNote')}</Text>
        ) : null}
      </View>
      <VaultImportModal
        visible={vaultImportOpen}
        onConfirm={handleVaultImport}
        onCancel={() => setVaultImportOpen(false)}
      />
      <PromptModal
        visible={watchOpen}
        title={t('prefs.watchTitle')}
        description={t('prefs.watchDesc')}
        placeholder={t('prefs.watchPlaceholder')}
        initialValue={watchDraft}
        confirmText={t('prefs.watchSave')}
        cancelText={t('cancel')}
        onConfirm={handleWatchSave}
        onCancel={() => setWatchOpen(false)}
      />
    </View>
  );
}

export default PrefsPage;
