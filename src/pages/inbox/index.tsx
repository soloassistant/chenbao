import { useEffect, useRef, useState } from 'react';
import { View, Text, Textarea, Input, Button } from '@tarojs/components';
import Taro, { useDidShow } from '@tarojs/taro';
import dayjs from 'dayjs';
import classnames from 'classnames';
import EmptyState from '@/components/EmptyState';
import DemoDataHint from '@/components/DemoDataHint';
import SafeImage from '@/components/SafeImage';
import { apiExtract, apiConfirmItem, apiGetBriefing, apiChat, apiLedgerAddBill, apiShoppingAdd, type WorkAction } from '@/services/api';
import { useUserStore } from '@/store/user';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import { fromNow } from '@/utils/date';
import { detectConflicts, buildPlanProposal, type ConflictInfo, type PlanProposal, type PlanProposalRaw, type PlanApplyEvent } from '@/utils/schedule';
import PlanProposalCard from '@/components/PlanProposalCard';
import type { Briefing, ExtractResult } from '@/types';
import { useLanguageStore, useT } from '@/store/language';
import { safetyRefusal, screenContent } from '@/utils/contentSafety';
import { AiSchemaError } from '@/utils/aiSchema';
import { getLastChatFailure } from '@/services/cloudLlm';
import { useSubmitHotkey } from '@/hooks/useHotkeys';
import FlowNextSteps from '@/components/FlowNextSteps';
import styles from './index.module.scss';

const isWeapp = process.env.TARO_ENV === 'weapp';
const isH5 = process.env.TARO_ENV === 'h5';
/** 最多同时提取的截图张数 */
const MAX_IMAGES = 3;

/** 待确认条目（提取结果 + 本地编辑状态） */
interface DraftItem {
  key: string;
  kind: 'event' | 'todo' | 'collection';
  title: string;
  time?: string;
  summary?: string;
  tags?: string[];
  checked: boolean;
  origin: ExtractResult['events'][number] | ExtractResult['todos'][number];
}

interface HistoryRecord {
  id: string;
  text: string;
  count: number;
  time: string;
}

/**
 * 2026-12-07 A1：收件箱草稿的会话级快照。
 *
 * 为什么必须落 sessionStorage（而不是组件 state / localStorage）：
 *   · 收件箱是普通页，切走到晨报再回来会卸载重挂 —— state 必丢；
 *   · 粘进来的会议/快递/作业是隐私内容，只留本机、只留本次会话，不上云、不跨会话；
 *   · localStorage 会让「上次没整理完」无限期留在设备上，与隐私预期不符。
 * 图片（dataURL）也一起存，但超出配额时退回「只存文字」并明确告知，不静默丢。
 */
const INBOX_SESSION_KEY = 'inbox-draft-session-v1';

interface InboxDraftSnapshot {
  content: string;
  drafts: DraftItem[];
  bills: NonNullable<ExtractResult['bills']>;
  shoppingHits: NonNullable<ExtractResult['shoppingItems']>;
  vocabHits: NonNullable<ExtractResult['vocabularies']>;
  note: string;
  mode: 'extract' | 'work';
  images: string[];
  history: HistoryRecord[];
  updatedAt: number;
}

function readInboxSnapshot(): InboxDraftSnapshot | null {
  if (!isH5 || typeof window === 'undefined' || !window.sessionStorage) return null;
  try {
    const raw = window.sessionStorage.getItem(INBOX_SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Partial<InboxDraftSnapshot>;
    return {
      content: typeof s.content === 'string' ? s.content : '',
      drafts: Array.isArray(s.drafts) ? s.drafts : [],
      bills: Array.isArray(s.bills) ? s.bills : [],
      shoppingHits: Array.isArray(s.shoppingHits) ? s.shoppingHits : [],
      vocabHits: Array.isArray(s.vocabHits) ? s.vocabHits : [],
      note: typeof s.note === 'string' ? s.note : '',
      mode: s.mode === 'work' ? 'work' : 'extract',
      images: Array.isArray(s.images) ? s.images.filter((x): x is string => typeof x === 'string') : [],
      history: Array.isArray(s.history) ? s.history : [],
      updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : 0
    };
  } catch (err) {
    console.warn('[InboxPage] read draft snapshot failed:', err);
    return null;
  }
}

/** 写快照；图片超出 sessionStorage 配额时退回「只存文字」，返回是否降级。 */
function writeInboxSnapshot(snap: InboxDraftSnapshot): 'ok' | 'no-images' | 'fail' {
  if (!isH5 || typeof window === 'undefined' || !window.sessionStorage) return 'fail';
  const put = (data: InboxDraftSnapshot): boolean => {
    try {
      window.sessionStorage.setItem(INBOX_SESSION_KEY, JSON.stringify(data));
      return true;
    } catch {
      return false;
    }
  };
  if (put(snap)) return 'ok';
  if (snap.images.length === 0) return 'fail';
  return put({ ...snap, images: [] }) ? 'no-images' : 'fail';
}

function clearInboxSnapshot(): void {
  if (!isH5 || typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.removeItem(INBOX_SESSION_KEY);
  } catch {
    /* 清不掉不影响正确性：下次写入会覆盖 */
  }
}

let draftKey = 0;

/** H5：File/Blob 转 dataURL（预览用，提交时去掉前缀取 base64） */
function fileToDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function InboxPage() {
  const { resolved } = useThemeMode();
  const t = useT();
  const theme = useThemeStore((s) => s.theme);
  // 2026-12-07 A1：进页先读本次会话的快照，再把各 state 初始化成快照值。
  // 只读一次（useState 惰性初始化），避免后续每次渲染都重读 storage 覆盖用户输入。
  const [bootSnap] = useState<InboxDraftSnapshot | null>(() => readInboxSnapshot());
  const [content, setContent] = useState(bootSnap?.content ?? '');
  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [drafts, setDrafts] = useState<DraftItem[]>(bootSnap?.drafts ?? []);
  const [note, setNote] = useState<string>(bootSnap?.note ?? '');
  /** 三类扩展结果（2026-10-25）：账单/购物/生词 —— 独立展示块，与日程/待办草稿分开
   *  （它们不走「确认入库」批量链路，各自一键转存到记账/购物清单，生词仅展示+复制）。 */
  const [bills, setBills] = useState<NonNullable<ExtractResult['bills']>>(bootSnap?.bills ?? []);
  const [shoppingHits, setShoppingHits] = useState<NonNullable<ExtractResult['shoppingItems']>>(
    bootSnap?.shoppingHits ?? []
  );
  /** 一键转存进行中：防重复点击（X9 走异步统一 API，不能再同步自增计数） */
  const [transferring, setTransferring] = useState(false);
  const [vocabHits, setVocabHits] = useState<NonNullable<ExtractResult['vocabularies']>>(
    bootSnap?.vocabHits ?? []
  );
  const [history, setHistory] = useState<HistoryRecord[]>(bootSnap?.history ?? []);
  const [conflicts, setConflicts] = useState<ConflictInfo[]>([]);
  /** 冲突升级出的排班方案（S-01~S-03）：非空时用方案卡片替代旧冲突条 */
  const [conflictPlan, setConflictPlan] = useState<PlanProposal | null>(null);
  const [images, setImages] = useState<string[]>(bootSnap?.images ?? []);
  /** 本次提取中有几张截图没读出来（失败张数 > 0 必须在结果区告知，见 imagesToBase64） */
  const [imageReadFailed, setImageReadFailed] = useState(0);
  /** 上次解析失败的时刻（HH:mm）。非空且屏幕上有草稿时，必须标明「下面不是这次的」——
   *  toast 1.5 秒就没了，而旧结果卡会一直留着，用户很容易点错「确认入库」。 */
  const [parseFailedAt, setParseFailedAt] = useState('');
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [mode, setMode] = useState<'extract' | 'work'>(bootSnap?.mode ?? 'extract');
  /** 从本机会话快照恢复过草稿：在页顶明确告诉用户，避免他以为"没粘上" */
  const [restoredNotice, setRestoredNotice] = useState(!!bootSnap && !!(bootSnap.content || bootSnap.drafts.length));
  /** 截图超出 sessionStorage 配额，本次只保留了文字 */
  const [draftImagesDropped, setDraftImagesDropped] = useState(false);
  /** 2026-12-07 B8：校验不通过的草稿（标题为空 / 时间非法），输入框标红 */
  const [invalidDrafts, setInvalidDrafts] = useState<Record<string, 'title' | 'time'>>({});
  /** 2026-12-07 B11：登录过期（与"网络失败"分开提示） */
  const [authExpired, setAuthExpired] = useState(false);
  const [workAction, setWorkAction] = useState<WorkAction>('summary');
  const [workBusy, setWorkBusy] = useState(false);
  const [workResult, setWorkResult] = useState('');
  const { refreshUsage } = useUserStore();

  // 现有日程用于「排班冲突检测」。
  // ★ 2026-12-03：原来只在挂载时拉一次（useEffect []），而 inbox 是 tabBar 页**不会卸载**，
  //   于是「去日历加完日程再回收件箱提取」拿的还是进站时的旧日程 —— 冲突永远检测不到，
  //   两条日程直接叠在一起。改成 useDidShow，每次页面显示都重取。
  const didRestoreRef = useRef(false);
  useDidShow(() => {
    // 2026-12-07 A1：页面被重新显示时补一次恢复。
    // 只在本次挂载还没恢复过时执行，且**空值才回填** —— 绝不用旧快照覆盖正在编辑的内容。
    if (!didRestoreRef.current) {
      didRestoreRef.current = true;
      const snap = readInboxSnapshot();
      if (snap) {
        setContent((prev) => prev || snap.content);
        setDrafts((prev) => (prev.length ? prev : snap.drafts));
        setBills((prev) => (prev.length ? prev : snap.bills));
        setShoppingHits((prev) => (prev.length ? prev : snap.shoppingHits));
        setVocabHits((prev) => (prev.length ? prev : snap.vocabHits));
        setHistory((prev) => (prev.length ? prev : snap.history));
        setImages((prev) => (prev.length ? prev : snap.images));
        setNote((prev) => prev || snap.note);
        if (snap.mode === 'work') setMode('work');
        if (snap.content || snap.drafts.length) setRestoredNotice(true);
      }
    }
    apiGetBriefing()
      .then(setBriefing)
      .catch((err) => console.warn('[InboxPage] load briefing for conflict check failed:', err));
  });

  /** 恢复出来的草稿 key 可能与新提取的 d1/d2 撞车：把自增序号推到已有最大值之后 */
  useEffect(() => {
    const max = drafts.reduce((m, d) => {
      const n = Number(String(d.key).replace(/^d/, ''));
      return Number.isFinite(n) && n > m ? n : m;
    }, 0);
    if (max >= draftKey) draftKey = max + 1;
    // 只在挂载时跑一次：恢复的草稿是初始值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * 2026-12-07 A1：实时落 sessionStorage（250ms 防抖）。
   * 依赖里刻意包含所有会被恢复的字段；输入时连续写会拖慢输入，防抖足够。
   *
   * 会员接入点（待《晨报功能与会员关联核查》结论）：若草稿持久化被归入会员能力，
   * 在写入前调用统一判定入口并按规范拦下+提示；本轮不假定、不自行造判定层。
   */
  useEffect(() => {
    if (!isH5) return undefined;
    const timer = setTimeout(() => {
      const result = writeInboxSnapshot({
        content,
        drafts,
        bills,
        shoppingHits,
        vocabHits,
        note,
        mode,
        images,
        history,
        updatedAt: Date.now()
      });
      if (result === 'no-images') setDraftImagesDropped(true);
    }, 250);
    return () => clearTimeout(timer);
  }, [content, drafts, bills, shoppingHits, vocabHits, note, mode, images, history]);

  /**
   * 2026-12-07 A1：离开前提示。
   * H5 的 TabRouter 不渲染原生导航栏，收件箱没有可拦截的「返回」按钮；
   * 刷新/关标签走浏览器原生 beforeunload —— 草稿已经在本机，提示文案如实说明「不会丢」。
   */
  useEffect(() => {
    if (!isH5 || typeof window === 'undefined') return undefined;
    const dirty = !!content.trim() || drafts.length > 0 || bills.length > 0 || shoppingHits.length > 0;
    if (!dirty) return undefined;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [content, drafts.length, bills.length, shoppingHits.length]);

  // 上限判定需要读「当前」张数，但粘贴监听器是 [] 依赖、闭包里的 images 永远是初始的 []，
  // 所以另备一个 ref：用来算剩余名额（避免解码用不上的 base64）并在合并时兜底。
  const imagesRef = useRef<string[]>([]);
  useEffect(() => {
    imagesRef.current = images;
  }, [images]);

  /**
   * 一批图片文件 → dataURL → 并入已选列表。返回本次实际加入的张数。
   *
   * 上限必须在**合并那一刻**判断。原来的写法把判断放在 setImages 的 updater 里读 prev.length，
   * 但真正的 append 发生在 fileToDataURL(...).then() 回调里 —— 同一事件里 N 个 updater
   * 看到的都是 append 之前的数组，于是 MAX_IMAGES 形同虚设：一次粘贴/多选多张会把
   * 全部 base64 送进 apiExtract，白烧 token 且大概率被服务端截断。
   */
  const addImageFiles = async (files: File[]): Promise<number> => {
    const room = Math.max(0, MAX_IMAGES - imagesRef.current.length);
    if (!files.length || room === 0) return 0;
    const take = files.slice(0, room);
    let urls: string[] = [];
    try {
      urls = await Promise.all(take.map((f) => fileToDataURL(f)));
    } catch (err) {
      console.warn('[InboxPage] fileToDataURL failed:', err);
      return 0;
    }
    const fresh = urls.filter((u) => u && !imagesRef.current.includes(u));
    if (!fresh.length) return 0;
    setImages((list) => {
      const merged = list.slice();
      for (const u of fresh) {
        if (merged.length >= MAX_IMAGES) break;
        if (!merged.includes(u)) merged.push(u);
      }
      return merged.length === list.length ? list : merged;
    });
    return fresh.length;
  };

  // H5：支持 Ctrl+V 直接粘贴截屏图片
  useEffect(() => {
    if (isWeapp) return undefined;
    const onPaste = (e: ClipboardEvent) => {
      const items = (e.clipboardData && e.clipboardData.items) || [];
      const files: File[] = [];
      Array.from(items).forEach((item) => {
        if (!item.type.startsWith('image/')) return;
        const file = item.getAsFile();
        if (!file) return;
        e.preventDefault();
        files.push(file);
      });
      if (!files.length) return;
      if (imagesRef.current.length >= MAX_IMAGES) {
        Taro.showToast({ title: t('inbox.maxShots', { n: MAX_IMAGES }), icon: 'none' });
        return;
      }
      void addImageFiles(files).then((added) => {
        if (added > 0) Taro.showToast({ title: t('inbox.shotsAdded', { n: added }), icon: 'success', duration: 1000 });
      });
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
    // t 只随语言切换变化：重挂监听无副作用，换来 toast 文案不断语言
  }, [t]);

  /** 添加截图：微信端从相册/拍照选取，H5 弹文件选择 */
  const handleAddImage = () => {
    if (images.length >= MAX_IMAGES) {
      Taro.showToast({ title: t('inbox.maxShots', { n: MAX_IMAGES }), icon: 'none' });
      return;
    }
    if (isWeapp) {
      Taro.chooseMedia({
        count: MAX_IMAGES - images.length,
        mediaType: ['image'],
        sizeType: ['compressed'],
        sourceType: ['album', 'camera'],
        success: (res) => {
          const paths = (res.tempFiles || []).map((f) => f.tempFilePath).filter(Boolean);
          if (paths.length === 0) return;
          setImages((prev) => [...prev, ...paths].slice(0, MAX_IMAGES));
          Taro.showToast({ title: t('inbox.addedShot'), icon: 'success', duration: 1000 });
        },
        fail: (err) => console.info('[InboxPage] chooseMedia cancelled:', err && err.errMsg)
      });
    } else {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.multiple = true;
      input.onchange = () => {
        const files = Array.from(input.files || []);
        void addImageFiles(files).then((added) => {
          if (added > 0) Taro.showToast({ title: t('inbox.shotsAdded', { n: added }), icon: 'success', duration: 1000 });
          else if (files.length > 0) Taro.showToast({ title: t('inbox.maxShots', { n: MAX_IMAGES }), icon: 'none' });
        });
      };
      input.click();
    }
  };

  const removeImage = (idx: number) => {
    setImages((prev) => prev.filter((_, i) => i !== idx));
  };

  /**
   * 把展示用的图片（tempFilePath / dataURL）转成提交用的 base64。
   *
   * ★ 2026-12-03：改成同时返回**失败张数**。原来读失败只 console.warn 就跳过，
   *   用户选了 3 张图、实际只解析了文字，界面一句话没有 —— 他会以为 3 张都识别了。
   *   「不静默失败」是硬规矩，失败必须在结果区看得见。
   */
  const imagesToBase64 = async (): Promise<{ list: string[]; failed: number }> => {
    const out: string[] = [];
    let failed = 0;
    for (const src of images) {
      if (isWeapp) {
        try {
          // readFile 异步版在 Taro 类型里返回 void，改用同步版（返回 string | ArrayBuffer）
          const data = Taro.getFileSystemManager().readFileSync(src, 'base64');
          const b64 = String(data || '');
          if (b64.length > 100) out.push(b64);
          else failed += 1;
        } catch (err) {
          console.warn('[InboxPage] read image failed:', err);
          failed += 1;
        }
      } else {
        const b64 = String(src).split(',')[1] || '';
        if (b64.length > 100) out.push(b64);
        else failed += 1;
      }
    }
    return { list: out, failed };
  };

  const handleExtract = async () => {
    const text = content.trim();
    if (!text && images.length === 0) {
      // 触屏设备没有 Ctrl+V：只在有物理指针（桌面）时才教快捷键
      const canPasteImage = isH5 && typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches;
      Taro.showToast({
        title: t(isH5 ? (canPasteImage ? 'inbox.pasteHintH5' : 'inbox.pasteHintTouch') : 'inbox.pasteHint'),
        icon: 'none'
      });
      return;
    }
    if (extracting) return;
    setExtracting(true);
    setImageReadFailed(0);
    const startedAt = Date.now();
    try {
      const picked = images.length > 0 ? await imagesToBase64() : { list: [], failed: 0 };
      const imagePayload = picked.list;
      setImageReadFailed(picked.failed);
      // 只贴了截图且一张都没读出来：不要拿空内容去打模型，直接说清楚失败
      if (images.length > 0 && imagePayload.length === 0 && !text) {
        Taro.showToast({ title: t('inbox.imageReadFailed', { n: String(images.length) }), icon: 'none' });
        return;
      }
      const result = await apiExtract({ content: text, images: imagePayload });
      // 只记录条数等元信息：完整结果含会议、约定、账单等隐私，禁止进日志
      console.info('[InboxPage] extract done:', {
        ok: true,
        ms: Date.now() - startedAt,
        events: result.events.length,
        todos: result.todos.length,
        bills: result.bills?.length || 0,
        shopping: result.shoppingItems?.length || 0,
        vocab: result.vocabularies?.length || 0,
        hasCollection: Boolean(result.collection),
        hasNote: Boolean(result.note)
      });
      const next: DraftItem[] = [];
      result.events.forEach((evt) => {
        draftKey += 1;
        next.push({
          key: `d${draftKey}`,
          kind: 'event',
          title: evt.title,
          time: evt.startTime,
          checked: true,
          origin: evt
        });
      });
      result.todos.forEach((todo) => {
        draftKey += 1;
        next.push({
          key: `d${draftKey}`,
          kind: 'todo',
          title: todo.title,
          time: todo.dueDate,
          checked: true,
          origin: todo
        });
      });
      if (result.collection) {
        draftKey += 1;
        next.push({
          key: `d${draftKey}`,
          kind: 'collection',
          title: result.collection.title,
          summary: result.collection.summary,
          tags: result.collection.tags,
          checked: true,
          origin: result.collection
        });
      }
      if (next.length === 0) {
        // 0 条不清空用户已有的草稿：二次提取失败时把上一版擦掉，等于逼用户重来
        Taro.showToast({ title: result.note || t('inbox.noExtractResult'), icon: 'none' });
        setNote(result.note || '');
        return;
      }
      setDrafts(next);
      setNote(result.note || '');
      setBills(result.bills || []);
      setShoppingHits(result.shoppingItems || []);
      setVocabHits(result.vocabularies || []);
      // 这一版是刚解析出来的，撤掉「上次的结果」标记
      setParseFailedAt('');
      // 排班冲突检测：提取出的日程 vs 现有日程
      setConflicts(
        detectConflicts(
          next
            .filter((d) => d.kind === 'event' && d.time)
            .map((d) => ({
              key: d.key,
              title: d.title,
              startTime: d.time as string,
              endTime: (d.origin as ExtractResult['events'][number]).endTime
            })),
          briefing?.events || []
        )
      );
    } catch (err) {
      const errCode = err instanceof AiSchemaError ? 'schema_invalid' : 'request_failed';
      // 错误对象可能夹带响应体/上下文，整包打印有内容外泄风险：
      // 只留阶段、错误码、耗时与条数，保证可定位但不含数据本身。
      console.error('[InboxPage] extract failed:', {
        stage: 'extract',
        code: errCode,
        ms: Date.now() - startedAt,
        images: images.length,
        textChars: text.length
      });
      // 旧结果卡不会自己消失（0 条时也不清空草稿，那是对的），所以必须标明「这是上一次的」。
      // 只弹 toast 的话，1.5 秒后屏幕上只剩一份看起来全新的旧结果，用户会照着它点确认入库。
      setParseFailedAt(dayjs().format('HH:mm'));
      /**
       * 2026-12-07 B11：登录过期 ≠ 网络失败。
       * 改前一律「检查网络」—— 用户反复重试永远修不好，最后放弃。
       * cloudLlm 已经把 auth 单独分了类，这里读它并给可执行的「重新登录」。
       */
      const authIssue = getLastChatFailure() === 'auth';
      setAuthExpired(authIssue);
      // A06：模型返回结构不合法时给专门文案，不混进「网络/能力不可用」
      Taro.showToast({
        title: t(
          err instanceof AiSchemaError
            ? 'inbox.schemaInvalid'
            : authIssue
              ? 'inbox.authExpiredToast'
              : 'inbox.parseFailed'
        ),
        icon: 'none'
      });
    } finally {
      setExtracting(false);
    }
  };

  const handleWorkRun = async (action: WorkAction) => {
    const text = content.trim();
    if (!text) {
      Taro.showToast({ title: t(images.length > 0 ? 'inbox.workTextOnly' : 'inbox.workNeedContent'), icon: 'none' });
      return;
    }
    if (workBusy) return;
    // X11：H5 无 msgSecCheck，工作助手输入/输出都过本地红线护栏
    if (isH5 && !screenContent(text).ok) {
      setWorkResult(safetyRefusal(useLanguageStore.getState().lang));
      return;
    }
    setWorkAction(action);
    setWorkBusy(true);
    try {
      const res = await apiChat(text, 'text', false, { action });
      const reply = res.reply || '';
      setWorkResult(isH5 && reply && !screenContent(reply).ok ? safetyRefusal(useLanguageStore.getState().lang) : (reply || t('inbox.workEmpty')));
    } catch (err) {
      console.error('[InboxPage] work assistant failed:', err);
      Taro.showToast({ title: t('inbox.analyzeFailed'), icon: 'none' });
    } finally {
      setWorkBusy(false);
    }
  };

  const copyWorkResult = () => {
    if (!workResult) return;
    // 剪贴板导出同样要带显式 AI 标识（合规：导出场景在标识办法覆盖范围内，
    // 且粘贴出去后页内角标就丢了 —— 标识必须跟着内容走）。
    // 复用 ai.labelText，与 assistant 气泡角标同一句话，避免两处文案漂移。
    Taro.setClipboardData({ data: `${workResult}\n\n${t('ai.labelText')}` });
  };

  const switchMode = (next: 'extract' | 'work') => {
    setMode(next);
    setWorkResult('');
  };

  const toggleDraft = (key: string) => {
    setDrafts((prev) => prev.map((d) => (d.key === key ? { ...d, checked: !d.checked } : d)));
  };

  const editDraftTitle = (key: string, title: string) => {
    setDrafts((prev) => prev.map((d) => (d.key === key ? { ...d, title } : d)));
    setInvalidDrafts((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const editDraftTime = (key: string, time: string) => {
    setDrafts((prev) => prev.map((d) => (d.key === key ? { ...d, time } : d)));
    setInvalidDrafts((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  /** 采用 AI 建议时段，并移除对应冲突提示 */
  // 参数原名 draftKey，会遮蔽模块级的 `let draftKey`（草稿自增序号），已改名。
  const applySuggestion = (key: string, time: string) => {
    editDraftTime(key, time);
    setConflicts((prev) => prev.filter((c) => c.draftKey !== key));
    Taro.showToast({ title: t('inbox.rescheduledTo', { time: dayjs(time).format('HH:mm') }), icon: 'none' });
  };

  /** 冲突 → 排班方案卡片（S-01~S-03）：由冲突条目构建提案，用户点选候选时段 */
  const buildConflictProposal = (list: ConflictInfo[]): PlanProposal | null => {
    if (list.length === 0) return null;
    // 按 draftKey 去重（同一草稿可能与多个日程冲突），保留首条冲突
    const seen = new Set<string>();
    const raw: PlanProposalRaw[] = [];
    list.forEach((c) => {
      if (seen.has(c.draftKey)) return;
      seen.add(c.draftKey);
      const draft = drafts.find((d) => d.key === c.draftKey);
      raw.push({
        title: c.title,
        toTime: c.startTime,
        endTime: draft ? (draft.origin as ExtractResult['events'][number]).endTime : c.endTime
      });
    });
    return raw.length > 0 ? buildPlanProposal(raw, briefing?.events || []) : null;
  };

  /** 批准方案：把选中的新时段写回对应草稿时间，然后由既有「确认入库」链路落库 */
  const handleApproveConflictPlan = (events: PlanApplyEvent[], proposal: PlanProposal) => {
    // 方案条目与冲突条目按标题 + 顺序对应，回写草稿时间
    const byTitle = new Map<string, string>();
    proposal.items.forEach((item) => {
      if (item.checked && item.toTime) byTitle.set(item.title, item.toTime);
    });
    setDrafts((prev) =>
      prev.map((d) => (byTitle.has(d.title) ? { ...d, time: byTitle.get(d.title) as string } : d))
    );
    setConflicts([]);
    setConflictPlan(null);
    Taro.showToast({ title: t('plan.savedToast', { n: events.length }), icon: 'none' });
  };

  const handleConfirm = async () => {
    const checked = drafts.filter((d) => d.checked);
    if (checked.length === 0) {
      Taro.showToast({ title: t('inbox.selectFirst'), icon: 'none' });
      return;
    }
    /**
     * 2026-12-07 B8：非法输入不落库 + 字段标红。
     * 改前标题可删空、时间可自由文本，原样入库 → 晨报渲染出空标题行 / Invalid Date。
     * 现在逐条校验，指出第几条的哪个字段有问题，保留用户已填内容。
     */
    const bad: Record<string, 'title' | 'time'> = {};
    for (let i = 0; i < checked.length; i += 1) {
      const d = checked[i];
      if (!d.title.trim()) {
        bad[d.key] = 'title';
        continue;
      }
      if (d.kind === 'event' || d.kind === 'todo') {
        const raw = (d.time || '').trim();
        if (raw && !dayjs(raw).isValid()) {
          bad[d.key] = 'time';
        }
      }
    }
    if (Object.keys(bad).length > 0) {
      const firstIdx = checked.findIndex((d) => bad[d.key]);
      const field = bad[checked[firstIdx].key];
      setInvalidDrafts(bad);
      Taro.showToast({
        title: t(field === 'title' ? 'inbox.missingTitleAt' : 'inbox.badTimeAt', { n: firstIdx + 1 }),
        icon: 'none',
        duration: 2600
      });
      return;
    }
    setInvalidDrafts({});
    if (saving) return;
    setSaving(true);
    const confirmStartedAt = Date.now();
    try {
      const events = checked
        .filter((d) => d.kind === 'event')
        .map((d) => {
          const origin = d.origin as ExtractResult['events'][number];
          return { ...origin, title: d.title, startTime: d.time || origin.startTime };
        });
      const todos = checked
        .filter((d) => d.kind === 'todo')
        .map((d) => {
          const origin = d.origin as ExtractResult['todos'][number];
          return { ...origin, title: d.title, dueDate: d.time || origin.dueDate };
        });
      const collection = checked.find((d) => d.kind === 'collection')?.origin as
        | ExtractResult['collection']
        | undefined;
      const res = await apiConfirmItem({ events, todos, collection });
      console.info('[InboxPage] confirmed:', res.saved);
      // saved=0 不算成功：以前会弹「已入库 0 条」并清空草稿，用户勾选的东西直接消失。
      if (!res || typeof res.saved !== 'number' || res.saved <= 0) {
        Taro.showToast({ title: t('inbox.nothingSaved'), icon: 'none' });
        return;
      }
      Taro.showToast({ title: t('inbox.savedCount', { n: res.saved }), icon: 'success' });
      const sourceLabel = images.length > 0 ? `${t('inbox.sourceShots', { n: images.length })}${content.trim() ? t('inbox.sourceTextSuffix') : ''}` : content.trim();
      setHistory((prev) => [
        {
          id: `h-${Date.now()}`,
          text: sourceLabel.slice(0, 40),
          count: res.saved,
          time: dayjs().toISOString()
        },
        ...prev
      ]);
      setDrafts([]);
      setConflicts([]);
      setConflictPlan(null);
      setNote('');
      setBills([]);
      setShoppingHits([]);
      setVocabHits([]);
      setContent('');
      setImages([]);
      // 2026-12-07 A1：入库成功才清快照；失败时草稿必须原样留着
      clearInboxSnapshot();
      setRestoredNotice(false);
      setDraftImagesDropped(false);
      refreshUsage();
    } catch (err) {
      const msg = String((err as Error)?.message || err || '');
      const errCode = /quota/i.test(msg) ? 'quota_exceeded' : 'request_failed';
      // 错误对象可能夹带响应体/上下文，整包打印有内容外泄风险：
      // 只留阶段、错误码、耗时与条数，保证可定位但不含数据本身。
      console.error('[InboxPage] confirm failed:', {
        stage: 'confirm',
        code: errCode,
        ms: Date.now() - confirmStartedAt,
        checked: checked.length
      });
      // 收藏配额耗尽必须给出可操作提示（铁律「额度耗尽必须让用户看见」）：
      // mock 路径抛 'collection-quota-exceeded'，云函数路径抛
      // 'collection quota exceeded, please subscribe'（cloudfunctions/confirmItem/index.js:41）——
      // 两者都含 quota。此前一律 toast「入库失败，请重试」，用户不知道是 50 条收藏满了。
      if (/quota/i.test(msg)) {
        Taro.showToast({ title: t('inbox.collectionFull'), icon: 'none', duration: 3000 });
      } else {
        Taro.showToast({ title: t('inbox.writeFailed'), icon: 'none' });
      }
    } finally {
      setSaving(false);
    }
  };

  const kindLabel: Record<DraftItem['kind'], string> = {
    event: t('inbox.kindEvent'),
    todo: t('inbox.kindTodo'),
    collection: t('inbox.kindCollection')
  };

  /** 结果区是否已有内容（决定空态该不该出现） */
  const hasResultContent =
    drafts.length > 0 || bills.length > 0 || shoppingHits.length > 0 || vocabHits.length > 0 || !!note;
  /** 输入区是否已有未整理的草稿（决定「已保存在本机」提示与离开提醒） */
  const hasDraftInput = !!content.trim() || drafts.length > 0;

  /* ---------------- 三类扩展：一键转存（2026-10-25）----------------
   * 与「确认入库」分开：账单/物品的归宿是本地记账/购物清单（即时可见、走各自同步键），
   * 生词不自动入库（没有生词库这种域），给复制。 */
  /** 账单 → 记账（X9：必须走统一 API；旧实现直接写 H5 本地数据层，
   *  小程序端记账页读云函数，转存后条目根本不出现）
   *
   *  ★ 2026-12-03（P0）：分类和日期不再由本页填死。
   *  改前是把分类硬编码成「订阅」+ 日期写今天 —— 贴一张外卖或打车账单，
   *  账本里出现「今日 · 订阅」，月度汇总被系统性污染，用户只能逐条手改。
   *  现在交给 addEntryFromBill：按账单原文推断分类（判不出落「其他支出」），
   *  日期优先用账单自带的 dueDate，缺日期才用今天。规则收口在 data/ledger.ts。 */
  const handleSaveBills = async () => {
    if (transferring || bills.length === 0) return;
    setTransferring(true);
    try {
      const results = await Promise.all(
        bills.map((b) =>
          apiLedgerAddBill({
            title: b.title,
            amount: b.amount,
            dueDate: b.dueDate,
            source: b.source
          })
            .catch(() => null)
            .then((entry) => ({ ok: !!entry, bill: b }))
        )
      );
      const saved = results.filter((r) => r.ok).length;
      const failed = results.filter((r) => !r.ok).map((r) => r.bill);
      // 一笔都没成：一条都不清空，原文留着让用户重试（清空等于逼他重新粘贴）
      if (saved === 0) {
        Taro.showToast({ title: t('inbox.ledgerFailed'), icon: 'none' });
        return;
      }
      // ★ 2026-12-03：部分失败只移除成功的行。改前是无条件 setBills([])，
      //   toast 消失后用户既看不到哪几笔失败了，也没有地方重试。
      setBills(failed);
      Taro.showToast({
        title: failed.length
          ? t('inbox.billsPartial', { saved, failed: failed.length, total: bills.length })
          : t('inbox.billsAll', { n: saved }),
        icon: failed.length ? 'none' : 'success'
      });
    } finally {
      setTransferring(false);
    }
  };

  /** 物品 → 购物清单（X9：H5 与小程序都走 apiShoppingAdd，不再直接调用 H5 本地 mock） */
  const handleSaveShopping = async () => {
    if (transferring || shoppingHits.length === 0) return;
    setTransferring(true);
    try {
      const results = await Promise.all(
        shoppingHits.map((s) =>
          apiShoppingAdd({ name: s.title.slice(0, 30) })
            .catch(() => null)
            .then((entry) => ({ ok: !!entry, item: s }))
        )
      );
      const saved = results.filter((r) => r.ok).length;
      const failed = results.filter((r) => !r.ok).map((r) => r.item);
      if (saved === 0) {
        Taro.showToast({ title: t('inbox.shopFailed'), icon: 'none' });
        return;
      }
      // 同上：只移除成功的，失败的留在卡片里可重试
      setShoppingHits(failed);
      Taro.showToast({
        title: failed.length
          ? t('inbox.shoppingPartial', { saved, failed: failed.length, total: shoppingHits.length })
          : t('inbox.shoppingAll', { n: saved }),
        icon: failed.length ? 'none' : 'success'
      });
    } finally {
      setTransferring(false);
    }
  };

  /** 生词：复制（词 + 释义），一次全部 —— 不建生词库（超本轮范围），复制到背单词 App 是用户已有习惯 */
  const handleCopyVocab = () => {
    const text = vocabHits.map((v) => `${v.word} ${v.meaning || ''}`.trim()).join('\n');
    Taro.setClipboardData({ data: text }).then(
      () => Taro.showToast({ title: t('inbox.glossCopied'), icon: 'success' }),
      () => Taro.showToast({ title: t('inbox.copyFailed'), icon: 'none' })
    );
  };

  /**
   * ⌘/Ctrl + Enter = 「跑当前模式的主动作」（2026-10-27，桌面端）。
   * 提取模式 → AI 提取；工作助手模式 → 当前选中的动作（默认「总结」）。
   * 两种模式各绑一个键会变成记口诀，这里选的是「表单回车 = 提交当前表单」的直觉。
   * 忙碌时由 handleExtract / handleWorkRun 自己守卫，这里不重复判。
   */
  useSubmitHotkey(() => {
    if (mode === 'extract') void handleExtract();
    else void handleWorkRun(workAction);
  });

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.howTo}>
        <Text className={styles.howIcon}>💡</Text>
        <Text className={styles.howText}>
          {/* 2026-10-12 增长审计：原文案只讲「怎么做」，不讲「为什么值得」，
              且 weapp 版没写清关键动作（微信里**长按消息 → 复制**）。
              补 3 个真实使用场景，把前置知识成本降下来。 */}
          {isH5 ? t('inbox.howToH5') : t('inbox.howToWeapp')}
        </Text>
      </View>

      {/* 降级提示（2026-10-15 补挂）：本方法是 extract 的**唯一**消费方，
          却是唯一没挂 DemoDataHint 的地方。extract 一旦回退到 src/data/extract.ts，
          用户会看到一份"看起来很合理"的固定示例（产品评审会 / 评审前更新演示文稿），
          完全无法分辨这不是自己粘贴的内容 —— 于是"AI 提取成功"成了假象。
          挂上之后，真实路径成功时提示自动消失（cloud.ts 的 clearDegraded）。 */}
      <DemoDataHint actions={['extract']} />

      {/* 2026-12-07 A1：恢复/降级都必须在页面上留痕，toast 一闪而过用户会以为没粘上 */}
      {restoredNotice ? (
        <View className={styles.warnCard}>
          <Text className={styles.warnText}>{t('inbox.draftRestored')}</Text>
        </View>
      ) : null}
      {draftImagesDropped ? (
        <View className={styles.warnCard}>
          <Text className={styles.warnText}>{t('inbox.draftTooBig')}</Text>
        </View>
      ) : null}

      {/* B11：登录过期 —— 常驻横幅 + 直达登录页（不让人反复"检查网络"） */}
      {authExpired ? (
        <View className={styles.authCard}>
          <Text className={styles.authText}>{t('inbox.authExpiredBanner')}</Text>
          <Text
            className={styles.authBtn}
            onClick={() => {
              Taro.reLaunch({ url: '/pages/login/index' }).catch((err) => {
                console.error('[InboxPage] 跳转登录失败:', err);
                Taro.showToast({ title: t('inbox.authJumpFailed'), icon: 'none' });
              });
            }}
          >
            {t('inbox.relogin')}
          </Text>
        </View>
      ) : null}

      <View className={styles.inputCard}>
        <Text className={styles.inputTitle}>{t('inbox.pasteTitle')}</Text>
        {/* 模式切换：提取入库 / 工作助手分析 */}
        <View className={styles.modeTabs}>
          <View
            className={classnames(styles.modeTab, mode === 'extract' && styles.modeTabActive)}
            onClick={() => switchMode('extract')}
          >
            <Text className={styles.modeTabText}>{t('inbox.tabExtract')}</Text>
          </View>
          <View
            className={classnames(styles.modeTab, mode === 'work' && styles.modeTabActive)}
            onClick={() => switchMode('work')}
          >
            <Text className={styles.modeTabText}>{t('inbox.tabWork')}</Text>
          </View>
        </View>
        <Textarea
          className={styles.textarea}
          value={content}
          maxlength={2000}
          placeholder={
            mode === 'extract'
              ? t('inbox.phExtract')
              : t('inbox.phWork')
          }
          onInput={(e) => setContent(e.detail.value)}
        />
        {/* 字数计（2026-12-03）：maxlength=2000 到顶会静默截断，粘长文时用户不知道后半截没了。
            空输入时不显示（避免一进页面就多个 0/2000 的噪音），接近上限变警示色。 */}
        {content.length > 0 ? (
          <Text className={classnames(styles.charCount, content.length >= 1800 && styles.charCountWarn)}>
            {content.length}/2000
          </Text>
        ) : null}
        {content.length >= 2000 ? <Text className={styles.charLimitHint}>{t('inbox.charLimit')}</Text> : null}
        {hasDraftInput ? <Text className={styles.charLimitHint}>{t('inbox.draftKept')}</Text> : null}
        {mode === 'extract' ? (
          <>
            {images.length > 0 ? (
              <View className={styles.imageRow}>
                {images.map((src, idx) => (
                  <View key={src.slice(-24) + idx} className={styles.imageThumb}>
                    {/* ★ 2026-11-29：改用 SafeImage。
                        改前行为：裸 `<Image>`，**没有 onError** ⇒ 加载失败是浏览器破图图标；
                        alt 还是硬编码中文「已上传截图 N」（英文界面漏中文）。
                        SafeImage 自带 onError→同尺寸占位 / alt / decoding / lazyLoad，
                        且 alt 现在走 i18n（inbox.uploadedShotAlt）。 */}
                    <SafeImage
                      className={styles.imagePic}
                      src={src}
                      mode='aspectFill'
                      alt={t('inbox.uploadedShotAlt', { n: idx + 1 })}
                    />
                    <View className={styles.imageRemove} onClick={() => removeImage(idx)}>
                      <Text className={styles.imageRemoveText}>×</Text>
                    </View>
                  </View>
                ))}
                {images.length < MAX_IMAGES ? (
                  <View className={styles.imageAdd} onClick={handleAddImage}>
                    <Text className={styles.imageAddIcon}>＋</Text>
                    <Text className={styles.imageAddText}>{t('inbox.screenshot')}</Text>
                  </View>
                ) : null}
              </View>
            ) : null}
            <View className={styles.actionRow}>
              <Button
                className={classnames(styles.extractButton, extracting && styles.disabled)}
                onClick={handleExtract}
              >
                {extracting ? t('inbox.parsing') : t('inbox.parseBtn')}
              </Button>
              {images.length === 0 ? (
                <Button className={styles.addButton} onClick={handleAddImage}>
                  🖼 {t('inbox.addShot')}
                </Button>
              ) : null}
            </View>
          </>
        ) : (
          <>
            {/* 工作助手：三个动作 chip，点击即分析 */}
            <View className={styles.workChips}>
              {(
                [
                  ['summary', `✍️ ${t('inbox.workSummary')}`],
                  ['points', `📌 ${t('inbox.workPoints')}`],
                  ['advice', `💡 ${t('inbox.workAdvice')}`]
                ] as [WorkAction, string][]
              ).map(([action, label]) => (
                <View
                  key={action}
                  className={classnames(styles.workChip, workAction === action && styles.workChipActive)}
                  onClick={() => handleWorkRun(action)}
                >
                  <Text className={styles.workChipText}>{workBusy && workAction === action ? t('inbox.workAnalyzing') : label}</Text>
                </View>
              ))}
            </View>
            {workResult ? (
              <View className={styles.workCard}>
                <Text className={styles.workText}>{workResult}</Text>
                <View className={styles.workActions}>
                  <View className={styles.copyButton} onClick={copyWorkResult}>
                    <Text className={styles.copyButtonText}>{t('inbox.copyResult')}</Text>
                  </View>
                </View>
              </View>
            ) : null}
          </>
        )}
      </View>

      {/* 截图读取失败必须在结果区留痕：toast 一闪而过，用户会以为图都识别了
          （2026-12-03：此前只 console.warn，属于静默失败） */}
      {imageReadFailed > 0 ? (
        <View className={styles.warnCard}>
          <Text className={styles.warnText}>{t('inbox.imageReadFailed', { n: String(imageReadFailed) })}</Text>
        </View>
      ) : null}

      {drafts.length > 0 ? (
        <View className={styles.resultCard}>
          <View className={styles.resultHeader}>
            <Text className={styles.resultTitle}>{t('inbox.resultTitle')}</Text>
            <Text className={styles.resultMeta}>{t('inbox.resultMeta')}</Text>
          </View>
          {/* 解析失败但旧草稿还在：必须说清「这不是这次的结果」，
              否则用户会把上一版直接确认入库（2026-12-03） */}
          {parseFailedAt ? (
            <Text className={styles.staleNote}>{t('inbox.resultStale', { time: parseFailedAt })}</Text>
          ) : null}
          {/* P0-2 合规显式标识：提取结果由 AI 生成整理，须显著标注 */}
          <Text className={styles.resultAiLabel}>{t('ai.labelExtract')}</Text>
          {/* 冲突区：优先渲染排班方案卡片（S-01~S-03，带候选时段分级） */}
          {conflictPlan ? (
            <PlanProposalCard
              proposal={conflictPlan}
              existing={briefing?.events || []}
              showAbandon={false}
              onApprove={handleApproveConflictPlan}
              onAbandon={() => setConflictPlan(null)}
            />
          ) : conflicts.length > 0 ? (
            <View className={styles.conflictCard}>
              <Text className={styles.conflictTitle}>{t('inbox.conflictTitle')}</Text>
              {conflicts.map((c) => (
                <View key={c.draftKey + c.startTime} className={styles.conflictItem}>
                  <Text className={styles.conflictText}>
                    {t('inbox.conflictItem', { title: c.title, clash: c.clashTitle, time: c.clashTime })}
                  </Text>
                  <View className={styles.suggestRow}>
                    {c.suggestions.map((s) => (
                      <View key={s} className={styles.suggestChip} onClick={() => applySuggestion(c.draftKey, s)}>
                        {t('inbox.moveTo', { time: dayjs(s).format('HH:mm') })}
                      </View>
                    ))}
                  </View>
                </View>
              ))}
              {/* 升级为方案卡片：给候选时段分级（空闲/冲突/拥挤 + 理由） */}
              <View className={styles.suggestChip} onClick={() => setConflictPlan(buildConflictProposal(conflicts))}>
                {t('plan.cardTitle', { n: conflicts.length })}
              </View>
            </View>
          ) : null}
          {drafts.map((draft) => (
            <View
              key={draft.key}
              className={classnames(
                styles.itemRow,
                draft.kind === 'event' && styles.eventRow,
                draft.kind === 'todo' && styles.todoRow,
                draft.kind === 'collection' && styles.collectionRow
              )}
            >
              {/* 20px 的勾选框本身就是个陷阱：误触的后果不是「没点到」，而是
                  本该取消的条目被写进日历。外层给 44×44 命中区（视觉仍是 40rpx），
                  不做负向外扩 —— 右边紧邻可编辑的 Input，扩过去会抢输入焦点。 */}
              <View className={styles.checkTap} onClick={() => toggleDraft(draft.key)}>
                <View className={classnames(styles.check, draft.checked && styles.checked)}>
                  {draft.checked ? <Text className={styles.checkIcon}>✓</Text> : null}
                </View>
              </View>
              <View className={styles.itemBody}>
                <Input
                  className={classnames(
                    styles.itemTitleInput,
                    invalidDrafts[draft.key] === 'title' && styles.inputInvalid
                  )}
                  value={draft.title}
                  onInput={(e) => editDraftTitle(draft.key, e.detail.value)}
                />
                {draft.kind === 'collection' ? (
                  <>
                    <Text className={styles.itemSummary}>{draft.summary}</Text>
                    <View className={styles.tagRow}>
                      {(draft.tags || []).map((tag) => (
                        <Text key={tag} className={styles.miniTag}>
                          {tag}
                        </Text>
                      ))}
                    </View>
                  </>
                ) : (
                  <Input
                    className={classnames(
                      styles.itemTimeInput,
                      invalidDrafts[draft.key] === 'time' && styles.inputInvalid
                    )}
                    value={draft.time || ''}
                    placeholder={t('inbox.timePlaceholder')}
                    onInput={(e) => editDraftTime(draft.key, e.detail.value)}
                  />
                )}
                <Text className={styles.miniTag} style={{ marginTop: '0.213rem', display: 'inline-block' }}>
                  {kindLabel[draft.kind]}
                </Text>
              </View>
            </View>
          ))}
          {note ? <Text className={styles.itemSummary}>{note}</Text> : null}
          <Button
            className={classnames(styles.confirmButton, saving && styles.disabled)}
            onClick={handleConfirm}
          >
            {saving ? t('inbox.saving') : t('inbox.confirmSave')}
          </Button>
        </View>
      ) : note ? (
        /* 2026-10-24：降级路径返回空 + 如实说明时，把原因渲染出来。
           此前这里什么都不显示，只剩一条笼统 toast，
           用户看不出「没解析出东西」和「提取能力不可用」的区别。 */
        <View className={styles.resultCard}>
          <Text className={styles.itemSummary}>{note}</Text>
          {/* 2026-12-04：文案让用户「手动新建」，就必须给可点入口 —— 否则是死胡同。 */}
          <Button
            className={styles.secondaryButton}
            onClick={() => Taro.navigateTo({ url: '/pages/calendar/index' })}
          >
            {t('inbox.manualCreate')}
          </Button>
        </View>
      ) : null}

      {/* 三类扩展结果块（2026-10-25）：drafts 为空但有账单/物品/生词时也要展示 ——
          转的是"账单原文"而不是日程草稿，所以独立于 drafts.length 渲染 */}
      {bills.length > 0 ? (
        <View className={styles.resultCard}>
          <Text className={styles.sectionTitle}>{t('inbox.billsTitle', { n: String(bills.length) })}</Text>
          {bills.map((b, i) => (
            <Text key={`bill-${i}`} className={styles.itemSummary}>
              ¥{b.amount.toFixed(2)} · {b.title}{b.source ? `（${b.source}）` : ''}
            </Text>
          ))}
          <Button className={styles.secondaryButton} onClick={handleSaveBills}>
            {t('inbox.billsSaveAll', { n: String(bills.length) })}
          </Button>
        </View>
      ) : null}
      {shoppingHits.length > 0 ? (
        <View className={styles.resultCard}>
          <Text className={styles.sectionTitle}>{t('inbox.shoppingTitle', { n: String(shoppingHits.length) })}</Text>
          {shoppingHits.map((s, i) => (
            <Text key={`shop-${i}`} className={styles.itemSummary}>
              {s.title}{s.note ? ` — ${s.note}` : ''}
            </Text>
          ))}
          <Button className={styles.secondaryButton} onClick={handleSaveShopping}>
            {t('inbox.shoppingSaveAll', { n: String(shoppingHits.length) })}
          </Button>
        </View>
      ) : null}
      {vocabHits.length > 0 ? (
        <View className={styles.resultCard}>
          <Text className={styles.sectionTitle}>{t('inbox.vocabTitle', { n: String(vocabHits.length) })}</Text>
          {vocabHits.map((v, i) => (
            <Text key={`vocab-${i}`} className={styles.itemSummary}>
              {v.word} {v.meaning || ''}
            </Text>
          ))}
          <Button className={styles.secondaryButton} onClick={handleCopyVocab}>
            {t('inbox.vocabCopyAll')}
          </Button>
        </View>
      ) : null}

      {history.length > 0 ? (
        <>
          <Text className={styles.historyTitle}>{t('inbox.historyTitle')}</Text>
          {history.map((h) => (
            <View key={h.id} className={styles.historyItem}>
              <Text className={styles.historyIcon}>📥</Text>
              <View className={styles.historyBody}>
                <Text className={styles.historyText}>{h.text}</Text>
                <Text className={styles.historyMeta}>
                  {t('inbox.historyEntry', { n: h.count, time: fromNow(h.time) })}
                </Text>
              </View>
            </View>
          ))}
        </>
      ) : hasResultContent ? null : (
        /* 空态只在「真的什么都没有」时出现：草稿/账单/物品/生词/说明只要有一块在，
           再说「收件箱还没有内容」就是自相矛盾（2026-12-03） */
        <EmptyState icon='📥' title={t('inbox.emptyTitle')} hint={t('inbox.emptyHint')} />
      )}

      {/* 桌面右栏（p56/p57）：手机上 display:none，完全不占位。
          只呈现页面已有的真实数据：待整理草稿 + 处理记录。 */}
      <View className={styles.rail}>
        <View className={styles.railCard}>
          <Text className={styles.railTitle}>{t('inbox.railPending')}</Text>
          {drafts.length === 0 ? (
            <Text className={styles.railEmpty}>{t('inbox.railPendingEmpty')}</Text>
          ) : (
            drafts.slice(0, 3).map((d) => (
              <View key={d.key} className={styles.railRow}>
                <Text className={styles.railRowName}>{d.title}</Text>
                {d.time ? <Text className={styles.railRowMeta}>{d.time}</Text> : null}
              </View>
            ))
          )}
        </View>

        <View className={styles.railCard}>
          <Text className={styles.railTitle}>{t('inbox.railHistory')}</Text>
          {history.length === 0 ? (
            <Text className={styles.railEmpty}>{t('inbox.railHistoryEmpty')}</Text>
          ) : (
            history.slice(0, 3).map((h) => (
              <View key={h.id} className={styles.railRow}>
                <Text className={styles.railRowName}>{h.text}</Text>
                <Text className={styles.railRowMeta}>{fromNow(h.time)}</Text>
              </View>
            ))
          )}
        </View>
      </View>
      <FlowNextSteps from='inbox' />
    </View>
  );
}

export default InboxPage;
