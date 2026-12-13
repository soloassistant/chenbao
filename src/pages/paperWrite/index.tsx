/**
 * pages/paperWrite —— 手写卷面 H5 原型（2026-12-13 按新 PRD 重写：整页卷面即纸）。
 *
 * 与上一版的差别（旧布局已废弃，不在本文件保留）：
 *   · 底图是**原卷整页图**（官方 QP PDF 逐页渲染：题干/图表/留白横线都在原位），
 *     不是「题干 DOM 页眉 + 下面另开一块空白画布」；
 *   · ink canvas 覆盖整页、与底图同尺寸同变换；笔直接写在题目下方的横线上；
 *   · 笔迹**按页**存：`paperInk:<paperId>:<pageNo>`；坐标归一化 0–10000；
 *   · 题目只做**锚点** `{page,x,y,w,h}`（回看/错题定位用），不切割页面；
 *   · 单页上限 800 KB；空页不写空 key；第一阶段只存本机。
 *
 * 小程序不做（canvas 无压感、最大 1365×1365）；非 H5 环境只渲染说明卡。
 * 本文件只跑 H5，所以直接用 `<canvas>` / `<div>`（Taro 组件模型里没有画布与 DOM 克隆）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Slider } from '@tarojs/components';
import Taro, { useDidHide } from '@tarojs/taro';
import {
  type InkStorage,
  type InkStroke,
  type PageDoc,
  INK_UNIT,
  PAGE_MAX_BYTES,
  byteLength,
  clearPageKey,
  decodePage,
  emptyDoc,
  encodePage,
  hitStroke,
  pageBytes,
  pageInkKey,
  pointCount,
  readPage,
  savePage
} from './ink';
import { drawAll, drawSegment, drawStroke } from './render';
import { PAGE_MAX_ZOOM, PAPER, anchorBox, pageImageSrc, type PaperAnchor } from './paperPages';
import { extractQuestionInk, normalizeAnswerText, restoreAnswerBook, TEXT_MAX_CHARS, type AnswerBook } from '../../services/paperAnswer';
import {
  SPEECH_LANG_EN,
  SPEECH_LANG_ZH,
  createSpeechSession,
  detectSpeech,
  mergeTranscript,
  type SpeechSession
} from '../../services/paperSpeech';
import type { PaperStructure } from '../../services/paperExam';
import { downloadUrl, exportSheet } from './exportSheet';
import styles from './index.module.scss';

/** 抬笔后整页写入的防抖（PRD：300–500ms） */
const SAVE_DEBOUNCE_MS = 420;
/** 掌托冷却：抬笔后这段时间的触摸不落笔、不点按钮（PRD：300ms） */
const PALM_COOLDOWN_MS = 380;
/** 橡皮命中半径（屏幕 px，换算页面 px 用） */
const ERASE_SCREEN_PX = 14;
/** 双击复位 */
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_SLOP = 26;

type Tool = 'pen' | 'highlighter' | 'eraser' | 'lasso';

/** 普通笔可选颜色（黑/蓝/红）；荧光笔固定一支黄色半透明 */
const PEN_COLORS = [
  { id: 'black', name: '黑', value: '#1b2432' },
  { id: 'blue', name: '蓝', value: '#2f6df6' },
  { id: 'red', name: '红', value: '#d92b2b' }
] as const;
const HIGHLIGHT_COLOR = '#ffd93d';
type SavedState = 'idle' | 'dirty' | 'saved' | 'over' | 'error';

/**
 * 自评 / 作答状态的本机键前缀（与 `services/paperAnswer` 的 `answerBookKey` 同格式：
 * `paperAnswer:<paperId>:<qpHash|~>`）。前缀写成常量直拼，`verify:h5-coverage` 的 A3 组
 * 靠这个写法扫本地键，换成函数调用它会扫不到 —— 条目已登记在该脚本里。
 */
const PAPER_ANSWER_KEY_PREFIX = 'paperAnswer:';

function selfKey(paperId: string, qpHash: string): string {
  return PAPER_ANSWER_KEY_PREFIX + paperId + ':' + (qpHash || '~');
}

/** 页面对话文案：服务层只给稳定 code，人话归这里。 */
const SPEECH_COPY: Record<string, string> = {
  keyboard: '这个浏览器没有语音识别接口。点一下文字框，用键盘右下角的麦克风（系统听写）说话。',
  'no-question': '先在「题目」里选一道题，再开始说话。',
  'start-failed': '麦克风没能启动（可能被浏览器策略拦了），文字框里没有替你编内容。',
  'not-allowed': '麦克风权限被拒绝：在地址栏的权限设置里允许麦克风后重试，或改用键盘听写。',
  'service-not-allowed': '浏览器禁止了语音识别服务，改用键盘右下角的麦克风听写。',
  'audio-capture': '没找到可用的麦克风。',
  'no-speech': '没听到声音，再说一次。',
  network: '浏览器自带的识别服务连不上网，可改用键盘听写。',
  'language-not-supported': '这个浏览器不支持所选语言，换一个再试。',
  'unknown-error': '识别失败（浏览器没给具体原因）；文字框里是你自己说的内容，没有代你编。'
};

/** 自评落盘的信封：服务层快照 + 用户自填的满分（缺评分标准时用）。 */
interface SelfRecord {
  snap?: unknown;
  max?: Record<string, number>;
}

/** 服务层只给稳定 code（页面不许硬编码中文的旧门禁），文案归页面。 */
const SCORE_REASON: Record<string, string> = {
  'no-mark': '先填满分',
  'not-a-number': '请填数字',
  'not-integer': '请填整数',
  'out-of-range': '超出 0–满分'
};

interface InkOpAdd {
  kind: 'add';
  stroke: InkStroke;
}
interface InkOpErase {
  kind: 'erase';
  stroke: InkStroke;
  index: number;
}
interface InkOpClear {
  kind: 'clear';
  strokes: InkStroke[];
}
/** 套索：一次移动/缩放 = 一个 op（撤销回退整次变换） */
interface InkOpTransform {
  kind: 'transform';
  items: { stroke: InkStroke; before: number[]; after: number[] }[];
}
interface InkOpRemove {
  kind: 'remove';
  items: { stroke: InkStroke; index: number }[];
}
type InkOp = InkOpAdd | InkOpErase | InkOpClear | InkOpTransform | InkOpRemove;
interface History {
  undo: InkOp[];
  redo: InkOp[];
}

interface ViewState {
  scale: number;
  tx: number;
  ty: number;
  fit: number;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function pressureOf(e: PointerEvent): number {
  const p = typeof e.pressure === 'number' && Number.isFinite(e.pressure) ? e.pressure : 0;
  if (p > 0) return Math.min(1, Math.max(0.02, p));
  return 0.5;
}

function tiltOf(e: PointerEvent): { a?: number; tw?: number } {
  const p = e as PointerEvent & { altitudeAngle?: number; twist?: number };
  const out: { a?: number; tw?: number } = {};
  if (typeof p.altitudeAngle === 'number' && Number.isFinite(p.altitudeAngle) && p.altitudeAngle > 0) {
    out.a = Math.round(p.altitudeAngle * 1000);
  }
  if (typeof p.twist === 'number' && Number.isFinite(p.twist)) {
    out.tw = Math.round((((p.twist % 360) + 360) % 360) * (Math.PI / 180) * 1000);
  }
  return out;
}

/**
 * 存储后端（实测：本页产物里 `Taro.setStorageSync` 不存在，报
 * `e.setStorageSync is not a function`；Taro H5 的存储本来就是 localStorage + `{data}` 包装，
 * 所以按能力探测：有 Taro 用 Taro，没有就直写同样格式的 localStorage）。
 * 用了哪条由 `state().storageBackend` 如实暴露。
 */
function makeStorage(): { backend: 'taro' | 'localStorage'; storage: InkStorage } {
  const taro = Taro as unknown as {
    setStorageSync?: (key: string, value: unknown) => void;
    getStorageSync?: (key: string) => unknown;
  };
  if (typeof taro.setStorageSync === 'function' && typeof taro.getStorageSync === 'function') {
    return {
      backend: 'taro',
      storage: {
        getStorageSync: (key) => taro.getStorageSync?.(key),
        setStorageSync: (key, value) => taro.setStorageSync?.(key, value)
      }
    };
  }
  return {
    backend: 'localStorage',
    storage: {
      getStorageSync: (key) => {
        const raw = localStorage.getItem(key);
        if (!raw) return '';
        try {
          return (JSON.parse(raw) as { data?: unknown }).data;
        } catch {
          return '';
        }
      },
      setStorageSync: (key, value) => {
        localStorage.setItem(key, JSON.stringify({ data: value }));
      }
    }
  };
}

export default function PaperWritePage() {
  if (process.env.TARO_ENV !== 'h5') {
    return (
      <View className={styles.page}>
        <View className={styles.notice}>
          <Text className={styles.noticeTitle}>手写卷面原型仅 H5 可用</Text>
          <Text className={styles.noticeBody}>
            微信小程序 canvas 无压感、最大 1365×1365，本原型不做小程序端。请在浏览器里打开本页。
          </Text>
        </View>
      </View>
    );
  }
  return <PaperSheet />;
}

function PaperSheet() {
  const paper = PAPER;
  const pageCount = paper.pages.length;
  const [pageIdx, setPageIdx] = useState(0);
  const [tool, setToolState] = useState<Tool>('pen');
  const [penWidth, setPenWidthState] = useState(2.2);
  const [saved, setSaved] = useState<SavedState>('idle');
  const [banner, setBanner] = useState('');
  const [exportInfo, setExportInfo] = useState('');
  const [zoomLabel, setZoomLabel] = useState('100%');
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<'thumbs' | 'anchors'>('thumbs');
  const [inkColor, setInkColorState] = useState<string>('#1b2432');
  const [moreOpen, setMoreOpen] = useState(false);
  const [selectionBox, setSelectionBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [selectionCount, setSelectionCount] = useState(0);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [highlight, setHighlight] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [selfNo, setSelfNo] = useState<string | null>(null);
  const [selfOpen, setSelfOpen] = useState(false);
  /** 文字作答面板（语音/文字，默认收起；不占卷面） */
  const [answerOpen, setAnswerOpen] = useState(false);
  const [answerNo, setAnswerNo] = useState<string | null>(null);
  const [answerText, setAnswerTextState] = useState('');
  const [speechOn, setSpeechOn] = useState(false);
  const [speechHint, setSpeechHint] = useState('');
  const [speechLang, setSpeechLang] = useState<string>(SPEECH_LANG_ZH);
  const [, setTick] = useState(0);

  const page = paper.pages[Math.min(pageIdx, pageCount - 1)];
  const store = useMemo(makeStorage, []);

  const pageNoRef = useRef(page.no);
  const docsRef = useRef<Record<number, PageDoc>>({});
  const histRef = useRef<Record<number, History>>({});
  const viewRef = useRef<ViewState>({ scale: 1, tx: 0, ty: 0, fit: 1 });
  const stageSizeRef = useRef({ w: 0, h: 0 });
  const rectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  const liveRef = useRef<InkStroke | null>(null);
  const liveDrawnRef = useRef(0);
  const liveStartRef = useRef(0);
  const erasingRef = useRef(false);
  const saveTimerRef = useRef(0);
  const dirtyRef = useRef(false);
  const savedRef = useRef<SavedState>('idle');
  const bannerRef = useRef('');
  const penWidthRef = useRef(2.2);
  const toolRef = useRef<Tool>('pen');
  const inkColorRef = useRef<string>('#1b2432');
  const pressureRef = useRef(0);
  const pointerTypeRef = useRef('none');
  const corruptRef = useRef<number[]>([]);
  const rafRef = useRef(0);
  const penActiveRef = useRef(false);
  const penUntilRef = useRef(0);
  const palmBlockedRef = useRef(0);
  const lastTapRef = useRef({ t: 0, x: 0, y: 0 });
  const pointersRef = useRef<Map<number, { x: number; y: number; type: string }>>(new Map());
  const pinchRef = useRef<{ dist: number; midX: number; midY: number; scale: number; tx: number; ty: number } | null>(
    null
  );
  const lastTiltRef = useRef<{ altitudeAngle: number; twist: number | null } | null>(null);
  /** 套索选中：哪些笔 + 选中框（页面像素） */
  const selRef = useRef<{ indices: number[]; box: { x0: number; y0: number; x1: number; y1: number } } | null>(null);
  /** 套索拖拽：move 平移 / scale 缩放 / marquee 新框选 */
  const selDragRef = useRef<{
    mode: 'move' | 'scale' | 'marquee';
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    cx: number;
    cy: number;
    dx: number;
    dy: number;
    k: number;
  } | null>(null);

  /** 自评：用户自填满分（缺评分标准时）+ 答卷实例 + 面板开合（ref 供取证钩子读实时值） */
  const maxRef = useRef<Record<string, number>>({});
  const bookRef = useRef<AnswerBook | null>(null);
  const selfNoRef = useRef<string | null>(null);
  const selfOpenRef = useRef(false);
  const selfKeyRef = selfKey(paper.paperId, paper.qpHash || '');
  /** 文字作答（与笔迹同一份答卷快照，键仍是 paperAnswer:<paperId>:<qpHash>） */
  const answerOpenRef = useRef(false);
  const answerNoRef = useRef<string | null>(null);
  const answerTextRef = useRef('');
  const speechRef = useRef<SpeechSession | null>(null);
  const speechBaseRef = useRef('');
  const speechOnRef = useRef(false);
  const speechHintRef = useRef('');
  const speechLangRef = useRef<string>(SPEECH_LANG_ZH);
  /** 只能问一次：这个宿主到底有没有浏览器自带语音识别（iPad Safari 没有） */
  const speechCap = useMemo(() => detectSpeech(typeof window === 'undefined' ? null : window), []);

  const palmGuard = () => penActiveRef.current || performance.now() < penUntilRef.current;
  const markSaved = (next: SavedState) => {
    savedRef.current = next;
    setSaved(next);
  };

  const showBanner = (text: string) => {
    bannerRef.current = text;
    setBanner(text);
  };

  const syncUi = () => setTick((n) => n + 1);

  /* ---------------- 自评 / 作答状态（services/paperAnswer 提供服务层，落盘归本页） ---------------- */

  /** 一题的满分：用户自填优先，其次锚点自带的卷面分值，都没有 ⇒ 0（不是「0 分」，是「没有分值数据」）。 */
  const markOf = (a: PaperAnchor): number => {
    const own = maxRef.current[a.no];
    if (typeof own === 'number' && Number.isFinite(own) && own > 0) return own;
    const fromData = Number(a.mark);
    return Number.isFinite(fromData) && fromData > 0 ? fromData : 0;
  };

  /** 锚点 → `PaperStructure`。缺评分标准时 `markScheme` 如实为空 ⇒ 自评自动降级成手动总分。 */
  const selfStructure = (): PaperStructure => ({
    title: paper.title,
    totalMarks: paper.anchors.reduce((sum, a) => sum + markOf(a), 0),
    durationMin: 0,
    questions: paper.anchors.map((a) => ({
      no: a.no,
      mark: markOf(a),
      kind: 'written' as const,
      stem: '',
      options: [],
      answer: [],
      command: '',
      pageIndex: a.page - 1
    })),
    markScheme: (paper.markScheme || []).map((m) => {
      const points = m.points.map((p) => ({ code: p.code, mark: p.mark, text: p.text }));
      return { no: m.no, totalMark: points.reduce((s, p) => s + (Number(p.mark) || 0), 0), points };
    })
  });

  /** 答卷是懒建的：第一次渲染才读本机（服务层零 I/O，读写都在页面）。 */
  const selfBook = (): AnswerBook => {
    if (bookRef.current) return bookRef.current;
    let rec: SelfRecord = {};
    try {
      const raw = store.storage.getStorageSync(selfKeyRef);
      if (raw && typeof raw === 'object') rec = raw as SelfRecord;
    } catch {
      rec = {};
    }
    if (rec.max && typeof rec.max === 'object') maxRef.current = { ...rec.max };
    bookRef.current = restoreAnswerBook(
      { paperId: paper.paperId, qpHash: paper.qpHash, structure: selfStructure() },
      rec.snap
    );
    return bookRef.current;
  };

  const persistSelf = () => {
    const book = selfBook();
    try {
      /* 键在这里**直接由 selfKey(...) 产生**（不经过中间变量）：`verify:h5-coverage` 的 A3 组
         沿 `setStorageSync(<函数调用>)` 反查常量前缀，写成 `setStorageSync(someRef, …)` 它扫不到，
         会把已登记的 `paperAnswer:` 判成「已不存在」（A4 假红，2026-12-13 实测）。 */
      store.storage.setStorageSync(selfKey(paper.paperId, paper.qpHash || ''), {
        snap: book.snapshot(),
        max: maxRef.current
      });
    } catch {
      showBanner('自评没能写进本机存储（笔迹不受影响）');
    }
  };

  /** 自填满分：重建答卷（身份键不变），已勾/已填的分数原样带过去。 */
  const setSelfMax = (no: string, value: number) => {
    const before = selfBook().snapshot();
    const next = Math.max(0, Math.min(1000, Math.round(Number(value) || 0)));
    maxRef.current = { ...maxRef.current, [no]: next };
    bookRef.current = restoreAnswerBook(
      { paperId: paper.paperId, qpHash: paper.qpHash, structure: selfStructure() },
      before
    );
    persistSelf();
    syncUi();
  };

  const setSelfScore = (no: string, raw: string) => {
    selfBook().setManualScore(no, raw);
    persistSelf();
    syncUi();
  };

  const toggleSelfPoint = (no: string, key: string) => {
    selfBook().toggleSelfAssess(no, key);
    persistSelf();
    syncUi();
  };

  const openSelf = (no: string | null, open: boolean) => {
    selfNoRef.current = no;
    selfOpenRef.current = open;
    setSelfNo(no);
    setSelfOpen(open);
  };

  /** 取证用：面板状态 + 当前题的自评 + 整卷合计（不缓存，按需现算）。 */
  const selfSnapshot = () => {
    const book = selfBook();
    const no = selfNoRef.current;
    const anchor = no ? paper.anchors.find((a) => a.no === no) || null : null;
    const ink = anchor ? extractQuestionInk(loadDoc(anchor.page), anchor, paper.pages[0]) : null;
    const out = no ? book.selfAssess(no) : null;
    const sum = book.summary();
    return {
      open: selfOpenRef.current,
      no,
      key: selfKeyRef,
      page: anchor ? anchor.page : 0,
      inkTouched: !!ink && ink.touched,
      inkStrokes: ink ? ink.strokeIndexes.length : 0,
      mode: out ? out.mode : '',
      scored: out ? out.evaluated : false,
      awarded: out ? out.awarded : 0,
      max: out ? out.max : 0,
      reason: out ? out.reason : '',
      total: {
        evaluated: sum.selfAssess.evaluated,
        awarded: sum.selfAssess.awarded,
        max: sum.selfAssess.max,
        pending: sum.selfAssess.pending.length,
        unusable: sum.selfAssess.unusable.length
      }
    };
  };

  /** 取证用：文字作答面板 + 语音能力（`stored` 是本机快照里的值，可与输入框对照）。 */
  const answerSnapshot = () => {
    const book = selfBook();
    const no = answerNoRef.current;
    const texts = book
      .summary()
      .rows.filter((r) => r.text.hasText)
      .map((r) => ({ no: r.no, chars: r.text.chars }));
    return {
      open: answerOpenRef.current,
      no,
      key: selfKeyRef,
      text: answerTextRef.current,
      chars: answerTextRef.current.length,
      stored: no ? book.text(no) : '',
      maxChars: TEXT_MAX_CHARS,
      texts,
      speech: {
        supported: speechCap.supported,
        ctor: speechCap.ctor,
        reason: speechCap.reason,
        listening: speechOnRef.current,
        lang: speechLangRef.current,
        hint: speechHintRef.current
      }
    };
  };

  /* ---------------- 视图（适配 / 缩放 / 平移） ---------------- */
  const pageRect = () => paper.pages[0];

  const applyTransform = () => {
    const sheet = document.getElementById('paper-sheet');
    if (!sheet) return;
    const v = viewRef.current;
    sheet.style.transform = `translate(${v.tx}px, ${v.ty}px) scale(${v.scale})`;
    // 翻页浮层贴着卷面下沿（跟着平移/缩放走）；卷面比视口高时贴到视口底部，永远不跑到视口外
    const pager = document.getElementById('paper-pager');
    if (pager) {
      const paperBottom = v.ty + pageRect().h * v.scale;
      const top = Math.min(stageSizeRef.current.h - 52, Math.max(4, paperBottom + 6));
      pager.style.top = `${Math.round(top)}px`;
    }
    setZoomLabel(`${Math.round((v.scale / (v.fit || 1)) * 100)}%`);
  };

  const clampView = (v: ViewState): ViewState => {
    const { w: sw, h: sh } = stageSizeRef.current;
    const base = pageRect();
    const pw = base.w * v.scale;
    const ph = base.h * v.scale;
    let tx = v.tx;
    let ty = v.ty;
    if (pw <= sw) tx = (sw - pw) / 2;
    else tx = Math.min(0, Math.max(sw - pw, tx));
    // 竖排放不下时才允许上下平移；放得下就贴顶，不把卷面浮在视口中段（卷面优先）
    if (ph <= sh) ty = 0;
    else ty = Math.min(0, Math.max(sh - ph, ty));
    return { ...v, tx, ty };
  };

  const fitPage = () => {
    const { w: sw } = stageSizeRef.current;
    if (!sw) return;
    const base = pageRect();
    const fit = sw / base.w;
    const v = clampView({ scale: fit, tx: 0, ty: 0, fit });
    viewRef.current = v;
    applyTransform();
  };

  const zoomAt = (factor: number, cx: number, cy: number) => {
    const v = viewRef.current;
    const minScale = v.fit * 0.85;
    const maxScale = v.fit * PAGE_MAX_ZOOM;
    const next = Math.min(maxScale, Math.max(minScale, v.scale * factor));
    const k = next / v.scale;
    viewRef.current = clampView({
      ...v,
      scale: next,
      tx: cx - (cx - v.tx) * k,
      ty: cy - (cy - v.ty) * k
    });
    applyTransform();
  };

  /**
   * 把某个题目锚点挪进视口：自评面板展开会压缩卷面视口，
   * 当前题在页面下半部分时会被裁到视口外 —— 这里把它平移回来（只动 ty，不改缩放）。
   */
  const panToBox = (anchor: PaperAnchor) => {
    const base = pageRect();
    const box = anchorBox(anchor, base.w, base.h);
    const { w: sw, h: sh } = stageSizeRef.current;
    if (!sw || !sh) return;
    const v = viewRef.current;
    const margin = 10;
    const top = box.y * v.scale + v.ty;
    const bottom = top + box.h * v.scale;
    let ty = v.ty;
    if (bottom > sh - margin) ty -= Math.min(bottom - (sh - margin), Math.max(0, top - margin));
    if (top + (ty - v.ty) < margin) ty = margin - top;
    if (ty === v.ty) return;
    viewRef.current = clampView({ ...v, ty });
    applyTransform();
  };

  /* ---------------- 文档 / 存储 ---------------- */

  const loadDoc = (no: number): PageDoc => {
    const cached = docsRef.current[no];
    if (cached) return cached;
    let raw: unknown = undefined;
    try {
      raw = readPage(store.storage, paper.paperId, no);
    } catch {
      raw = undefined;
    }
    let doc = emptyDoc();
    if (raw !== undefined && raw !== null && raw !== '') {
      const decoded = decodePage(raw);
      if (decoded) doc = decoded;
      else if (!corruptRef.current.includes(no)) corruptRef.current.push(no);
    }
    docsRef.current[no] = doc;
    return doc;
  };

  const historyOf = (no: number): History => {
    if (!histRef.current[no]) histRef.current[no] = { undo: [], redo: [] };
    return histRef.current[no];
  };

  const pushOp = (op: InkOp) => {
    const h = historyOf(pageNoRef.current);
    h.undo.push(op);
    h.redo.length = 0;
  };

  const paintPage = () => {
    const canvas = document.getElementById('paper-canvas') as HTMLCanvasElement | null;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawAll(ctx, loadDoc(pageNoRef.current), canvas.width, canvas.height);
    if (liveRef.current) drawStroke(ctx, liveRef.current, canvas.width, canvas.height);
    liveDrawnRef.current = liveRef.current ? liveRef.current.points.length / 4 : 0;
  };

  const schedulePaint = () => {
    if (rafRef.current) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = 0;
      const canvas = document.getElementById('paper-canvas') as HTMLCanvasElement | null;
      const ctx = canvas ? canvas.getContext('2d') : null;
      const live = liveRef.current;
      if (!canvas || !ctx || !live) return;
      const n = live.points.length / 4;
      for (let i = Math.max(1, liveDrawnRef.current); i < n; i += 1) {
        drawSegment(ctx, live, i, canvas.width, canvas.height);
      }
      liveDrawnRef.current = n;
    });
  };

  const scheduleSave = () => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = 0;
      persistCurrent();
    }, SAVE_DEBOUNCE_MS);
  };

  const markDirty = () => {
    dirtyRef.current = true;
    markSaved('dirty');
    scheduleSave();
  };

  /** 立即写盘（切页 / 离开 / 手动 flush）。空页删 key，超限提示且不写。 */
  const persistCurrent = (): boolean => {
    if (!dirtyRef.current) return true;
    const no = pageNoRef.current;
    const doc = loadDoc(no);
    doc.updatedAt = Date.now();
    if (!doc.strokes.length) {
      try {
        clearPageKey(store.storage, paper.paperId, no);
      } catch {
        /* 删不掉不阻塞 */
      }
      dirtyRef.current = false;
      markSaved('saved');
      syncUi();
      return true;
    }
    const bytes = byteLength(encodePage(doc));
    if (bytes > PAGE_MAX_BYTES) {
      markSaved('over');
      showBanner(
        `本页笔迹 ${formatBytes(bytes)} 已超过单页上限 ${formatBytes(PAGE_MAX_BYTES)}，最后一次改动没有写入本机。擦掉/撤销一部分后会自动重试保存。`
      );
      syncUi();
      return false;
    }
    try {
      savePage(store.storage, paper.paperId, no, doc);
      dirtyRef.current = false;
      markSaved('saved');
      showBanner('');
      syncUi();
      return true;
    } catch (err) {
      markSaved('error');
      showBanner(`写入本机失败（${err instanceof Error ? err.message : String(err)}）。笔迹还在，请别刷新。`);
      syncUi();
      return false;
    }
  };

  const flush = () => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = 0;
    }
    persistCurrent();
  };

  const goPage = (idx: number) => {
    const next = Math.max(0, Math.min(pageCount - 1, idx));
    const target = paper.pages[next];
    if (target.no === pageNoRef.current) return;
    flush();
    pageNoRef.current = target.no;
    setPageIdx(next);
    setConfirmClear(false);
    setHighlight(null);
    openSelf(null, false);
    setSelection(null);
    setMarquee(null);
    selDragRef.current = null;
    setBanner(corruptRef.current.includes(target.no) ? '本页存档损坏，已按空白页打开' : '');
    liveRef.current = null;
    liveDrawnRef.current = 0;
    window.requestAnimationFrame(() => {
      const canvas = document.getElementById('paper-canvas') as HTMLCanvasElement | null;
      if (canvas) {
        canvas.width = target.w;
        canvas.height = target.h;
      }
      const img = document.getElementById('paper-base') as HTMLImageElement | null;
      if (img) img.src = pageImageSrc(target.no);
      paintPage();
      fitPage();
      syncUi();
    });
  };

  /**
   * 点题目锚点：跳页 + 高亮 + 打开该题自评面板（三个入口共用这一条路径：
   * 取证钩子 `showAnchor`、「题目」页签的行、以后的错题回看）。
   */
  const openAnchor = (anchorIdx: number): boolean => {
    const a = paper.anchors[anchorIdx];
    if (!a) return false;
    const box = anchorBox(a, paper.pages[0].w, paper.pages[0].h);
    goPage(a.page - 1);
    setHighlight(box);
    window.setTimeout(() => setHighlight(null), 2500);
    openSelf(a.no, true);
    /* 文字面板开着时，换题要跟着换（不然会把 A 题的答案写到 B 题上） */
    if (answerOpenRef.current) syncAnswerTarget(a.no);
    // 面板展开后视口变矮 ⇒ 再挪一次（此时 ResizeObserver 的 fit 已跑过）
    window.setTimeout(() => panToBox(a), 180);
    return true;
  };

  /**
   * 当前页里离视口中心最近的锚点（= 用户正在看/正在写的那道题）。
   * 本页没有锚点 ⇒ -1，如实说，不打开一个别的页的面板。
   */
  const nearestAnchorIdx = (): number => {
    const pageNo = pageNoRef.current;
    const onPage = paper.anchors
      .map((a, idx) => ({ a, idx }))
      .filter((it) => it.a.page === pageNo);
    if (!onPage.length) return -1;
    const base = pageRect();
    const v = viewRef.current;
    const { w: sw, h: sh } = stageSizeRef.current;
    const cx = ((sw / 2 - v.tx) / v.scale / base.w) * INK_UNIT;
    const cy = ((sh / 2 - v.ty) / v.scale / base.h) * INK_UNIT;
    let best = onPage[0].idx;
    let bestD = Infinity;
    for (const it of onPage) {
      const d = Math.hypot(it.a.x + it.a.w / 2 - cx, it.a.y + it.a.h / 2 - cy);
      if (d < bestD) {
        bestD = d;
        best = it.idx;
      }
    }
    return best;
  };

  /**
   * 底部「自评」胶囊：一次点击打开当前这道题的自评面板。
   */
  const selfEntry = () => {
    if (selfOpenRef.current) {
      openSelf(selfNoRef.current, false);
      return;
    }
    const best = nearestAnchorIdx();
    if (best < 0) {
      setBanner('本页没有题目锚点，翻到有题的页再自评');
      return;
    }
    openAnchor(best);
  };

  /* ---------------- 文字作答 / 语音输入 ----------------
   *
   * 每题一层文字：与笔迹**并存**（笔迹在 `paperInk:*`，文字在 `paperAnswer:*` 快照里），
   * 互不覆盖。语音只拿浏览器回调里的字符串：不抓音频、不落盘、不上传。
   */

  const setSpeech = (on: boolean) => {
    speechOnRef.current = on;
    setSpeechOn(on);
  };

  const setHint = (code: string) => {
    speechHintRef.current = code;
    setSpeechHint(code);
  };

  const setAnswerText = (value: string) => {
    answerTextRef.current = value;
    setAnswerTextState(value);
  };

  const focusAnswerInput = () => {
    const el = document.getElementById('answer-text') as HTMLTextAreaElement | null;
    el?.focus();
  };

  /** 写某题文字并落盘（清空 = 传 ''，服务层不写空值）。 */
  const commitAnswer = (no: string, text: string) => {
    if (!no) return false;
    const ok = selfBook().setText(no, text);
    if (ok) persistSelf();
    syncUi();
    return ok;
  };

  /** 把面板切到某题（题号不认识就什么都不做，不静默换题）。 */
  const syncAnswerTarget = (no: string) => {
    if (!paper.anchors.some((a) => a.no === no)) return false;
    answerNoRef.current = no;
    setAnswerNo(no);
    setAnswerText(selfBook().text(no));
    setHint('');
    return true;
  };

  /**
   * 本页没有锚点时退到「页码最近的那道题」。
   * 锚点表只有 11 题（20 页卷面），大多数页确实没有锚点 —— 不该让「语音」在那几页变成死按钮，
   * 但也不能假装本页有题：切页 + 明确横幅说清楚跳到了哪一题。
   */
  const nearestAnchorByPage = (): number => {
    if (!paper.anchors.length) return -1;
    const pageNo = pageNoRef.current;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < paper.anchors.length; i += 1) {
      const d = Math.abs(paper.anchors[i].page - pageNo);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  };

  /** 打开文字面板：优先「已选中的题」，否则本页离视口中心最近的那道，再否则页码最近的那道。 */
  const openAnswer = (no?: string | null) => {
    let target = String(no ?? selfNoRef.current ?? '').trim();
    if (!target) {
      let idx = nearestAnchorIdx();
      let moved = false;
      if (idx < 0) {
        idx = nearestAnchorByPage();
        moved = idx >= 0;
      }
      if (idx >= 0) {
        const a = paper.anchors[idx];
        target = a.no;
        if (moved) {
          goPage(a.page - 1);
          setBanner(`本页没有题目锚点，已切到第 ${a.no} 题（第 ${a.page} 页）再作答`);
        }
      }
    }
    if (!target) {
      setBanner('这份卷面还没有题目锚点，暂时没有题可以写文字答案');
      return false;
    }
    /* 面板说的是「第 N 题（第 X 页）」，卷面就得停在那页 —— 否则会出现「面板讲第 2 页、卷面在第 1 页」。 */
    const anchor = paper.anchors.find((a) => a.no === target) || null;
    if (anchor && anchor.page !== pageNoRef.current) goPage(anchor.page - 1);
    answerOpenRef.current = true;
    setAnswerOpen(true);
    setMoreOpen(false);
    openSelf(target, true);
    syncAnswerTarget(target);
    return true;
  };

  const closeAnswer = () => {
    speechRef.current?.abort();
    speechRef.current = null;
    setSpeech(false);
    setHint('');
    answerOpenRef.current = false;
    setAnswerOpen(false);
  };

  /** 上一题 / 下一题：按锚点表顺序走，跳到对应的页。 */
  const answerStep = (dir: number) => {
    const cur = answerNoRef.current;
    const at = paper.anchors.findIndex((a) => a.no === cur);
    const next = at < 0 ? 0 : at + dir;
    if (next < 0 || next >= paper.anchors.length) return;
    const a = paper.anchors[next];
    speechRef.current?.abort();
    speechRef.current = null;
    setSpeech(false);
    goPage(a.page - 1);
    syncAnswerTarget(a.no);
    openSelf(a.no, true);
  };

  const onAnswerInput = (value: string) => {
    setAnswerText(value);
    const no = answerNoRef.current;
    if (no) commitAnswer(no, value);
  };

  const clearAnswer = () => {
    const no = answerNoRef.current;
    speechRef.current?.abort();
    speechRef.current = null;
    setSpeech(false);
    setHint('');
    setAnswerText('');
    if (no) commitAnswer(no, '');
  };

  /**
   * 点麦克风。
   * 有 API ⇒ 真识别（连续、实时进文字框）；没有 API ⇒ **只聚焦文字框 + 提示键盘听写**，
   * 不申请麦克风权限、不产生任何文字（iPad Safari 走这条）。
   */
  const toggleMic = () => {
    const no = answerNoRef.current;
    if (!no) {
      setHint('no-question');
      return;
    }
    if (speechOnRef.current) {
      speechRef.current?.stop();
      setSpeech(false);
      return;
    }
    if (!speechCap.supported) {
      focusAnswerInput();
      setHint('keyboard');
      return;
    }
    speechRef.current?.abort();
    speechBaseRef.current = answerTextRef.current;
    const session = createSpeechSession(window, {
      lang: speechLangRef.current,
      onStart: () => {
        setSpeech(true);
        setHint('');
      },
      onFinal: (text) => {
        const merged = normalizeAnswerText(mergeTranscript(speechBaseRef.current, text));
        speechBaseRef.current = merged;
        setAnswerText(merged);
        commitAnswer(no, merged);
      },
      onInterim: (text) => {
        /* 中间结果只进输入框（还没说完的话不该落盘） */
        setAnswerText(mergeTranscript(speechBaseRef.current, text));
      },
      onError: (code) => {
        setSpeech(false);
        setHint(code);
      },
      onEnd: () => {
        setSpeech(false);
      }
    });
    if (!session) {
      focusAnswerInput();
      setHint('keyboard');
      return;
    }
    speechRef.current = session;
    if (!session.start()) {
      setSpeech(false);
      setHint('start-failed');
    }
  };

  /** 语言：构造器只认构造时设的 lang ⇒ 换语言要重开一次识别。 */
  const toggleLang = () => {
    const next = speechLangRef.current === SPEECH_LANG_ZH ? SPEECH_LANG_EN : SPEECH_LANG_ZH;
    speechLangRef.current = next;
    setSpeechLang(next);
    if (speechOnRef.current) {
      speechRef.current?.stop();
      setSpeech(false);
      setHint('');
    }
  };

  /* ---------------- 笔 / 橡皮 ---------------- */

  const addPoint = (e: PointerEvent) => {
    const live = liveRef.current;
    const rect = rectRef.current;
    if (!live || !rect) return;
    const x = Math.min(INK_UNIT, Math.max(0, Math.round(((e.clientX - rect.left) / rect.width) * INK_UNIT)));
    const y = Math.min(INK_UNIT, Math.max(0, Math.round(((e.clientY - rect.top) / rect.height) * INK_UNIT)));
    const n = live.points.length;
    if (n >= 4) {
      const lx = (live.points[n - 4] / INK_UNIT) * rect.width;
      const ly = (live.points[n - 3] / INK_UNIT) * rect.height;
      if (Math.hypot((x / INK_UNIT) * rect.width - lx, (y / INK_UNIT) * rect.height - ly) < 0.8) return;
    }
    const p = Math.round(pressureOf(e) * 255);
    pressureRef.current = p / 255;
    pointerTypeRef.current = e.pointerType;
    if (e.pointerType === 'pen') {
      const tilt = tiltOf(e);
      if (tilt.a && !live.a) live.a = tilt.a;
      if (tilt.tw !== undefined) live.tw = tilt.tw;
      lastTiltRef.current = {
        altitudeAngle: (tilt.a || 0) / 1000,
        twist: tilt.tw !== undefined ? tilt.tw / 1000 : null
      };
    }
    live.points.push(x, y, p, Math.max(0, Math.round(performance.now() - liveStartRef.current)));
  };

  const eraseAt = (clientX: number, clientY: number) => {
    const rect = rectRef.current;
    if (!rect) return;
    const base = pageRect();
    const px = ((clientX - rect.left) / rect.width) * base.w;
    const py = ((clientY - rect.top) / rect.height) * base.h;
    const tol = ERASE_SCREEN_PX / Math.max(0.2, viewRef.current.scale);
    const doc = loadDoc(pageNoRef.current);
    const hits: number[] = [];
    for (let i = doc.strokes.length - 1; i >= 0; i -= 1) {
      if (hitStroke(doc.strokes[i], px, py, tol, base.w, base.h)) hits.push(i);
    }
    // 笔优先：这一下碰到普通笔，就只擦普通笔，不连带擦掉压在下面的荧光笔（反之才擦荧光笔）
    const penHits = hits.filter((i) => doc.strokes[i].tool !== 'highlighter');
    const group = penHits.length ? penHits : hits;
    let removed = 0;
    for (const i of group) {
      const stroke = doc.strokes[i];
      doc.strokes.splice(i, 1);
      pushOp({ kind: 'erase', stroke, index: i });
      removed += 1;
    }
    if (removed) {
      markDirty();
      paintPage();
      syncUi();
    }
  };

  /* ---------------- 套索（框选 / 移动 / 缩放 / 删除） ---------------- */

  const toPagePoint = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const rect = rectRef.current;
    if (!rect) return null;
    const base = pageRect();
    return { x: ((clientX - rect.left) / rect.width) * base.w, y: ((clientY - rect.top) / rect.height) * base.h };
  };

  const setSelection = (sel: { indices: number[]; box: { x0: number; y0: number; x1: number; y1: number } } | null) => {
    selRef.current = sel;
    setSelectionCount(sel ? sel.indices.length : 0);
    setSelectionBox(
      sel
        ? { x: sel.box.x0, y: sel.box.y0, w: Math.max(1, sel.box.x1 - sel.box.x0), h: Math.max(1, sel.box.y1 - sel.box.y0) }
        : null
    );
  };

  const boxOf = (doc: PageDoc, indices: number[]) => {
    const base = pageRect();
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const i of indices) {
      const pts = doc.strokes[i]?.points || [];
      for (let k = 0; k < pts.length; k += 4) {
        const px = (pts[k] / INK_UNIT) * base.w;
        const py = (pts[k + 1] / INK_UNIT) * base.h;
        x0 = Math.min(x0, px);
        y0 = Math.min(y0, py);
        x1 = Math.max(x1, px);
        y1 = Math.max(y1, py);
      }
    }
    if (!Number.isFinite(x0)) return { x0: 0, y0: 0, x1: 0, y1: 0 };
    return { x0, y0, x1, y1 };
  };

  /** 框选：只要有一笔的任一采样点落在矩形内就算选中（页面像素坐标）。探测/UI 共用。 */
  const selectRect = (x0: number, y0: number, x1: number, y1: number): number => {
    const doc = loadDoc(pageNoRef.current);
    const base = pageRect();
    const minX = Math.min(x0, x1);
    const maxX = Math.max(x0, x1);
    const minY = Math.min(y0, y1);
    const maxY = Math.max(y0, y1);
    const indices: number[] = [];
    doc.strokes.forEach((stroke, i) => {
      const pts = stroke.points;
      for (let k = 0; k < pts.length; k += 4) {
        const px = (pts[k] / INK_UNIT) * base.w;
        const py = (pts[k + 1] / INK_UNIT) * base.h;
        if (px >= minX && px <= maxX && py >= minY && py <= maxY) {
          indices.push(i);
          return;
        }
      }
    });
    if (!indices.length) {
      setSelection(null);
      return 0;
    }
    setSelection({ indices, box: boxOf(doc, indices) });
    return indices.length;
  };

  /** 平移 + 统一缩放（围绕选中框中心），一次调用 = 一个可撤销 op。 */
  const transformSelection = (dx: number, dy: number, k: number): number => {
    const sel = selRef.current;
    if (!sel) return 0;
    const doc = loadDoc(pageNoRef.current);
    const base = pageRect();
    const cx = (sel.box.x0 + sel.box.x1) / 2;
    const cy = (sel.box.y0 + sel.box.y1) / 2;
    const factor = Math.min(8, Math.max(0.1, k || 1));
    const items: { stroke: InkStroke; before: number[]; after: number[] }[] = [];
    for (const i of sel.indices) {
      const stroke = doc.strokes[i];
      if (!stroke) continue;
      const before = stroke.points.slice();
      const pts = stroke.points.slice();
      for (let j = 0; j + 3 < pts.length; j += 4) {
        const px = (pts[j] / INK_UNIT) * base.w;
        const py = (pts[j + 1] / INK_UNIT) * base.h;
        const nx = cx + (px - cx) * factor + dx;
        const ny = cy + (py - cy) * factor + dy;
        pts[j] = Math.min(INK_UNIT, Math.max(0, Math.round((nx / base.w) * INK_UNIT)));
        pts[j + 1] = Math.min(INK_UNIT, Math.max(0, Math.round((ny / base.h) * INK_UNIT)));
      }
      stroke.points = pts;
      items.push({ stroke, before, after: pts.slice() });
    }
    if (!items.length) return 0;
    pushOp({ kind: 'transform', items });
    markDirty();
    paintPage();
    setSelection({ indices: sel.indices, box: boxOf(doc, sel.indices) });
    syncUi();
    return items.length;
  };

  const deleteSelection = (): number => {
    const sel = selRef.current;
    if (!sel) return 0;
    const doc = loadDoc(pageNoRef.current);
    const items: { stroke: InkStroke; index: number }[] = [];
    const indices = sel.indices.slice().sort((a, b) => a - b);
    for (let i = indices.length - 1; i >= 0; i -= 1) {
      const idx = indices[i];
      const stroke = doc.strokes[idx];
      if (!stroke) continue;
      doc.strokes.splice(idx, 1);
      items.push({ stroke, index: idx });
    }
    if (!items.length) return 0;
    pushOp({ kind: 'remove', items });
    setSelection(null);
    markDirty();
    paintPage();
    syncUi();
    return items.length;
  };
  const undo = (): boolean => {
    const h = historyOf(pageNoRef.current);
    const op = h.undo.pop();
    if (!op) return false;
    const doc = loadDoc(pageNoRef.current);
    if (op.kind === 'add') {
      const i = doc.strokes.indexOf(op.stroke);
      if (i >= 0) doc.strokes.splice(i, 1);
    } else if (op.kind === 'erase') {
      doc.strokes.splice(Math.min(op.index, doc.strokes.length), 0, op.stroke);
    } else if (op.kind === 'transform') {
      for (const item of op.items) item.stroke.points = item.before.slice();
    } else if (op.kind === 'remove') {
      for (const item of op.items.slice().sort((a, b) => a.index - b.index)) {
        doc.strokes.splice(Math.min(item.index, doc.strokes.length), 0, item.stroke);
      }
    } else {
      doc.strokes = op.strokes.slice();
    }
    h.redo.push(op);
    markDirty();
    setSelection(null);
    paintPage();
    syncUi();
    return true;
  };

  const redo = (): boolean => {
    const h = historyOf(pageNoRef.current);
    const op = h.redo.pop();
    if (!op) return false;
    const doc = loadDoc(pageNoRef.current);
    if (op.kind === 'add') {
      doc.strokes.push(op.stroke);
    } else if (op.kind === 'erase') {
      const i = doc.strokes.indexOf(op.stroke);
      if (i >= 0) doc.strokes.splice(i, 1);
    } else if (op.kind === 'transform') {
      for (const item of op.items) item.stroke.points = item.after.slice();
    } else if (op.kind === 'remove') {
      for (const item of op.items.slice().sort((a, b) => b.index - a.index)) {
        const i = doc.strokes.indexOf(item.stroke);
        if (i >= 0) doc.strokes.splice(i, 1);
      }
    } else {
      doc.strokes = [];
    }
    h.undo.push(op);
    markDirty();
    setSelection(null);
    paintPage();
    syncUi();
    return true;
  };

  const clearPage = () => {
    const doc = loadDoc(pageNoRef.current);
    if (!doc.strokes.length) return;
    pushOp({ kind: 'clear', strokes: doc.strokes.slice() });
    doc.strokes = [];
    markDirty();
    paintPage();
    syncUi();
  };

  const setTool = (next: Tool) => {
    toolRef.current = next;
    setToolState(next);
  };

  const setPenWidth = (next: number) => {
    penWidthRef.current = next;
    setPenWidthState(next);
  };

  /** 屏幕笔宽 → 页面单位（存页面尺度；缩放不改变已写笔迹的粗细）。荧光笔按屏幕 7 倍宽。 */
  const pageWidthOfPen = () => {
    const screen = toolRef.current === 'highlighter' ? Math.max(10, penWidthRef.current * 7) : penWidthRef.current;
    return screen / Math.max(0.05, viewRef.current.scale);
  };

  /* ---------------- 导出 ---------------- */

  const exportPage = async (opts?: { download?: boolean }) => {
    const img = document.getElementById('paper-base') as HTMLImageElement | null;
    if (!img || !img.complete || !img.naturalWidth) throw new Error('底图还没加载完');
    const no = pageNoRef.current;
    const result = await exportSheet(img, loadDoc(no), `${paper.title} · 第 ${no} 页`);
    if (opts?.download !== false) {
      downloadUrl(result.url, `paper-${paper.paperId}-p${String(no).padStart(2, '0')}.png`);
    }
    setExportInfo(
      `已导出 ${result.width}×${result.height} · ${formatBytes(result.bytes)} · 笔迹像素 ${result.inkPixels}`
    );
    return result as unknown as Record<string, unknown>;
  };

  /* ---------------- 状态快照（取证用） ---------------- */

  const stateSnapshot = (): Record<string, unknown> => {
    const no = pageNoRef.current;
    const doc = loadDoc(no);
    const h = histRef.current[no];
    let stored = 0;
    try {
      stored = (localStorage.getItem(pageInkKey(paper.paperId, no)) ?? '').length;
    } catch {
      stored = 0;
    }
    const base = document.getElementById('paper-base') as HTMLImageElement | null;
    const canvas = document.getElementById('paper-canvas') as HTMLCanvasElement | null;
    return {
      ready: true,
      paperId: paper.paperId,
      pageNo: no,
      pageIndex: paper.pages.findIndex((p) => p.no === no),
      pageCount,
      key: pageInkKey(paper.paperId, no),
      storageBackend: store.backend,
      strokes: doc.strokes.length,
      points: pointCount(doc),
      docBytes: pageBytes(doc),
      storedBytes: stored,
      saved: savedRef.current,
      tool: toolRef.current,
      penWidth: penWidthRef.current,
      lastPressure: pressureRef.current,
      lastPointerType: pointerTypeRef.current,
      lastTilt: lastTiltRef.current,
      palmBlocked: palmBlockedRef.current,
      penActive: penActiveRef.current,
      cooldownLeft: Math.max(0, Math.round(penUntilRef.current - performance.now())),
      undoDepth: h ? h.undo.length : 0,
      redoDepth: h ? h.redo.length : 0,
      banner: bannerRef.current,
      corrupt: corruptRef.current.slice(),
      view: {
        scale: Number(viewRef.current.scale.toFixed(4)),
        fit: Number(viewRef.current.fit.toFixed(4)),
        zoomPct: Math.round((viewRef.current.scale / (viewRef.current.fit || 1)) * 100)
      },
      base: base ? { loaded: base.complete, w: base.naturalWidth, h: base.naturalHeight } : null,
      canvas: canvas ? { w: canvas.width, h: canvas.height } : null,
      self: selfSnapshot(),
      answer: answerSnapshot()
    };
  };

  /* ---------------- 生命周期 ---------------- */

  const syncNavOffset = () => {
    const root = document.getElementById('paper-write-root');
    if (!root) return;
    let width = 0;
    for (const node of Array.from(document.querySelectorAll('[class*="__nav"]'))) {
      const el = node as HTMLElement;
      const cs = window.getComputedStyle(el);
      if (cs.position !== 'fixed' || cs.display === 'none') continue;
      const box = el.getBoundingClientRect();
      if (box.left <= 1 && box.width > 40 && box.width < 420 && box.height > window.innerHeight * 0.6) {
        width = Math.max(width, Math.round(box.width));
      }
    }
    if (width) root.style.paddingLeft = `${width}px`;
    else if (window.innerWidth < 600) root.style.paddingLeft = '';
  };

  useEffect(() => {
    const stage = document.getElementById('paper-stage');
    const sheet = document.getElementById('paper-sheet');
    const canvas = document.getElementById('paper-canvas') as HTMLCanvasElement | null;
    if (!stage || !sheet || !canvas) return undefined;

    canvas.width = paper.pages[0].w;
    canvas.height = paper.pages[0].h;
    const img0 = document.getElementById('paper-base') as HTMLImageElement | null;
    if (img0) img0.src = pageImageSrc(paper.pages[0].no);
    paintPage();

    const measure = () => {
      const r = stage.getBoundingClientRect();
      stageSizeRef.current = { w: r.width, h: r.height };
      fitPage();
      syncNavOffset();
    };
    measure();
    // 左侧全局导航可能比本页晚挂载（页面自己的 z-index 越不过外层层叠上下文）⇒ 前 2 秒补几次
    const navTimers = [0, 120, 320, 700, 1200, 2000].map((ms) => window.setTimeout(syncNavOffset, ms));

    const onDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      // 卷面上浮着的控件（翻页、选中操作条、更多抽屉）不吃笔：否则点按钮会顺手落一个墨点
      const target = e.target as Element | null;
      if (target && typeof target.closest === 'function' && target.closest('[data-ui="1"]')) return;
      if (e.pointerType === 'touch' && palmGuard()) {
        palmBlockedRef.current += 1;
        return;
      }
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
      const sheetRect = sheet.getBoundingClientRect();
      rectRef.current = { left: sheetRect.left, top: sheetRect.top, width: sheetRect.width, height: sheetRect.height };

      if (pointersRef.current.size === 2) {
        // 进入双指缩放前，把手里的半笔提交掉（不丢墨）
        const live = liveRef.current;
        liveRef.current = null;
        if (live && live.points.length >= 4) {
          const doc = loadDoc(pageNoRef.current);
          doc.strokes.push(live);
          pushOp({ kind: 'add', stroke: live });
          markDirty();
          paintPage();
          syncUi();
        }
        const pts = Array.from(pointersRef.current.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        const v = viewRef.current;
        pinchRef.current = {
          dist: Math.max(1, dist),
          midX: (pts[0].x + pts[1].x) / 2,
          midY: (pts[0].y + pts[1].y) / 2,
          scale: v.scale,
          tx: v.tx,
          ty: v.ty
        };
        return;
      }
      if (pointersRef.current.size > 2) return;

      const inside =
        e.clientX >= sheetRect.left &&
        e.clientX <= sheetRect.right &&
        e.clientY >= sheetRect.top &&
        e.clientY <= sheetRect.bottom;
      if (!inside) return;

      e.preventDefault();
      if (e.pointerType === 'pen') {
        penActiveRef.current = true;
        const tilt = tiltOf(e);
        if (tilt.a) lastTiltRef.current = { altitudeAngle: tilt.a / 1000, twist: tilt.tw !== undefined ? tilt.tw / 1000 : null };
      }
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        /* 捕获失败不影响书写 */
      }
      if (toolRef.current === 'lasso') {
        const p = toPagePoint(e.clientX, e.clientY);
        if (!p) return;
        const sel = selRef.current;
        const hitScale =
          sel &&
          Math.hypot(p.x - sel.box.x1, p.y - sel.box.y1) < 22 / Math.max(0.2, viewRef.current.scale);
        if (sel && hitScale) {
          selDragRef.current = { mode: 'scale', startX: p.x, startY: p.y, lastX: p.x, lastY: p.y, cx: (sel.box.x0 + sel.box.x1) / 2, cy: (sel.box.y0 + sel.box.y1) / 2, dx: 0, dy: 0, k: 1 };
        } else if (sel && p.x >= sel.box.x0 && p.x <= sel.box.x1 && p.y >= sel.box.y0 && p.y <= sel.box.y1) {
          selDragRef.current = { mode: 'move', startX: p.x, startY: p.y, lastX: p.x, lastY: p.y, cx: 0, cy: 0, dx: 0, dy: 0, k: 1 };
        } else {
          selDragRef.current = { mode: 'marquee', startX: p.x, startY: p.y, lastX: p.x, lastY: p.y, cx: 0, cy: 0, dx: 0, dy: 0, k: 1 };
          setSelection(null);
          setMarquee({ x: p.x, y: p.y, w: 0, h: 0 });
        }
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          /* 忽略 */
        }
        return;
      }
      if (toolRef.current === 'eraser') {
        erasingRef.current = true;
        eraseAt(e.clientX, e.clientY);
        return;
      }
      liveStartRef.current = performance.now();
      const strokeTool = toolRef.current === 'highlighter' ? 'highlighter' : 'pen';
      liveRef.current = {
        tool: strokeTool,
        color: strokeTool === 'highlighter' ? HIGHLIGHT_COLOR : inkColorRef.current,
        width: pageWidthOfPen(),
        points: []
      };
      liveDrawnRef.current = 0;
      addPoint(e);
      schedulePaint();
      setConfirmClear(false);
    };

    const onMove = (e: PointerEvent) => {
      const tracked = pointersRef.current.get(e.pointerId);
      if (tracked) {
        tracked.x = e.clientX;
        tracked.y = e.clientY;
      }
      if (pinchRef.current && pointersRef.current.size >= 2) {
        const pts = Array.from(pointersRef.current.values()).slice(0, 2);
        const dist = Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const start = pinchRef.current;
        const v = viewRef.current;
        const nextScale = Math.min(v.fit * PAGE_MAX_ZOOM, Math.max(v.fit * 0.85, start.scale * (dist / start.dist)));
        const k = nextScale / start.scale;
        viewRef.current = clampView({
          scale: nextScale,
          tx: midX - (start.midX - start.tx) * k,
          ty: midY - (start.midY - start.ty) * k,
          fit: v.fit
        });
        applyTransform();
        return;
      }
      const lassoDrag = selDragRef.current;
      if (lassoDrag) {
        const p = toPagePoint(e.clientX, e.clientY);
        if (p) {
          if (lassoDrag.mode === 'marquee') {
            setMarquee({
              x: Math.min(lassoDrag.startX, p.x),
              y: Math.min(lassoDrag.startY, p.y),
              w: Math.abs(p.x - lassoDrag.startX),
              h: Math.abs(p.y - lassoDrag.startY)
            });
          } else if (lassoDrag.mode === 'move') {
            lassoDrag.dx = p.x - lassoDrag.startX;
            lassoDrag.dy = p.y - lassoDrag.startY;
          } else {
            const d0 = Math.hypot(lassoDrag.startX - lassoDrag.cx, lassoDrag.startY - lassoDrag.cy) || 1;
            lassoDrag.k = Math.min(5, Math.max(0.2, Math.hypot(p.x - lassoDrag.cx, p.y - lassoDrag.cy) / d0));
          }
          lassoDrag.lastX = p.x;
          lassoDrag.lastY = p.y;
        }
        e.preventDefault();
        return;
      }
      if (erasingRef.current) {
        eraseAt(e.clientX, e.clientY);
        return;
      }
      if (!liveRef.current) return;
      e.preventDefault();
      const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      if (coalesced && coalesced.length) for (const ev of coalesced) addPoint(ev);
      else addPoint(e);
      schedulePaint();
    };

    const endPointer = (e: PointerEvent) => {
      pointersRef.current.delete(e.pointerId);
      const lassoEnd = selDragRef.current;
      if (lassoEnd) {
        selDragRef.current = null;
        if (lassoEnd.mode === 'marquee') {
          setMarquee(null);
          selectRect(lassoEnd.startX, lassoEnd.startY, lassoEnd.lastX, lassoEnd.lastY);
        } else if (lassoEnd.mode === 'move') {
          if (Math.abs(lassoEnd.dx) > 0.5 || Math.abs(lassoEnd.dy) > 0.5) transformSelection(lassoEnd.dx, lassoEnd.dy, 1);
        } else if (Math.abs(lassoEnd.k - 1) > 0.01) {
          transformSelection(0, 0, lassoEnd.k);
        }
        rectRef.current = null;
        return;
      }
      if (e.pointerType === 'pen') {
        penActiveRef.current = false;
        penUntilRef.current = performance.now() + PALM_COOLDOWN_MS;
      }
      if (pinchRef.current) {
        if (pointersRef.current.size < 2) pinchRef.current = null;
        return;
      }
      const live = liveRef.current;
      liveRef.current = null;
      if (live) {
        if (live.points.length >= 4) {
          const doc = loadDoc(pageNoRef.current);
          doc.strokes.push(live);
          pushOp({ kind: 'add', stroke: live });
          markDirty();
        }
        paintPage();
        syncUi();
      }
      erasingRef.current = false;
      rectRef.current = null;
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        /* 没捕获成功时 release 会抛 */
      }
    };

    const onUp = (e: PointerEvent) => {
      const now = performance.now();
      const last = lastTapRef.current;
      if (now - last.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - last.x, e.clientY - last.y) < DOUBLE_TAP_SLOP) {
        lastTapRef.current = { t: 0, x: 0, y: 0 };
        fitPage();
        endPointer(e);
        return;
      }
      lastTapRef.current = { t: now, x: e.clientX, y: e.clientY };
      endPointer(e);
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const stageRect = stage.getBoundingClientRect();
        zoomAt(e.deltaY < 0 ? 1.08 : 0.92, e.clientX - stageRect.left, e.clientY - stageRect.top);
        return;
      }
      const v = viewRef.current;
      viewRef.current = clampView({ ...v, ty: v.ty - e.deltaY });
      applyTransform();
    };

    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if (e.key === 'Escape') {
        setPanelOpen(false);
        setConfirmClear(false);
        setMoreOpen(false);
        setSelection(null);
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selRef.current) {
        e.preventDefault();
        deleteSelection();
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };

    const onRootPalm = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || !palmGuard()) return;
      palmBlockedRef.current += 1;
      e.stopPropagation();
    };

    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
    window.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onVisibility);
    stage.addEventListener('wheel', onWheel, { passive: false });
    const root = document.getElementById('paper-write-root');
    if (root) root.addEventListener('pointerdown', onRootPalm, true);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(stage);
    window.addEventListener('resize', measure);

    return () => {
      flush();
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onUp, true);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onVisibility);
      stage.removeEventListener('wheel', onWheel);
      if (root) root.removeEventListener('pointerdown', onRootPalm, true);
      ro?.disconnect();
      window.removeEventListener('resize', measure);
      for (const t of navTimers) window.clearTimeout(t);
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
      speechRef.current?.abort();
      speechRef.current = null;
    };
    // 只挂一次：内部一律读 ref
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useDidHide(() => flush());

  useEffect(() => {
    if (!exportInfo) return undefined;
    const timer = window.setTimeout(() => setExportInfo(''), 6000);
    return () => window.clearTimeout(timer);
  }, [exportInfo]);

  // 测试/取证钩子（H5 only）
  useEffect(() => {
    const api = {
      version: 2,
      state: stateSnapshot,
      flush,
      undo,
      redo,
      clear: clearPage,
      setTool,
      setPenWidth,
      goPage,
      exportPng: exportPage,
      fit: fitPage,
      zoom: (factor: number) => {
        const { w, h } = stageSizeRef.current;
        zoomAt(factor, w / 2, h / 2);
      },
      anchors: () => paper.anchors,
      showAnchor: (anchorIdx: number) => openAnchor(anchorIdx),
      setColor: (value: string) => {
        inkColorRef.current = value;
        setInkColorState(value);
        setTool('pen');
      },
      selection: () => (selRef.current ? { count: selRef.current.indices.length, box: selRef.current.box } : null),
      /* 文字作答 / 语音：给探针一条真路径（与「更多」里的按钮同一批函数） */
      answer: answerSnapshot,
      openAnswer: (no?: string | null) => openAnswer(no),
      closeAnswer,
      setAnswer: (no: string, text: string) => commitAnswer(no, text),
      answerStep,
      mic: toggleMic,
      micLang: toggleLang,
      answerInput: (value: string) => onAnswerInput(value),
      clearAnswer,
      selectRect,
      moveSelection: (dx: number, dy: number) => transformSelection(dx, dy, 1),
      scaleSelection: (k: number) => transformSelection(0, 0, k),
      deleteSelection,
      thumbnails: () => {
        setPanelTab('thumbs');
        setPanelOpen(true);
        return paper.pages.map((p) => ({ no: p.no, current: p.no === pageNoRef.current }));
      },
      inkKeys: () => {
        const keys: string[] = [];
        try {
          for (let i = 0; i < localStorage.length; i += 1) {
            const k = localStorage.key(i);
            if (k && k.indexOf('paperInk:') === 0) keys.push(k);
          }
        } catch {
          /* 无存储 */
        }
        return keys;
      }
    };
    (window as unknown as { __paperWrite?: typeof api }).__paperWrite = api;
    return () => {
      delete (window as unknown as { __paperWrite?: typeof api }).__paperWrite;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------------- 渲染 ---------------- */

  const doc = loadDoc(page.no);
  const bytes = pageBytes(doc);
  const hist = histRef.current[page.no];
  const undoDepth = hist ? hist.undo.length : 0;
  const redoDepth = hist ? hist.redo.length : 0;
  const savedLabel =
    saved === 'saved'
      ? '已存本机'
      : saved === 'dirty'
        ? '保存中…'
        : saved === 'over'
          ? '超上限未存'
          : saved === 'error'
            ? '写入失败'
            : // idle：本页没动过。只有真的 0 笔才是「空白」，否则是「已从本机载入」——
              // 旧实现把「未修改」和「空白页」混成一句话，6 笔 134 点仍写「本页空白」。
              doc.strokes.length === 0
              ? '本页空白'
              : '已载入';

  const tap = (fn: () => void) => () => {
    if (palmGuard()) return;
    fn();
  };

  /* 自评面板要显示的东西（每题现算：笔迹有无来自 extractQuestionInk，分数来自 answerBook） */
  const selfAnchor = selfNo ? paper.anchors.find((a) => a.no === selfNo) || null : null;
  const selfInk = selfAnchor ? extractQuestionInk(loadDoc(selfAnchor.page), selfAnchor, paper.pages[0]) : null;
  const selfBookNow = selfBook();
  const selfOut = selfAnchor ? selfBookNow.selfAssess(selfAnchor.no) : null;
  const selfSum = selfBookNow.summary().selfAssess;
  const selfMax = selfAnchor ? markOf(selfAnchor) : 0;
  const selfManualRaw = selfAnchor ? selfBookNow.entry(selfAnchor.no)?.manual ?? '' : '';

  /* 文字作答面板要显示的东西 */
  const answerAnchor = answerNo ? paper.anchors.find((a) => a.no === answerNo) || null : null;
  const answerIdx = answerAnchor ? paper.anchors.findIndex((a) => a.no === answerAnchor.no) : -1;
  const answerHint =
    speechHint !== ''
      ? SPEECH_COPY[speechHint] || `识别失败：${speechHint}`
      : speechCap.supported
        ? '音频不保存、不上传，只存转写后的文字'
        : '这个浏览器没有语音识别接口：点麦克风会聚焦文字框，请用键盘右下角的麦克风听写';

  return (
    <View className={styles.page} id="paper-write-root">
      {/* 一行标题：标题 + 页码 + 缩放（不再单独占一行大按钮） */}
      <View className={styles.top}>
        <Text className={styles.title}>{paper.title}</Text>
        <Text className={styles.tag} id="paper-page-tag">
          {pageIdx + 1}/{pageCount}
        </Text>
        <Text className={styles.zoom}>{zoomLabel}</Text>
      </View>

      {/* 主工具栏：固定 7 个主操作，一行放下（390 宽也不换行、不横向滚动），其余进「更多」 */}
      <View className={styles.tools} id="paper-toolbar">
        <View
          className={`${styles.btn} ${tool === 'pen' ? styles.btnOn : ''}`}
          id="tool-pen"
          onClick={tap(() => setTool('pen'))}
        >
          <Text className={styles.colorDot} style={{ background: inkColor }} />
          <Text className={styles.btnText}>笔</Text>
        </View>
        <View
          className={`${styles.btn} ${tool === 'highlighter' ? styles.btnOn : ''}`}
          id="tool-highlighter"
          onClick={tap(() => setTool('highlighter'))}
        >
          <Text className={styles.btnText}>高亮</Text>
        </View>
        <View
          className={`${styles.btn} ${tool === 'lasso' ? styles.btnOn : ''}`}
          id="tool-lasso"
          onClick={tap(() => setTool('lasso'))}
        >
          <Text className={styles.btnText}>套索</Text>
        </View>
        <View
          className={`${styles.btn} ${tool === 'eraser' ? styles.btnOn : ''}`}
          id="tool-eraser"
          onClick={tap(() => setTool('eraser'))}
        >
          <Text className={styles.btnText}>橡皮</Text>
        </View>
        <View
          className={`${styles.btn} ${undoDepth ? '' : styles.btnOff}`}
          id="tool-undo"
          onClick={tap(() => undo())}
        >
          <Text className={styles.btnText}>撤销</Text>
        </View>
        <View
          className={`${styles.btn} ${redoDepth ? '' : styles.btnOff}`}
          id="tool-redo"
          onClick={tap(() => redo())}
        >
          <Text className={styles.btnText}>重做</Text>
        </View>
        <View
          className={`${styles.btn} ${moreOpen ? styles.btnOn : ''}`}
          id="tool-more"
          onClick={tap(() => setMoreOpen((v) => !v))}
        >
          <Text className={styles.btnText}>更多</Text>
        </View>
      </View>

      <div className={styles.stage} id="paper-stage">
        <div className={styles.sheet} id="paper-sheet" style={{ width: `${page.w}px`, height: `${page.h}px` }}>
          {/* 底图 = 原卷整页（题干/图表/留白横线都在原位）；ink canvas 覆盖其上 */}
          <img className={styles.base} id="paper-base" alt="卷面" draggable={false} src={pageImageSrc(page.no)} />
          <canvas className={styles.canvas} id="paper-canvas" />
          {banner ? <Text className={styles.banner}>{banner}</Text> : null}
          {exportInfo ? <Text className={styles.exportInfo}>{exportInfo}</Text> : null}
          {marquee ? (
            <div
              className={styles.marquee}
              style={{ left: `${marquee.x}px`, top: `${marquee.y}px`, width: `${marquee.w}px`, height: `${marquee.h}px` }}
            />
          ) : null}
          {selectionBox ? (
            <div
              className={styles.selection}
              style={{
                left: `${selectionBox.x}px`,
                top: `${selectionBox.y}px`,
                width: `${selectionBox.w}px`,
                height: `${selectionBox.h}px`
              }}
            >
              <div className={styles.selHandle} />
            </div>
          ) : null}
          {highlight ? (
            <div
              className={styles.anchorHi}
              style={{
                left: `${highlight.x}px`,
                top: `${highlight.y}px`,
                width: `${highlight.w}px`,
                height: `${highlight.h}px`
              }}
            />
          ) : null}
        </div>
        {selectionCount > 0 ? (
          <View className={styles.selBar} data-ui="1">
            <Text className={styles.selText}>选中 {selectionCount} 笔</Text>
            <Text className={styles.selBtn} onClick={tap(() => deleteSelection())}>删除</Text>
            <Text className={styles.selBtn} onClick={tap(() => setSelection(null))}>取消</Text>
          </View>
        ) : null}
        {/* 翻页回到卷面下沿：浮在卷面外的灰边上，不再单独占一行 */}
        <View className={styles.pager} id="paper-pager" data-ui="1">
          <View
            className={`${styles.pageBtn} ${pageIdx <= 0 ? styles.pageOff : ''}`}
            id="page-prev"
            onClick={tap(() => goPage(pageIdx - 1))}
          >
            <Text className={styles.pageArrow}>‹</Text>
          </View>
          <Text className={styles.pageNum}>
            {pageIdx + 1}/{pageCount}
          </Text>
          <View
            className={`${styles.pageBtn} ${pageIdx >= pageCount - 1 ? styles.pageOff : ''}`}
            id="page-next"
            onClick={tap(() => goPage(pageIdx + 1))}
          >
            <Text className={styles.pageArrow}>›</Text>
          </View>
        </View>
      </div>

      {/* 自评面板：默认收起；在状态条上方的正常流里（不是浮层），所以不盖住当前题 */}
      {selfOpen && selfAnchor ? (
        <View className={styles.self} id="paper-self-panel">
          <View className={styles.selfHead}>
            <Text className={styles.selfTitle} id="self-title">
              第 {selfAnchor.no} 题 · 自评
            </Text>
            <Text className={styles.selfTag}>第 {selfAnchor.page} 页</Text>
            <Text className={styles.selfClose} id="self-collapse" onClick={tap(() => openSelf(selfAnchor.no, false))}>
              收起
            </Text>
          </View>

          <View className={styles.selfRow}>
            <Text className={styles.selfLabel}>笔迹</Text>
            <Text className={styles.selfValue} id="self-ink">
              {selfInk && selfInk.touched ? `有笔迹 · ${selfInk.strokeIndexes.length} 笔` : '无笔迹（这题还没写）'}
            </Text>
          </View>

          {selfOut && selfOut.mode === 'points' ? (
            <>
              <View className={styles.selfRow}>
                <Text className={styles.selfLabel}>给分点</Text>
                <Text className={styles.selfValue} id="self-points-count">
                  {selfOut.points.length} 个 · 满分 {selfOut.max}
                </Text>
              </View>
              <View className={styles.selfPoints}>
                {selfOut.points.map((p) => (
                  <View
                    key={p.key}
                    className={`${styles.selfPoint} ${p.hit ? styles.selfPointOn : ''}`}
                    onClick={tap(() => toggleSelfPoint(selfAnchor.no, p.key))}
                  >
                    <Text className={styles.selfPointCode}>{p.code}</Text>
                    <Text className={styles.selfPointText}>{p.text}</Text>
                    <Text className={styles.selfPointMark}>{p.hit ? `+${p.mark}` : `${p.mark} 分`}</Text>
                  </View>
                ))}
              </View>
              {selfOut.usable ? null : (
                <Text className={styles.selfWarn} id="self-unusable">
                  给分点合计与该题分值不符：本题不可勾分（不给你一个看起来很确定的假分数）。
                </Text>
              )}
            </>
          ) : (
            <>
              <View className={styles.selfRow}>
                <Text className={styles.selfLabel}>评分标准</Text>
                <Text className={styles.selfWarn} id="self-rubric-gap">
                  缺评分标准：本题没有给分点数据，只能手动给总分（不编造给分点）
                </Text>
              </View>
              <View className={styles.selfRow}>
                <Text className={styles.selfLabel}>满分</Text>
                <input
                  id="self-max"
                  className={styles.selfInput}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={1000}
                  placeholder="—"
                  value={selfMax > 0 ? String(selfMax) : ''}
                  onChange={(e) => setSelfMax(selfAnchor.no, Number(e.target.value) || 0)}
                />
                <Text className={styles.selfHint}>{selfAnchor.mark ? '卷面分值' : '自填（卷面没有分值数据）'}</Text>
              </View>
              <View className={styles.selfRow}>
                <Text className={styles.selfLabel}>自评</Text>
                <input
                  id="self-score"
                  className={styles.selfInput}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  placeholder="—"
                  value={String(selfManualRaw)}
                  onChange={(e) => setSelfScore(selfAnchor.no, e.target.value)}
                />
                <Text className={styles.selfHint} id="self-score-hint">
                  / {selfMax > 0 ? selfMax : '—'} 分
                  {selfOut && selfOut.reason ? ` · ${SCORE_REASON[selfOut.reason] || selfOut.reason}` : ''}
                </Text>
              </View>
            </>
          )}

          <View className={styles.selfRow}>
            <Text className={styles.selfLabel}>本题</Text>
            <Text className={styles.selfValue} id="self-score-view">
              {selfOut ? (selfOut.evaluated ? `${selfOut.awarded} / ${selfOut.max} 分` : '未自评') : '—'}
            </Text>
          </View>
          <View className={styles.selfRow}>
            <Text className={styles.selfLabel}>合计</Text>
            <Text className={styles.selfValue} id="self-total">
              {selfSum.evaluated} 题已评 · {selfSum.awarded}/{selfSum.max} 分
              {selfSum.pending.length ? ` · ${selfSum.pending.length} 题未评` : ''}
              {selfSum.unusable.length ? ` · ${selfSum.unusable.length} 题不可评` : ''}
            </Text>
          </View>
        </View>
      ) : null}

      {/* 文字作答面板：每题一段文字（与笔迹并存），默认收起。放在正常流里，不盖卷面。 */}
      {answerOpen && answerAnchor ? (
        <View className={styles.self} id="paper-answer-panel">
          <View className={styles.selfHead}>
            <Text className={styles.selfTitle} id="answer-title">
              第 {answerAnchor.no} 题 · 文字作答
            </Text>
            <Text className={styles.selfTag}>第 {answerAnchor.page} 页</Text>
            <Text className={styles.selfClose} id="answer-close" onClick={tap(closeAnswer)}>
              关闭
            </Text>
          </View>
          <View className={styles.selfRow}>
            <View className={styles.answerNav} id="answer-prev" onClick={tap(() => answerStep(-1))}>
              <Text className={styles.answerNavText}>‹ 上一题</Text>
            </View>
            <Text className={styles.selfValue} id="answer-progress">
              {answerIdx + 1}/{paper.anchors.length} 题
            </Text>
            <View className={styles.answerNav} id="answer-next" onClick={tap(() => answerStep(1))}>
              <Text className={styles.answerNavText}>下一题 ›</Text>
            </View>
          </View>
          <textarea
            id="answer-text"
            className={styles.answerText}
            placeholder="写或说这道题的答案（与卷面笔迹并存，互不覆盖）"
            value={answerText}
            onChange={(e) => onAnswerInput(e.target.value)}
          />
          <View className={styles.answerBar}>
            <View
              className={`${styles.answerMic} ${speechOn ? styles.answerMicOn : ''} ${
                speechCap.supported ? '' : styles.answerMicFlat
              }`}
              id="answer-mic"
              onClick={tap(toggleMic)}
            >
              <Text className={styles.answerMicText}>{speechOn ? '停止' : speechCap.supported ? '麦克风' : '键盘听写'}</Text>
            </View>
            <View className={styles.answerLang} id="answer-lang" onClick={tap(toggleLang)}>
              <Text className={styles.answerLangText}>{speechLang === SPEECH_LANG_ZH ? '中文' : 'EN'}</Text>
            </View>
            <View className={styles.answerClear} id="answer-clear" onClick={tap(clearAnswer)}>
              <Text className={styles.answerClearText}>清空</Text>
            </View>
            <Text className={styles.selfHint} id="answer-chars">
              {answerText.length}/{TEXT_MAX_CHARS}
            </Text>
          </View>
          <Text className={speechHint ? styles.selfWarn : styles.selfHint} id="answer-hint">
            {answerHint}
          </Text>
        </View>
      ) : null}

      {panelOpen ? (        <View className={styles.panel}>
          <View className={styles.panelHead}>
            <View
              className={`${styles.tab} ${panelTab === 'thumbs' ? styles.tabOn : ''}`}
              onClick={tap(() => setPanelTab('thumbs'))}
            >
              <Text className={styles.tabText}>缩略图</Text>
            </View>
            <View
              className={`${styles.tab} ${panelTab === 'anchors' ? styles.tabOn : ''}`}
              onClick={tap(() => setPanelTab('anchors'))}
            >
              <Text className={styles.tabText}>题目</Text>
            </View>
            <Text className={styles.panelClose} onClick={tap(() => setPanelOpen(false))}>
              关闭
            </Text>
          </View>
          {panelTab === 'thumbs' ? (
            <View className={styles.thumbs}>
              {paper.pages.map((p) => (
                <View
                  key={p.no}
                  className={`${styles.thumbCell} ${p.no === page.no ? styles.thumbOn : ''}`}
                  onClick={tap(() => {
                    goPage(p.no - 1);
                    setPanelOpen(false);
                  })}
                >
                  <img className={styles.thumbImg} src={pageImageSrc(p.no)} alt={`第 ${p.no} 页`} draggable={false} />
                  <Text className={styles.thumbText}>{p.no}</Text>
                </View>
              ))}
            </View>
          ) : (
            <View className={styles.anchors}>
              {paper.anchors.map((a, idx) => (
                <View
                  key={`${a.page}-${a.no}`}
                  className={`${styles.anchorRow} ${a.page === page.no ? styles.anchorRowOn : ''}`}
                  onClick={tap(() => {
                    openAnchor(idx);
                    setPanelOpen(false);
                  })}
                >
                  <Text className={styles.anchorText}>
                    第 {a.page} 页 · 第 {a.no} 题
                  </Text>
                </View>
              ))}
            </View>
          )}
        </View>
      ) : null}

      {/* 「更多」抽屉：颜色 / 粗细 / 适应宽度 / 缩略图 / 题目 / 清空（浮在状态条上方，不改卷面视口高度） */}
      {moreOpen ? (
        <View className={styles.more} id="paper-more" data-ui="1">
          <View className={styles.moreHead}>
            <Text className={styles.moreTitle}>更多</Text>
            <Text className={styles.moreClose} id="more-close" onClick={tap(() => setMoreOpen(false))}>
              收起
            </Text>
          </View>
          <View className={styles.moreRow}>
            <Text className={styles.moreLabel}>颜色</Text>
            {PEN_COLORS.map((c) => (
              <View
                key={c.id}
                className={`${styles.swatch} ${inkColor === c.value ? styles.swatchOn : ''}`}
                id={`color-${c.id}`}
                onClick={tap(() => {
                  inkColorRef.current = c.value;
                  setInkColorState(c.value);
                  setTool('pen');
                })}
              >
                <Text className={styles.swatchDot} style={{ background: c.value }} />
                <Text className={styles.swatchText}>{c.name}</Text>
              </View>
            ))}
          </View>
          <View className={styles.moreRow}>
            <Text className={styles.moreLabel}>粗细</Text>
            <Slider
              className={styles.moreSlider}
              min={1}
              max={8}
              step={0.2}
              value={penWidth}
              activeColor="#2f6df6"
              backgroundColor="#dfe3ea"
              blockSize={18}
              onChange={(e) => {
                if (palmGuard()) return;
                setPenWidth(Number(e.detail.value) || 2.2);
              }}
            />
          </View>
          <View className={styles.moreGrid}>
            <View className={styles.moreBtn} id="more-fit" onClick={tap(() => fitPage())}>
              <Text className={styles.moreBtnText}>适应宽度</Text>
            </View>
            <View
              className={styles.moreBtn}
              id="more-thumbs"
              onClick={tap(() => {
                setSelection(null);
                setPanelTab('thumbs');
                setPanelOpen(true);
                setMoreOpen(false);
              })}
            >
              <Text className={styles.moreBtnText}>缩略图</Text>
            </View>
            <View
              className={styles.moreBtn}
              id="more-anchors"
              onClick={tap(() => {
                setPanelTab('anchors');
                setPanelOpen(true);
                setMoreOpen(false);
              })}
            >
              <Text className={styles.moreBtnText}>题目</Text>
            </View>
            {/* 语音/文字作答：放进「更多」，默认不占卷面、不多占首屏可点数 */}
            <View
              className={`${styles.moreBtn} ${answerOpen ? styles.moreBtnOn : ''}`}
              id="more-answer"
              onClick={tap(() => {
                if (answerOpenRef.current) closeAnswer();
                else openAnswer();
              })}
            >
              <Text className={styles.moreBtnText}>语音</Text>
            </View>
            <View
              className={`${styles.moreBtn} ${confirmClear ? styles.moreBtnDanger : ''}`}
              id="more-clear"
              onClick={tap(() => {
                if (!confirmClear) {
                  setConfirmClear(true);
                  return;
                }
                clearPage();
                setConfirmClear(false);
              })}
            >
              <Text className={styles.moreBtnText}>{confirmClear ? '确认清空' : '清空本页'}</Text>
            </View>
          </View>
        </View>
      ) : null}

      {/* 底部状态：一行 —— 笔数/点数、存储量、保存态、自评、导出 */}
      <View className={styles.foot} id="paper-status">
        <Text className={styles.footItem} id="paper-stat">
          {doc.strokes.length} 笔 · {pointCount(doc)} 点
        </Text>
        <Text className={styles.footBytes} id="paper-bytes">
          {formatBytes(bytes)}/{formatBytes(PAGE_MAX_BYTES)}
        </Text>
        <Text
          className={`${styles.footItem} ${saved === 'over' || saved === 'error' ? styles.footBad : ''}`}
          id="paper-save"
        >
          {savedLabel}
        </Text>
        <View
          className={`${styles.selfEntry} ${selfOpen ? styles.selfEntryOn : ''}`}
          id="self-entry"
          onClick={tap(selfEntry)}
        >
          <Text className={styles.selfEntryText}>自评</Text>
        </View>
        <View
          className={styles.footBtn}
          id="paper-export"
          onClick={tap(() => {
            exportPage().catch((err: Error) => setExportInfo(`导出失败：${err.message}`));
          })}
        >
          <Text className={styles.footBtnText}>导出</Text>
        </View>
      </View>
    </View>
  );
}
