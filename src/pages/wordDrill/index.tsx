import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { View, Text, Image, Input, ScrollView } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { DRILL_PACK, DRILL_PACK_ID } from '@/data/wordDrillPack';
import { WORD_BOOKS, type WordBookMeta } from '@/data/wordbookCatalog';
import { imageOf } from '@/data/wordImages';
import {
  assignKinds,
  buildQuestion,
  canAsk,
  checkSpelling,
  spellHint,
  KIND_CYCLE,
  type QuizKind,
  type QuizQuestion,
  type QuizWord
} from '@/utils/wordQuiz';
import { buildSession, finishRound, getAllSm2, getRound, gradeDrill, readDrillStore } from '@/utils/wordDrillStore';
import { dueLabel, formatInterval, isMastered, type Sm2Quality, type Sm2State } from '@/utils/sm2';
import { loadWordBook, unitWords, type LoadedBook } from '@/utils/wordBooksLoader';
import { isTtsLangSupported, startSpeak, stopSpeak } from '@/utils/tts';
import { useLanguageStore } from '@/store/language';
import { planLine } from './feedbackText';
import styles from './index.module.scss';

/**
 * 词汇闯关（百词斩式闭环）—— 2026-12-10。
 *
 * 和 learnWords 翻卡页的分工：
 *   · 翻卡页 = 看词 → 翻面 → 四档自评（老的 Leitner 间隔表）
 *   · 本页   = 一道题一个动作（看词选图 / 看图选词 / 拼写 / 听音辨义 / 例句填空），
 *              对错**由题目判定**，不用自评；判定喂 SM-2（utils/sm2.ts）
 *
 * 一轮的固定顺序：看词选图 → 看图选词 → 拼写 → …（KIND_CYCLE 轮换），
 * 没配图的词跳过图片题、没语音的端跳过听音题，不硬出题。
 *
 * 复习：答一题写一次 SM-2（ease / 间隔 / dueAt），答错立刻回到 10 分钟短间隔，
 * 并在本轮内换一种题型**再考一次**（插到 3 张卡之后），当天不会"错了就再也不见"。
 */
type UiLang = 'zh' | 'en';

/** 闭环包挂上图：image 由 wordImages.ts 单一登记处提供（缺图的词自动落空，题型轮换会跳过图片题） */
const DRILL_WORDS: QuizWord[] = DRILL_PACK.map((w) => ({ ...w, image: imageOf(w.term) }));

const TEXT = {
  zh: {
    title: '词汇闯关',
    subtitle: '核心高频 · 配图闭环 24 词',
    back: '返回',
    pickImage: '选出与这个单词相符的图片',
    pickWord: '这个图片对应哪个单词？',
    spell: '根据释义拼出这个单词',
    listen: '听发音，选出正确的中文释义',
    cloze: '选词填空',
    play: '再听一次',
    hint: '提示',
    submit: '提交',
    next: '继续',
    correct: '答对了',
    wrong: '答错了',
    answer: '正确答案',
    nextDue: '下次复习',
    summary: '本轮完成',
    correctCount: '答对',
    wrongCount: '答错',
    accuracy: '正确率',
    reviewQueue: '复习队列（下次到期）',
    again: '再来一轮',
    books: '词书库',
    backToPractice: '回到闭环',
    loading: '词书加载中…',
    loadFail: '这本词书没加载成功（小程序端完整词书待接分包）',
    unit: '单元',
    units: '单元',
    words: '词',
    learned: '已学',
    spellPlaceholder: '在这里输入单词',
    empty: '这个单元暂时没有词',
    listTitle: '词书库',
    /* 顶部状态牌：进度 / 已保存 / 本轮结果 / 保存失败，四种互斥，同一时刻只有一句 */
    statusProgress: '第 {i} / {n} 题',
    statusSaved: '已保存 · 第 {i} / {n} 题',
    statusResultOk: '答对 · 已保存 · {due}后复习',
    statusResultBad: '答错 · 已保存 · {due}后重来',
    statusSaveFail: '这次作答没存上 · 重试才能继续',
    statusConsolidation: '巩固轮 · 第 {i} / {n} 题',
    metaReview: '{n} 复习',
    metaNew: '{n} 新词',
    /* 降级说明：哪一种题被跳过、为什么，逐条写出来 */
    noticeTitle: '本轮说明',
    skipNoImage: '{n} 个词没有配图，图片题跳过：{terms}',
    skipNoImagePool: '可用配图只有 {n} 张，凑不齐四选一，图片题本轮不出',
    skipNoCloze: '{n} 个词的例句里找不到原词，例句填空跳过：{terms}',
    skipNoAudio: '本端没有语音合成，听音题跳过',
    ttsFail: '发音没播出来（{msg}）· 这题已改为显示单词',
    ttsFailPlain: '发音没播出来（{msg}）',
    imgBroken: '题干图没加载出来（文件缺失或网络中断）',
    listenFallbackHint: '发音不可用 · 已显示单词',
    retrySave: '重试保存',
    /* 保存失败：反馈块只说「没存上」与后果，复习计划值一个都不出现 */
    saveFailTitle: '这次作答没存上',
    saveFailBody: '还没记进复习计划，下次复习时间要等存上才成立 —— 现在给不了。离开这一页，这次作答就丢了。',
    notSaved: '未保存',
    spellEmpty: '先输入再提交',
    roundDone: '今天这轮做完了',
    roundDoneHint: '这批词都排进了复习队列，下一批 {due}后到期',
    roundDoneNoDue: '这批词都排进了复习队列',
    questionMissing: '这道题没能生成：{why}',
    whyNoImage: '可用配图不足 4 张',
    whyNoCloze: '例句里找不到这个词',
    whyNoListen: '这题需要语音',
    whyGeneric: '题目素材不足',
    skipQuestion: '跳过这题',
    skippedMark: '跳过',
    bookRetry: '点这里重试',
    bookFail: '这本词书没加载成功（小程序端完整词书待接分包）'
  },
  en: {
    title: 'Word Drill',
    subtitle: 'Core pack · 24 words',
    back: 'Back',
    pickImage: 'Pick the picture that matches this word',
    pickWord: 'Which word matches this picture?',
    spell: 'Spell the word from its meaning',
    listen: 'Listen and pick the correct meaning',
    cloze: 'Fill in the blank',
    play: 'Play again',
    hint: 'Hint',
    submit: 'Submit',
    next: 'Continue',
    correct: 'Correct',
    wrong: 'Not quite',
    answer: 'Answer',
    nextDue: 'Next review',
    summary: 'Round complete',
    correctCount: 'Correct',
    wrongCount: 'Wrong',
    accuracy: 'Accuracy',
    reviewQueue: 'Review queue',
    again: 'New round',
    books: 'Word books',
    backToPractice: 'Back to drill',
    loading: 'Loading…',
    loadFail: 'Book unavailable (mini program needs a subpackage)',
    unit: 'Unit',
    units: 'units',
    words: 'words',
    learned: 'learned',
    spellPlaceholder: 'Type the word',
    empty: 'No words in this unit',
    listTitle: 'Word books',
    statusProgress: 'Card {i} / {n}',
    statusSaved: 'Saved · card {i} / {n}',
    statusResultOk: 'Correct · saved · review in {due}',
    statusResultBad: 'Not this time · saved · retry in {due}',
    statusSaveFail: 'This answer did not save · retry before moving on',
    statusConsolidation: 'Consolidation round · card {i} / {n}',
    metaReview: 'review {n}',
    metaNew: '{n} new',
    noticeTitle: 'This round',
    skipNoImage: '{n} word(s) have no picture; picture cards are skipped: {terms}',
    skipNoImagePool: 'Only {n} picture(s) available, not enough for four options; picture cards are off this round',
    skipNoCloze: '{n} word(s) do not appear in their example; the cloze card is skipped: {terms}',
    skipNoAudio: 'No speech synthesis on this platform; listening cards are skipped',
    ttsFail: 'Audio did not play ({msg}) · this card now shows the word',
    ttsFailPlain: 'Audio did not play ({msg})',
    imgBroken: 'Prompt image failed to load (missing file or network)',
    listenFallbackHint: 'No audio · the word is shown',
    retrySave: 'Retry save',
    saveFailTitle: 'This answer did not save',
    saveFailBody: 'It is not in your review plan yet, so there is no next-review time to show — that only exists once the answer is stored. Leaving this page discards it.',
    notSaved: 'not saved',
    spellEmpty: 'Type the word first',
    roundDone: 'This round is done',
    roundDoneHint: 'Every word is queued for review; next batch in {due}',
    roundDoneNoDue: 'Every word is queued for review',
    questionMissing: 'This card could not be built: {why}',
    whyNoImage: 'fewer than 4 pictures available',
    whyNoCloze: 'the word is not in its example',
    whyNoListen: 'this card needs audio',
    whyGeneric: 'not enough material',
    skipQuestion: 'Skip this card',
    skippedMark: 'skipped',
    bookRetry: 'Tap to retry',
    bookFail: 'This book did not load (mini program needs a subpackage)'
  }
} as const;

interface QueueItem {
  word: QuizWord;
  kind: QuizKind;
  seed: number;
  /** 本轮内因答错被重新插入的卡 */
  relearn?: boolean;
}

interface Feedback {
  correct: boolean;
  answerLabel: string;
  example: string;
  exampleCn?: string;
  state: Sm2State;
}

interface ResultRow {
  wordId: string;
  term: string;
  correct: boolean;
  /** 计划中的下次复习时间；只有 `saved !== false` 时才允许当已生效值展示 */
  due: string;
  /** 这题的作答是否真的落盘：false 时结算页写「未保存」，不写复习时间 */
  saved?: boolean;
  /** 非空 = 这题没生成出来，被显式跳过（结算页要列出来，不许凭空少一道题） */
  skipped?: string;
}

/** 本轮降级：哪些题型因为什么被跳过（渲染用，不参与出题） */
interface RoundSkips {
  lines: string[];
}

/** 文案占位符填充：{i} / {n} / {due} / {terms} / {msg} / {why} */
function fill(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (_all, key: string) => (vars[key] === undefined ? '' : String(vars[key])));
}

/** 列表里的词名，最多三个，其余写「等」 */
function termList(words: QuizWord[], lang: UiLang): string {
  const names = words.slice(0, 3).map((w) => w.term);
  const rest = words.length - names.length;
  if (!rest) return names.join(lang === 'en' ? ', ' : '、');
  return lang === 'en' ? `${names.join(', ')} +${rest}` : `${names.join('、')} 等`;
}

/** 一次写入的结果是否真的落到了存储里（读回逐字段比对，不看写入有没有抛错） */
function sameState(a: Sm2State | undefined, b: Sm2State | undefined): boolean {
  if (!a || !b) return false;
  return (
    a.ef === b.ef &&
    a.intervalMin === b.intervalMin &&
    a.reps === b.reps &&
    a.lapses === b.lapses &&
    a.dueAt === b.dueAt &&
    a.lastAt === b.lastAt &&
    a.lastQ === b.lastQ &&
    a.seen === b.seen
  );
}

/**
 * 本轮哪些题型因为什么被跳过 —— 只读 `canAsk` 的判定，**不参与出题**（顺序仍由 assignKinds 决定）。
 * 旧版这些跳过是静默的：同一个词少一道题，界面上没有任何交代。
 */
function describeSkips(list: QuizWord[], pool: QuizWord[], audioOk: boolean, lang: UiLang): string[] {
  const t = TEXT[lang === 'en' ? 'en' : 'zh'];
  const lines: string[] = [];
  const imagePool = pool.filter((w) => !!w.image).length;
  if (imagePool < 4) {
    lines.push(fill(t.skipNoImagePool, { n: imagePool }));
  } else {
    const noImage = list.filter((w) => !canAsk('wordToImage', w, pool));
    if (noImage.length) lines.push(fill(t.skipNoImage, { n: noImage.length, terms: termList(noImage, lang) }));
  }
  const noCloze = list.filter((w) => !canAsk('cloze', w, pool));
  if (noCloze.length) lines.push(fill(t.skipNoCloze, { n: noCloze.length, terms: termList(noCloze, lang) }));
  if (!audioOk) lines.push(t.skipNoAudio);
  return lines;
}

/** 题目生成失败的原因（只用于文案，不改判分） */
function whyNoQuestion(item: QueueItem | undefined, lang: UiLang): string {
  const t = TEXT[lang === 'en' ? 'en' : 'zh'];
  if (!item) return t.whyGeneric;
  if (item.kind === 'wordToImage' || item.kind === 'imageToWord') return t.whyNoImage;
  if (item.kind === 'cloze') return t.whyNoCloze;
  if (item.kind === 'listen') return t.whyNoListen;
  return t.whyGeneric;
}

function audioSupported(): boolean {
  if (process.env.TARO_ENV === 'weapp') return isTtsLangSupported('en-US');
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export default function WordDrillPage() {
  const uiLang = (useLanguageStore((s) => s.lang) || 'zh') as UiLang;
  const t = TEXT[uiLang === 'en' ? 'en' : 'zh'];

  const [view, setView] = useState<'practice' | 'books'>('practice');
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [index, setIndex] = useState(0);
  const [pickedKey, setPickedKey] = useState('');
  const [input, setInput] = useState('');
  const [hintUsed, setHintUsed] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [finished, setFinished] = useState(false);
  const [results, setResults] = useState<ResultRow[]>([]);
  const [sessionTitle, setSessionTitle] = useState<string>(t.subtitle);

  const [pool, setPool] = useState<QuizWord[]>(DRILL_WORDS);
  const [book, setBook] = useState<LoadedBook | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [openBookId, setOpenBookId] = useState<string | null>(null);
  /** 词书库的进度快照（一次读存储，避免 172 个单元各读一遍） */
  const [srsSnapshot, setSrsSnapshot] = useState<Record<string, Sm2State>>({});
  /** 词书加载失败的原因（常驻在卡片里，不用 toast —— 一闪而过的提示等于没提示） */
  const [bookError, setBookError] = useState('');

  const startedAt = useRef<number>(Date.now());
  const audioOk = useMemo(() => audioSupported(), []);
  /** 本轮被跳过的题型说明（缺图 / 无例句 / 无语音），进轮次时算一次 */
  const [skips, setSkips] = useState<RoundSkips>({ lines: [] });
  /** 本轮是「额度用完的巩固轮」还是正常轮：决定状态牌写不写「巩固轮」 */
  const [consolidation, setConsolidation] = useState(false);
  const [roundMeta, setRoundMeta] = useState<{ review: number; fresh: number }>({ review: 0, fresh: 0 });
  /** 作答是否真的写进了本地存储；false 时翻页被拦下 */
  const [saveFailed, setSaveFailed] = useState(false);
  /** 「已保存」只在翻页后闪现一句，随后回到进度 —— 三种状态互斥 */
  const [savedFlash, setSavedFlash] = useState(false);
  /** 发音失败的原因（空串 = 正常）；TTS 静默失败必须落到界面上 */
  const [ttsError, setTtsError] = useState('');
  const [imgBroken, setImgBroken] = useState(false);
  const [spellEmpty, setSpellEmpty] = useState(false);
  const pendingSave = useRef<{ wordId: string; quality: Sm2Quality; state: Sm2State } | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
  }, []);

  const flashSaved = useCallback(() => {
    setSavedFlash(true);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setSavedFlash(false), 1600);
  }, []);

  const speak = useCallback(
    (text: string) => {
      if (!audioOk) return;
      setTtsError('');
      try {
        stopSpeak();
        startSpeak(
          [text],
          {
            onEnd: () => setTtsError(''),
            onError: (msg) => setTtsError(msg || (uiLang === 'en' ? 'speech failed' : '语音合成失败'))
          },
          { lang: 'en-US', rate: 0.9, scene: 'learning' }
        );
      } catch (err) {
        console.warn('[wordDrill] speak failed', err);
        setTtsError(String(err));
      }
    },
    [audioOk, uiLang]
  );

  /** 组一轮：到期复习优先 + 新词补足；都为 0 时用前 12 词做巩固轮 */
  const startRound = useCallback(
    (words: QuizWord[], nextPool: QuizWord[], label: string) => {
      const ids = words.map((w) => w.id);
      const s = buildSession(ids);
      const pickedIds = [...s.reviewWords, ...s.newWords];
      const source = pickedIds.length ? pickedIds : ids.slice(0, 12);
      const list = source.map((id) => words.find((w) => w.id === id)).filter((w): w is QuizWord => !!w);
      if (!list.length) {
        setQueue([]);
        setFinished(true);
        return;
      }
      const kinds = assignKinds(list, nextPool, getRound(), { audio: audioOk });
      setQueue(list.map((word, i) => ({ word, kind: kinds[i], seed: getRound() })));
      setIndex(0);
      setPickedKey('');
      setInput('');
      setHintUsed(false);
      setFeedback(null);
      setFinished(false);
      setResults([]);
      setSessionTitle(label);
      /*
       * 轮次口径要如实：pickedIds 为空时页面会拿前 12 词补一轮，
       * 旧版这里照旧写「0 复习 · 0 新词」，屏幕上却有 12 道题 —— 状态在说谎。
       */
      setConsolidation(pickedIds.length === 0);
      setRoundMeta({ review: s.reviewWords.length, fresh: s.newWords.length });
      setSkips({ lines: describeSkips(list, nextPool, audioOk, uiLang) });
      setSaveFailed(false);
      setSavedFlash(false);
      setTtsError('');
      setImgBroken(false);
      setSpellEmpty(false);
      pendingSave.current = null;
      startedAt.current = Date.now();
    },
    [audioOk, uiLang]
  );

  // 首次进入：闭环 24 词（配图包）
  useEffect(() => {
    startRound(DRILL_WORDS, DRILL_WORDS, TEXT[useLanguageStore.getState().lang === 'en' ? 'en' : 'zh'].subtitle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = queue[index];
  const question: QuizQuestion | null = useMemo(() => {
    if (!current) return null;
    return buildQuestion(current.word, pool, current.kind, current.seed);
  }, [current, pool]);

  // 听音题进来就播一次（靠浏览器 speechSynthesis；没有语音能力的端不会出这种题）
  useEffect(() => {
    if (!question) return;
    // 换题即清「发音失败」与「题干图坏了」——降级说明只属于当前这道题
    setTtsError('');
    setImgBroken(false);
    if (question.kind !== 'listen' || feedback) return;
    speak(question.speakText || question.term);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [question?.wordId, question?.kind, index]);

  const total = queue.length;
  const percent = total ? Math.round((index / total) * 100) : 0;

  const commitAnswer = useCallback(
    (correct: boolean, quality: Sm2Quality, answerLabel: string) => {
      if (!current) return;
      const q: Sm2Quality = correct ? quality : 2;
      const { state } = gradeDrill(current.word.id, q);
      /*
       * 写入是否成功，以「读回来是不是这份状态」为准：
       * writeDrillStore 内部 catch 掉异常（日志里才看得见），所以不能只看它有没有抛。
       */
      const persisted = sameState(readDrillStore().words[current.word.id], state);
      pendingSave.current = { wordId: current.word.id, quality: q, state };
      setSaveFailed(!persisted);
      setFeedback({
        correct,
        answerLabel,
        example: current.word.example || '',
        exampleCn: current.word.exampleCn,
        state
      });
      setResults((prev) => [
        ...prev.filter((r) => r.wordId !== current.word.id),
        {
          wordId: current.word.id,
          term: current.word.term,
          correct,
          due: dueLabel(state, uiLang === 'en' ? 'en' : 'zh'),
          saved: persisted
        }
      ]);
      // 答错：本轮内换一种题型再考一次，插到 3 张卡之后
      if (!correct && !current.relearn) {
        const nextKind = KIND_CYCLE[(KIND_CYCLE.indexOf(current.kind) + 1) % KIND_CYCLE.length];
        const retry: QueueItem = { word: current.word, kind: nextKind, seed: current.seed + 1, relearn: true };
        setQueue((prev) => {
          const next = prev.slice();
          next.splice(Math.min(next.length, index + 4), 0, retry);
          return next;
        });
      }
      // 答错的正确答案通常落在首屏之外：滚到反馈块，别让用户只看见一个红边
      if (!correct) {
        setTimeout(() => {
          Taro.pageScrollTo({ selector: `[class*="feedback"]`, duration: 180 }).catch((err) => {
            console.warn('[wordDrill] scroll to feedback failed', err);
          });
        }, 60);
      }
    },
    [current, index, uiLang]
  );

  /** 保存失败后的重试：先看存储里是不是已经是这份状态，避免第二次落盘把间隔又推一档 */
  const retrySave = useCallback(() => {
    const pending = pendingSave.current;
    if (!pending) return;
    const lang: 'zh' | 'en' = uiLang === 'en' ? 'en' : 'zh';
    let state = pending.state;
    let persisted = sameState(readDrillStore().words[pending.wordId], pending.state);
    if (!persisted) {
      const graded = gradeDrill(pending.wordId, pending.quality);
      state = graded.state;
      persisted = sameState(readDrillStore().words[pending.wordId], state);
      if (persisted) pending.state = state;
    }
    setSaveFailed(!persisted);
    if (!persisted) return;
    /*
     * 重试成功 = 这一题终于生效：反馈块与结算行要一起回到「已保存」。
     * 只清 saveFailed 不改这两处，会让同一屏一半说成功、一半还说没存上。
     */
    setFeedback((prev) => (prev ? { ...prev, state } : prev));
    setResults((prev) =>
      prev.map((row) => (row.wordId === pending.wordId ? { ...row, saved: true, due: dueLabel(state, lang) } : row))
    );
    flashSaved();
  }, [flashSaved, uiLang]);

  const onPickOption = (key: string) => {
    if (!question || !current || feedback) return;
    setPickedKey(key);
    const correct = key === question.answerKey;
    const elapsed = Date.now() - startedAt.current;
    const label = question.options.find((o) => o.key === question.answerKey)?.label || current.word.term;
    commitAnswer(correct, correct ? (elapsed < 8000 ? 5 : 4) : 2, label);
  };

  const onSubmitSpell = () => {
    if (!current || feedback) return;
    const text = input.trim();
    if (!text) {
      setSpellEmpty(true);
      return;
    }
    const correct = checkSpelling(text, current.word.term);
    commitAnswer(correct, correct ? (hintUsed ? 3 : 5) : 2, current.word.term);
  };

  const goNext = () => {
    if (!feedback) return;
    // 硬约束：这次作答没落盘就不许翻页（重试入口就是反馈块里的按钮）
    if (saveFailed) return;
    setFeedback(null);
    setPickedKey('');
    setInput('');
    setHintUsed(false);
    setSpellEmpty(false);
    setTtsError('');
    setImgBroken(false);
    pendingSave.current = null;
    startedAt.current = Date.now();
    if (index + 1 >= queue.length) {
      finishRound();
      setFinished(true);
      return;
    }
    setIndex(index + 1);
    flashSaved();
  };

  /** 题目生成不出来时的显式跳过：记一行「跳过 + 原因」，结算页照列 */
  const skipCurrent = () => {
    if (!current) return;
    const why = whyNoQuestion(current, uiLang);
    setResults((prev) => [
      ...prev.filter((r) => r.wordId !== current.word.id),
      { wordId: current.word.id, term: current.word.term, correct: false, due: '', skipped: why }
    ]);
    setFeedback(null);
    setTtsError('');
    setImgBroken(false);
    if (index + 1 >= queue.length) {
      finishRound();
      setFinished(true);
      return;
    }
    setIndex(index + 1);
  };

  const goBack = () => {
    stopSpeak();
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/learn/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/learn/index' });
  };

  const openBook = async (meta: WordBookMeta) => {
    setSrsSnapshot(getAllSm2());
    setOpenBookId(meta.id);
    setBookError('');
    if (book && book.id === meta.id) return;
    setLoadingId(meta.id);
    try {
      const loaded = await loadWordBook(meta);
      setBook(loaded);
    } catch (err) {
      console.warn('[wordDrill] load book failed', err);
      setBookError(err instanceof Error && err.message ? err.message : String(err));
    } finally {
      setLoadingId(null);
    }
  };

  const startUnit = (unit: number) => {
    if (!book) return;
    const words = unitWords(book, unit);
    // 空单元在网格里就是不可点的（没有 0 词可做），这里不再弹一条转瞬即逝的提示
    if (!words.length) return;
    setPool(book.words);
    setView('practice');
    const name = uiLang === 'en' ? book.nameEn : book.name;
    startRound(words, book.words, `${name} · ${t.unit} ${unit}`);
  };

  const backToPack = () => {
    setPool(DRILL_WORDS);
    setBook(null);
    setOpenBookId(null);
    setView('practice');
    startRound(DRILL_WORDS, DRILL_WORDS, t.subtitle);
  };

  // 跳过的题不进正确率分母（没作答不等于答错），但在结算里单独列出来
  const answered = results.filter((r) => !r.skipped);
  const correctCount = answered.filter((r) => r.correct).length;
  const wrongCount = answered.length - correctCount;
  const accuracy = answered.length ? Math.round((correctCount / answered.length) * 100) : 0;

  /** 空轮次也要给出「下一批什么时候到」，而不是一句「暂无数据」 */
  const roundDue = useMemo(() => {
    const states = getAllSm2();
    const learned = pool.filter((w) => !!states[w.id]);
    const now = Date.now();
    let min = Infinity;
    for (const w of learned) {
      const st = states[w.id];
      if (st.dueAt > now) min = Math.min(min, st.dueAt);
    }
    return {
      learned: learned.length,
      due: Number.isFinite(min) ? formatInterval((min - now) / 60000, uiLang === 'en' ? 'en' : 'zh') : ''
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pool, uiLang, finished, results.length]);

  /* ---------------- 词书库 ---------------- */
  if (view === 'books') {
    const opened = book && openBookId === book.id ? book : null;
    const learnedOf = (ids: string[]) => ids.filter((id) => srsSnapshot[id]).length;
    const masteredOf = (ids: string[]) => ids.filter((id) => isMastered(srsSnapshot[id])).length;
    return (
      <View className={styles.page}>
        <View className={styles.topBar}>
          <View className={styles.topRow}>
            <View className={styles.backButton} onClick={() => setView('practice')}>
              <Text className={styles.backIcon}>‹</Text>
              <Text className={styles.backText}>{t.back}</Text>
            </View>
            <Text className={styles.title}>{t.listTitle}</Text>
          </View>
        </View>
        <ScrollView scrollY className={styles.bookScroll}>
          {WORD_BOOKS.map((b) => (
            <View
              key={b.id}
              className={classnames(styles.bookCard, openBookId === b.id && styles.bookCardOpen)}
              onClick={() => openBook(b)}
            >
              <View className={styles.bookHead}>
                <Text className={styles.bookName}>{uiLang === 'en' ? b.nameEn : b.name}</Text>
                <Text className={styles.bookCount}>
                  {b.total} {t.words} · {b.units} {t.units}
                </Text>
              </View>
              <Text className={styles.bookDesc}>{b.desc}</Text>
              {loadingId === b.id ? <Text className={styles.bookHint}>{t.loading}</Text> : null}
              {openBookId === b.id && bookError ? (
                <Text className={styles.bookError}>
                  {t.bookFail}（{bookError}）· {t.bookRetry}
                </Text>
              ) : null}
              {openBookId === b.id && opened ? (
                <>
                  <Text className={styles.bookHint}>
                    {t.learned} {learnedOf(opened.words.map((w) => w.id))}/{opened.total} · {masteredOf(opened.words.map((w) => w.id))} 已掌握
                  </Text>
                  <View className={styles.unitGrid}>
                    {Array.from({ length: opened.units }, (_, i) => i + 1).map((u) => {
                      const ids = opened.words.filter((w) => w.unit === u).map((w) => w.id);
                      const learned = learnedOf(ids);
                      const emptyUnit = ids.length === 0;
                      return (
                        <View
                          key={u}
                          className={classnames(
                            styles.unitCell,
                            emptyUnit && styles.unitCellEmpty,
                            !emptyUnit && learned >= ids.length && styles.unitCellDone
                          )}
                          onClick={(e) => {
                            e.stopPropagation?.();
                            startUnit(u);
                          }}
                        >
                          <Text className={styles.unitNum}>{u}</Text>
                          <Text className={styles.unitMeta}>
                            {emptyUnit ? '—' : `${learned}/${ids.length}`}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                </>
              ) : null}
            </View>
          ))}
          <View className={styles.ghostBtn} onClick={backToPack}>
            <Text className={styles.ghostBtnText}>{t.backToPractice}</Text>
          </View>
        </ScrollView>
      </View>
    );
  }

  /* ---------------- 结算 ---------------- */
  if (finished) {
    /*
     * 空轮次写「结果」不写「状态」：旧版这里照样渲染「本轮完成 0 / 0 / 0%」，
     * 看起来像做砸了，其实只是没有可做的词。现在直接说这一轮结束、下一批什么时候到。
     */
    const emptyRound = results.length === 0;
    return (
      <View className={styles.page}>
        <View className={styles.topBar}>
          <View className={styles.topRow}>
            <View className={styles.backButton} onClick={goBack}>
              <Text className={styles.backIcon}>‹</Text>
              <Text className={styles.backText}>{t.back}</Text>
            </View>
            <Text className={styles.title}>{sessionTitle}</Text>
          </View>
        </View>
        <View className={styles.card}>
          {emptyRound ? (
            <>
              <Text className={styles.summaryIcon}>🌙</Text>
              <Text className={styles.summaryTitle}>{t.roundDone}</Text>
              <Text className={styles.summaryHint}>
                {roundDue.learned === 0
                  ? t.empty
                  : roundDue.due
                    ? fill(t.roundDoneHint, { due: roundDue.due })
                    : t.roundDoneNoDue}
              </Text>
            </>
          ) : (
            <>
              <Text className={styles.summaryIcon}>{wrongCount === 0 ? '🎉' : '📈'}</Text>
              <Text className={styles.summaryTitle}>{t.summary}</Text>
              <View className={styles.statRow}>
                <View className={styles.statCell}>
                  <Text className={styles.statNum}>{correctCount}</Text>
                  <Text className={styles.statLabel}>{t.correctCount}</Text>
                </View>
                <View className={styles.statDivider} />
                <View className={styles.statCell}>
                  <Text className={styles.statNum}>{wrongCount}</Text>
                  <Text className={styles.statLabel}>{t.wrongCount}</Text>
                </View>
                <View className={styles.statDivider} />
                <View className={styles.statCell}>
                  <Text className={styles.statNum}>{accuracy}%</Text>
                  <Text className={styles.statLabel}>{t.accuracy}</Text>
                </View>
              </View>
            </>
          )}
        </View>
        {results.length ? (
          <View className={styles.section}>
            <Text className={styles.sectionTitle}>{t.reviewQueue}</Text>
            {results.map((r) => (
              <View key={r.wordId} className={styles.resultRow}>
                <Text
                  className={classnames(
                    styles.resultMark,
                    r.skipped ? styles.markSkip : r.correct ? styles.markOk : styles.markBad
                  )}
                >
                  {r.skipped ? '–' : r.correct ? '✓' : '✗'}
                </Text>
                <Text className={styles.resultTerm}>{r.term}</Text>
                <Text className={styles.resultDue}>
                  {r.skipped ? t.skippedMark : r.saved === false ? t.notSaved : r.due}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        <View className={styles.finishActions}>
          <View className={styles.primaryBtn} onClick={() => startRound(pool, pool, sessionTitle)}>
            <Text className={styles.primaryBtnText}>{t.again}</Text>
          </View>
          <View className={styles.ghostBtn} onClick={() => setView('books')}>
            <Text className={styles.ghostBtnText}>{t.books}</Text>
          </View>
        </View>
      </View>
    );
  }

  /* ---------------- 答题 ---------------- */
  if (!current) {
    return (
      <View className={styles.page}>
        <View className={styles.topBar}>
          <View className={styles.topRow}>
            <View className={styles.backButton} onClick={goBack}>
              <Text className={styles.backIcon}>‹</Text>
              <Text className={styles.backText}>{t.back}</Text>
            </View>
            <Text className={styles.title}>{sessionTitle}</Text>
          </View>
        </View>
        <View className={styles.card}>
          <Text className={styles.summaryTitle}>{t.roundDone}</Text>
          <View className={styles.primaryBtn} onClick={() => setView('books')}>
            <Text className={styles.primaryBtnText}>{t.books}</Text>
          </View>
        </View>
      </View>
    );
  }

  const lang: 'zh' | 'en' = uiLang === 'en' ? 'en' : 'zh';
  const position = Math.min(index + 1, total);
  /*
   * 顶部只有一块状态牌、一句话。四类信息互斥，优先级：
   *   存不上（必须马上看见） > 本轮结果（反馈开着时） > 已保存（翻页后闪一下） > 进度。
   * 旧版是进度条 + 「3/12」+ 轮次说明 + 语音警告四条并列，同一个事实说两遍。
   */
  const status = saveFailed
    ? { kind: 'fail' as const, text: t.statusSaveFail }
    : feedback
      ? {
          kind: 'result' as const,
          text: feedback.correct
            ? fill(t.statusResultOk, { due: dueLabel(feedback.state, lang) })
            : fill(t.statusResultBad, { due: dueLabel(feedback.state, lang) })
        }
      : savedFlash
        ? { kind: 'saved' as const, text: fill(t.statusSaved, { i: position, n: total }) }
        : consolidation
          ? { kind: 'consolidation' as const, text: fill(t.statusConsolidation, { i: position, n: total }) }
          : {
              kind: 'progress' as const,
              text: (() => {
                const bits: string[] = [];
                if (roundMeta.review) bits.push(fill(t.metaReview, { n: roundMeta.review }));
                if (roundMeta.fresh) bits.push(fill(t.metaNew, { n: roundMeta.fresh }));
                const base = fill(t.statusProgress, { i: position, n: total });
                return bits.length ? `${base} · ${bits.join(' · ')}` : base;
              })()
            };
  const dotClass =
    status.kind === 'saved'
      ? styles.statusDotOk
      : status.kind === 'fail'
        ? styles.statusDotFail
        : styles.statusDotBrand;
  // 降级说明：被跳过的题型逐条写清楚，不靠一眼就消失的 toast
  const noticeLines = [
    ...skips.lines,
    imgBroken ? t.imgBroken : '',
    ttsError
      ? fill(question && question.kind === 'listen' ? t.ttsFail : t.ttsFailPlain, { msg: ttsError })
      : ''
  ].filter(Boolean);

  const shell = (body: ReactNode) => (
    <View className={styles.page}>
      <View className={styles.topBar}>
        <View className={styles.topRow}>
          <View className={styles.backButton} onClick={goBack}>
            <Text className={styles.backIcon}>‹</Text>
            <Text className={styles.backText}>{t.back}</Text>
          </View>
          <Text className={styles.title}>{sessionTitle}</Text>
        </View>
      </View>

      <View className={classnames(styles.statusBar, status.kind === 'fail' && styles.statusBarFail)}>
        <View className={styles.statusRow}>
          <View className={classnames(styles.statusDot, dotClass)} />
          <Text className={styles.statusText}>{status.text}</Text>
        </View>
        <View className={styles.rail}>
          <View className={styles.railFill} style={{ width: `${percent}%` }} />
        </View>
      </View>

      {noticeLines.length ? (
        <View className={styles.notice}>
          <Text className={styles.noticeTitle}>{t.noticeTitle}</Text>
          {noticeLines.map((line) => (
            <Text key={line} className={styles.noticeLine}>
              {line}
            </Text>
          ))}
        </View>
      ) : null}

      {body}

      <View className={styles.footerLinks}>
        <Text className={styles.footerLink} onClick={() => setView('books')}>
          {t.books}
        </Text>
        <Text className={styles.footerDot}>·</Text>
        <Text className={styles.footerLink} onClick={backToPack}>
          {DRILL_PACK_ID}
        </Text>
      </View>
    </View>
  );

  // 有词但题生不出来：说清是哪类题、为什么，并给一个显式「跳过这题」（结算页照列）
  if (!question) {
    return shell(
      <View className={styles.card}>
        <Text className={styles.skipTitle}>{fill(t.questionMissing, { why: whyNoQuestion(current, uiLang) })}</Text>
        <Text className={styles.skipWord}>
          {current.word.term}
          {current.word.phonetic ? ` /${current.word.phonetic}/` : ''} · {current.word.meaning}
        </Text>
        <View className={styles.primaryBtn} onClick={skipCurrent}>
          <Text className={styles.primaryBtnText}>{t.skipQuestion}</Text>
        </View>
      </View>
    );
  }

  const answerLabel = feedback?.answerLabel || current.word.term;
  const isImageKind = question.kind === 'wordToImage' || question.kind === 'imageToWord';
  /*
   * 落盘三态（页面里唯一判定源是 saveFailed / pendingSave.current）：
   *   · 未落定 —— 还没有 feedback：反馈块不渲染，屏上不出现任何计划值；
   *   · 已落定 —— 写入被读回确认：反馈块给「下次复习 + ease」，顶部写「已保存」；
   *   · 失败   —— 反馈块换成失败说明 + 重试：两个数字都不出现，不留"默认值"。
   * 写入是同步的（Taro.setStorageSync + 同一 tick 读回比对），没有「正在保存」的渲染窗口，
   * 所以界面不会先按成功显示再改口 —— 计划值只在确认后出现，这是结构而不是自觉。
   */
  const plan = feedback ? planLine(!saveFailed, feedback.state, t.nextDue, lang) : null;

  return shell(
    <View className={styles.card}>
        {question.kind === 'wordToImage' ? (
          <View className={styles.promptBox}>
            <Text className={styles.term}>{current.word.term}</Text>
            {current.word.phonetic ? <Text className={styles.phonetic}>/{current.word.phonetic}/</Text> : null}
            {audioOk ? (
              <View className={styles.speakBtn} onClick={() => speak(current.word.term)}>
                <Text className={styles.speakBtnText}>🔊</Text>
              </View>
            ) : null}
            <Text className={styles.promptHint}>{t.pickImage}</Text>
          </View>
        ) : null}

        {question.kind === 'imageToWord' && question.promptImage ? (
          <View className={styles.promptBox}>
            <Image
              className={styles.promptImage}
              src={question.promptImage}
              mode="aspectFill"
              lazyLoad
              onError={() => setImgBroken(true)}
            />
            <Text className={styles.promptHint}>{t.pickWord}</Text>
          </View>
        ) : null}

        {question.kind === 'spell' ? (
          <View className={styles.promptBox}>
            <Text className={styles.spellMeaning}>{current.word.meaning}</Text>
            {current.word.phonetic ? <Text className={styles.phonetic}>/{current.word.phonetic}/</Text> : null}
            {audioOk ? (
              <View className={styles.speakBtn} onClick={() => speak(current.word.term)}>
                <Text className={styles.speakBtnText}>🔊 {t.play}</Text>
              </View>
            ) : null}
            <Text className={styles.promptHint}>{t.spell}</Text>
          </View>
        ) : null}

        {question.kind === 'listen' ? (
          <View className={styles.promptBox}>
            <View className={styles.listenBtn} onClick={() => speak(question.speakText || current.word.term)}>
              <Text className={styles.listenIcon}>🔊</Text>
            </View>
            {/* 发音没播出来时把词写出来，这道题仍然可答；正常情况只给声音 */}
            {ttsError ? <Text className={styles.fallbackTerm}>{current.word.term}</Text> : null}
            <Text className={styles.promptHint}>{ttsError ? t.listenFallbackHint : t.listen}</Text>
          </View>
        ) : null}

        {question.kind === 'cloze' ? (
          <View className={styles.promptBox}>
            <Text className={styles.stem}>{question.stem}</Text>
            <Text className={styles.promptHint}>{t.cloze}</Text>
          </View>
        ) : null}

        {isImageKind && question.options.length ? (
          <View className={styles.imageGrid}>
            {question.options.map((opt) => {
              const state = !feedback
                ? ''
                : opt.key === question.answerKey
                  ? styles.imageOptionRight
                  : opt.key === pickedKey
                    ? styles.imageOptionWrong
                    : styles.imageOptionDim;
              return (
                <View key={opt.key} className={classnames(styles.imageOption, state)} onClick={() => onPickOption(opt.key)}>
                  {question.kind === 'wordToImage' && opt.image ? (<Image className={styles.optionImg} src={opt.image} mode="aspectFill" lazyLoad />) : null}
                  {question.kind === 'imageToWord' ? <Text className={styles.optionCaption}>{opt.label}</Text> : null}
                </View>
              );
            })}
          </View>
        ) : null}

        {(question.kind === 'listen' || question.kind === 'cloze') && question.options.length ? (
          <View className={styles.options}>
            {question.options.map((opt, i) => {
              const state = !feedback
                ? ''
                : opt.key === question.answerKey
                  ? styles.optionRight
                  : opt.key === pickedKey
                    ? styles.optionWrong
                    : styles.optionDim;
              return (
                <View key={opt.key} className={classnames(styles.option, state)} onClick={() => onPickOption(opt.key)}>
                  <Text className={styles.optionKey}>{String.fromCharCode(65 + i)}</Text>
                  <Text className={styles.optionLabel}>{opt.label}</Text>
                </View>
              );
            })}
          </View>
        ) : null}

        {question.kind === 'spell' ? (
          <View className={styles.spellBox}>
            <Input
              className={styles.spellInput}
              value={input}
              placeholder={hintUsed ? spellHint(current.word.term) : t.spellPlaceholder}
              onInput={(e) => {
                setInput(e.detail.value);
                if (spellEmpty) setSpellEmpty(false);
              }}
              onConfirm={onSubmitSpell}
              confirmType="done"
              disabled={!!feedback}
            />
            {/* 空输入不再弹 toast：提示留在输入框下面，直到真的输入了字 */}
            {spellEmpty ? <Text className={styles.spellEmpty}>{t.spellEmpty}</Text> : null}
            {hintUsed && !feedback ? <Text className={styles.spellHintText}>{spellHint(current.word.term)}</Text> : null}
            <View className={styles.spellActions}>
              <View className={styles.hintBtn} onClick={() => !feedback && setHintUsed(true)}>
                <Text className={styles.hintBtnText}>{t.hint}</Text>
              </View>
              <View className={styles.primaryBtn} onClick={feedback ? (saveFailed ? retrySave : goNext) : onSubmitSpell}>
                <Text className={styles.primaryBtnText}>
                  {feedback ? (saveFailed ? t.retrySave : t.next) : t.submit}
                </Text>
              </View>
            </View>
          </View>
        ) : null}

        {feedback ? (
          <View className={classnames(styles.feedback, feedback.correct ? styles.feedbackOk : styles.feedbackBad)}>
            <Text className={styles.feedbackTitle}>{feedback.correct ? `✓ ${t.correct}` : `✗ ${t.wrong}`}</Text>
            {!feedback.correct ? (
              <Text className={styles.feedbackAnswer}>
                {t.answer}：{answerLabel}
              </Text>
            ) : null}
            <Text className={styles.feedbackWord}>
              {current.word.term}
              {current.word.phonetic ? ` /${current.word.phonetic}/` : ''} {current.word.meaning}
            </Text>
            {feedback.example ? <Text className={styles.feedbackExample}>{feedback.example}</Text> : null}
            {feedback.exampleCn ? <Text className={styles.feedbackExampleCn}>{feedback.exampleCn}</Text> : null}
            {plan ? <Text className={styles.feedbackNext}>{plan}</Text> : null}
            {/* 没存上：不给时间、不给 ease，只给后果与重试入口（拼写题的重试在输入框下方，这里不重复第二个按钮） */}
            {saveFailed ? (
              <View className={styles.saveFail}>
                <Text className={styles.saveFailTitle}>{t.saveFailTitle}</Text>
                <Text className={styles.saveFailText}>{t.saveFailBody}</Text>
                {question.kind !== 'spell' ? (
                  <View className={styles.primaryBtn} onClick={retrySave}>
                    <Text className={styles.primaryBtnText}>{t.retrySave}</Text>
                  </View>
                ) : null}
              </View>
            ) : null}
            {!saveFailed && question.kind !== 'spell' ? (
              <View className={styles.primaryBtn} onClick={goNext}>
                <Text className={styles.primaryBtnText}>{t.next}</Text>
              </View>
            ) : null}
          </View>
        ) : null}
    </View>
  );
}
