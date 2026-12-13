/**
 * services/paperSpeech —— 卷面「语音输入」的能力探测与转写会话封装。
 *
 * ## 为什么是 Web Speech API，而不是离线模型或云端 ASR
 *
 *  · 离线语音模型最小可用包也在 40 MB 量级（比整份卷面图 1 MB 大两个数量级），iPad Safari 上首屏代价不可接受；
 *  · 云端 ASR 要 key，要服务端，要计费，还要把**声音**传出去 —— 正好撞上「音频不落盘、不上传」这条；
 *  · `SpeechRecognition` / `webkitSpeechRecognition` 是浏览器自带能力：
 *    Chrome / Edge / 安卓 Chrome 有；**iPad Safari 没有**（Safari 只提供键盘上的系统听写）。
 *
 * ⇒ 有就走浏览器识别，没有就**如实降级**成「聚焦文字框 + 提示用键盘听写」。
 * 本层不伪造识别结果：没有 API 就没有任何文字产生，返回的 capabilities 里也写明原因。
 *
 * ## 音频去哪了
 *
 * 本文件**没有** `getUserMedia` / `MediaRecorder` / `AudioContext`：不抓音频流、不编码、不落盘、不上传。
 * 只拿识别器回调里的**字符串**。浏览器自身的识别服务怎么处理声音，属于浏览器行为，
 * 不归本层承诺 —— 所以页面文案只敢写「本应用不保存音频」，不写「音频不出设备」。
 *
 * ## 为什么把构造器当参数传进来（`scope`）
 *
 * 页面传 `window`，门禁脚本传一个假的 `{}` / `{ SpeechRecognition: fn }`。
 * 于是「有 API」「没 API」「识别报错」三条分支都能在 node 里打靶，不需要真麦克风。
 */

import { TEXT_MAX_CHARS } from './paperAnswer';

/** 浏览器给的两种挂载名（Safari 之外基本都有标准名）。 */
export type SpeechCtorName = 'SpeechRecognition' | 'webkitSpeechRecognition';

export interface SpeechCapability {
  supported: boolean;
  /** 命中的构造器名；没命中为 ''（不是猜的，是确实没有） */
  ctor: SpeechCtorName | '';
  /** 稳定 code：'' = 可用；'no-api' = 这个浏览器没有 Web Speech 识别 */
  reason: string;
}

type CtorLike = new () => SpeechRecognitionLike;

/** 只声明本层真正用到的成员，避免依赖 DOM lib 的版本差异。 */
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onresult: ((event: SpeechResultLike) => void) | null;
  onerror: ((event: SpeechErrorLike) => void) | null;
  onend: (() => void) | null;
}

interface SpeechResultLike {
  resultIndex?: number;
  results?: {
    length: number;
    [index: number]: { isFinal?: boolean; length: number; [alt: number]: { transcript?: string } | undefined } | undefined;
  };
}

interface SpeechErrorLike {
  error?: string;
  message?: string;
}

function pickCtor(scope: unknown): { ctor: CtorLike | null; name: SpeechCtorName | '' } {
  const holder = scope as Record<string, unknown> | null | undefined;
  if (!holder || (typeof holder !== 'object' && typeof holder !== 'function')) return { ctor: null, name: '' };
  const standard = holder.SpeechRecognition;
  if (typeof standard === 'function') return { ctor: standard as CtorLike, name: 'SpeechRecognition' };
  const prefixed = holder.webkitSpeechRecognition;
  if (typeof prefixed === 'function') return { ctor: prefixed as CtorLike, name: 'webkitSpeechRecognition' };
  return { ctor: null, name: '' };
}

/** 这个宿主有没有浏览器自带的语音识别（Chrome/Edge/安卓有，iPad Safari 没有）。 */
export function detectSpeech(scope: unknown): SpeechCapability {
  const found = pickCtor(scope);
  if (!found.ctor) return { supported: false, ctor: '', reason: 'no-api' };
  return { supported: true, ctor: found.name, reason: '' };
}

/* ------------------------------------------------------------------ *
 * 转写文本合并（纯函数，门禁直接打靶）
 * ------------------------------------------------------------------ */

function isAsciiWord(ch: string): boolean {
  return /[0-9A-Za-z]/.test(ch);
}

/**
 * 把一段新转写接到已有文字后面。
 *
 * 三条规则，都是为了避免「看起来像识别错了」：
 *   · 新段为空 ⇒ 原样返回（不吃掉已有文字）；
 *   · 已有文字**已经以这段结尾** ⇒ 不重复追加（浏览器会把同一句重复回调）；
 *   · 中英混排：两边都是 ASCII 字母/数字才补一个空格，中文之间不补（补了就成了 `你 好`）。
 * 结果截到 `TEXT_MAX_CHARS`，与落盘上限一致。
 */
export function mergeTranscript(base: unknown, chunk: unknown): string {
  const head = typeof base === 'string' ? base : '';
  const tailRaw = typeof chunk === 'string' ? chunk.replace(/\s+/g, ' ').trim() : '';
  if (!tailRaw) return head.slice(0, TEXT_MAX_CHARS);
  if (!head) return tailRaw.slice(0, TEXT_MAX_CHARS);
  if (head.trimEnd().endsWith(tailRaw)) return head.slice(0, TEXT_MAX_CHARS);
  const last = head.slice(-1);
  const first = tailRaw.slice(0, 1);
  const glue = isAsciiWord(last) && isAsciiWord(first) ? ' ' : '';
  return (head + glue + tailRaw).slice(0, TEXT_MAX_CHARS);
}

/** 一次识别会话里，最终结果拼成的整句（`event.results` → 字符串，只认转录文本）。 */
export function collectFinalTranscript(event: SpeechResultLike | null | undefined): string {
  const results = event?.results;
  if (!results || typeof results.length !== 'number') return '';
  const from = typeof event?.resultIndex === 'number' && event.resultIndex > 0 ? event.resultIndex : 0;
  const parts: string[] = [];
  for (let i = from; i < results.length; i += 1) {
    const item = results[i];
    if (!item || !item.isFinal) continue;
    const alt = item[0];
    const text = alt && typeof alt.transcript === 'string' ? alt.transcript.trim() : '';
    if (text) parts.push(text);
  }
  return parts.join(' ');
}

/** 非 final 的中间结果（实时显示用；**不落盘**，落盘只认 final）。 */
export function collectInterimTranscript(event: SpeechResultLike | null | undefined): string {
  const results = event?.results;
  if (!results || typeof results.length !== 'number') return '';
  const from = typeof event?.resultIndex === 'number' && event.resultIndex > 0 ? event.resultIndex : 0;
  const parts: string[] = [];
  for (let i = from; i < results.length; i += 1) {
    const item = results[i];
    if (!item || item.isFinal) continue;
    const alt = item[0];
    const text = alt && typeof alt.transcript === 'string' ? alt.transcript.trim() : '';
    if (text) parts.push(text);
  }
  return parts.join(' ');
}

/* ------------------------------------------------------------------ *
 * 识别会话
 * ------------------------------------------------------------------ */

export interface SpeechHandlers {
  /** 一句话说完了（final）；页面据此**落盘** */
  onFinal?(text: string): void;
  /** 说到一半（interim）；页面只更新输入框，不落盘 */
  onInterim?(text: string): void;
  /** 失败：code 是浏览器原样给的 `error`，页面负责翻成人话。**不会补假文字** */
  onError?(code: string): void;
  onStart?(): void;
  onEnd?(): void;
}

export interface SpeechSession {
  readonly lang: string;
  readonly listening: boolean;
  /** 开始连续识别；返回 false = 根本没起来（没有 API / 构造失败），页面按降级处理 */
  start(): boolean;
  /** 停止：收尾当前这句话，仍会给一次 final */
  stop(): void;
  /** 中止：丢掉未说完的内容（关面板时用） */
  abort(): void;
}

export interface SpeechSessionOptions extends SpeechHandlers {
  /** BCP-47；默认中文普通话 */
  lang?: string;
}

/** 默认语言：中文普通话。切英文只是换这个值。 */
export const SPEECH_LANG_ZH = 'zh-CN';
export const SPEECH_LANG_EN = 'en-GB';

/**
 * 建一个识别会话。宿主没有 API ⇒ **返回 null**（页面据此走「键盘听写」提示，不假装在识别）。
 */
export function createSpeechSession(scope: unknown, options?: SpeechSessionOptions): SpeechSession | null {
  const found = pickCtor(scope);
  const Ctor = found.ctor;
  if (!Ctor) return null;
  const opts = options || {};
  const lang = String(opts.lang || SPEECH_LANG_ZH);
  let rec: SpeechRecognitionLike | null = null;
  let listening = false;

  const fire = (code: string) => {
    try {
      opts.onError?.(code);
    } catch {
      /* 回调自己炸了不该连累识别器 */
    }
  };

  const session: SpeechSession = {
    lang,
    get listening() {
      return listening;
    },
    start() {
      if (listening) return true;
      try {
        rec = new Ctor();
      } catch {
        rec = null;
        return false;
      }
      const r = rec;
      r.lang = lang;
      r.continuous = true;
      r.interimResults = true;
      r.maxAlternatives = 1;
      r.onstart = () => {
        listening = true;
        opts.onStart?.();
      };
      r.onresult = (event) => {
        const finalText = collectFinalTranscript(event);
        if (finalText) opts.onFinal?.(finalText);
        const interim = collectInterimTranscript(event);
        if (interim) opts.onInterim?.(interim);
      };
      r.onerror = (event) => {
        const code = typeof event?.error === 'string' && event.error ? event.error : 'unknown-error';
        /* 'aborted' 是用户自己停的，不算失败 */
        if (code !== 'aborted') fire(code);
      };
      r.onend = () => {
        listening = false;
        opts.onEnd?.();
      };
      try {
        r.start();
      } catch {
        /* 已经在跑 / 被策略拒绝：都不伪造结果，交给调用方看 listening 与 onerror */
        listening = false;
        return false;
      }
      return true;
    },
    stop() {
      try {
        rec?.stop();
      } catch {
        /* 没在跑 */
      }
    },
    abort() {
      listening = false;
      try {
        rec?.abort();
      } catch {
        /* 没在跑 */
      }
    }
  };
  return session;
}
