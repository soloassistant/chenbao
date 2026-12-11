import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Image, Input, ScrollView } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { DRILL_PACK, DRILL_PACK_ID } from '@/data/wordDrillPack';
import { WORD_BOOKS } from '@/data/wordbookCatalog';
import { imageOf } from '@/data/wordImages';
import {
  buildQuestion,
  canAsk,
  checkSpelling,
  spellHint,
  KIND_CYCLE,
  type QuizKind,
  type QuizQuestion,
  type QuizWord
} from '@/utils/wordQuiz';
import { finishRound, getAllSm2, getRound, gradeDrill, readDrillStore } from '@/utils/wordDrillStore';
import { dueLabel, isDue, type Sm2Quality, type Sm2State } from '@/utils/sm2';
import { loadWordBook, type LoadedBook } from '@/utils/wordBooksLoader';
import { isTtsLangSupported, startSpeak, stopSpeak } from '@/utils/tts';
import { useLanguageStore } from '@/store/language';
import { planLine } from './feedbackText';
import styles from './index.module.scss';

/**
 * 词汇闯关（百词斩式闭环）—— 2026-12-10，二次改版：首屏从"一句话状态牌"改成**词表**。
 *
 * 这一版的形态（用户口径）：
 *   · 首屏 = 当前词书当前单元的词表：词形为主、一行释义、右侧「未学 / 待复习 / 1 天后」；
 *     没有欢迎语、没有状态说明、没有解释性文案；
 *   · 点任意一个词 → 词卡（大图 / 词形 / 音标 / 释义 / 例句 / 发音）→「开始练习」出一道题；
 *     点哪个学哪个，不必先按固定题序跑一整轮；
 *   · 做完回词表，刚学的词立刻按**存储里的真实状态**改标记（词表只读存储，不拿计划值撑场面）；
 *   · 词书 / 单元都能切，选中的（书, 单元）写进 UI 偏好 learn-drill-view-v1，下次进来还是这一页。
 *
 * 判分、间隔、调度全在 utils/wordQuiz.ts、utils/sm2.ts、utils/wordDrillStore.ts；
 * 本文件只编排界面：选词 → 出题 → 写后读回 → 回列表。
 */
type UiLang = 'zh' | 'en';

const PACK_ID = DRILL_PACK_ID;

/** 闭环包挂上图：image 由 wordImages.ts 单一登记处提供（缺图的词自动落空，图片题会跳过） */
const DRILL_WORDS: QuizWord[] = DRILL_PACK.map((w) => ({ ...w, image: imageOf(w.term) }));

/** 词表 / 词书 / 单元偏好的存储键（只管界面翻到哪儿，不碰 learn-sm2-v1） */
const VIEW_PREF_KEY = 'learn-drill-view-v1';

interface DrillSourceWord extends QuizWord {
  /** 词书里的单元号（闭环包没有单元概念，恒为 1） */
  unit?: number;
}

interface UiSource {
  id: string;
  names: { zh: string; en: string };
  units: number;
  words: DrillSourceWord[];
}

const PACK_SOURCE: UiSource = {
  id: PACK_ID,
  names: { zh: '核心高频', en: 'Core 24' },
  units: 1,
  words: DRILL_WORDS
};

const TEXT = {
  zh: {
    back: '返回',
    loading: '词书加载中…',
    loadFail: '这本词书没加载成功，点这里重试',
    emptyUnit: '这个单元还没有词，换一个单元看看',
    emptyBook: '这本词书还没加载出来，换一本看看',
    start: '开始练习',
    newWord: '未学',
    dueNow: '待复习',
    dueIn: '{due}后',
    /* 词表顶部的概览（2026-12-10 重建）：只写标签，数字全部来自存储里的真实状态 */
    learned: '已学',
    listTitle: '词表',
    /* 题型提示 */
    pickImage: '选出与这个单词相符的图片',
    pickWord: '这个图片对应哪个单词？',
    spell: '根据释义拼出这个单词',
    listen: '听发音，选出正确的中文释义',
    cloze: '选词填空',
    hint: '提示',
    submit: '提交',
    next: '继续',
    correct: '答对了',
    wrong: '答错了',
    answer: '正确答案',
    nextDue: '下次复习',
    spellPlaceholder: '在这里输入单词',
    spellEmpty: '先输入再提交',
    listenFallbackHint: '发音不可用 · 已显示单词',
    noQuestion: '这个词暂时出不了题',
    imgFailed: '配图没加载出来',
    /* 保存失败：反馈块只说「没存上」与后果，复习计划值一个都不出现 */
    saveFailTitle: '这次作答没存上',
    saveFailBody: '还没记进复习计划，下次复习时间要等存上才成立 —— 现在给不了。离开这一页，这次作答就丢了。',
    retrySave: '重试保存'
  },
  en: {
    back: 'Back',
    loading: 'Loading…',
    loadFail: 'This book did not load. Tap to retry',
    emptyUnit: 'No words in this unit yet — try another unit',
    emptyBook: 'This book is not available — try another one',
    start: 'Start practice',
    newWord: 'new',
    dueNow: 'due',
    dueIn: 'in {due}',
    learned: 'learned',
    listTitle: 'Words',
    pickImage: 'Pick the picture that matches this word',
    pickWord: 'Which word matches this picture?',
    spell: 'Spell the word from its meaning',
    listen: 'Listen and pick the correct meaning',
    cloze: 'Fill in the blank',
    hint: 'Hint',
    submit: 'Submit',
    next: 'Continue',
    correct: 'Correct',
    wrong: 'Not quite',
    answer: 'Answer',
    nextDue: 'Next review',
    spellPlaceholder: 'Type the word',
    spellEmpty: 'Type the word first',
    listenFallbackHint: 'No audio · the word is shown',
    noQuestion: 'No question can be built for this word yet',
    imgFailed: 'Picture did not load',
    saveFailTitle: 'This answer did not save',
    saveFailBody:
      'It is not in your review plan yet, so there is no next-review time to show — that only exists once the answer is stored. Leaving this page discards it.',
    retrySave: 'Retry save'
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

interface ViewPref {
  sourceId: string;
  /** 每本词书各自记住翻到哪一单元 */
  unitBy: Record<string, number>;
}

/** 文案占位符填充：{n} / {due} */
function fill(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (_all, key: string) => (vars[key] === undefined ? '' : String(vars[key])));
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
 * 这个词这次考哪种题型：从 KIND_CYCLE 的 `offset` 位开始找第一个**真能出题**的类型。
 * 用 canAsk + buildQuestion 双判（canAsk 放行但凑不齐干扰项的情况不硬出）。
 */
function pickKind(
  word: QuizWord,
  pool: QuizWord[],
  offset: number,
  audio: boolean,
  exclude: QuizKind[] = []
): QuizKind | null {
  const len = KIND_CYCLE.length;
  const start = ((offset % len) + len) % len;
  for (let i = 0; i < len; i++) {
    const kind = KIND_CYCLE[(start + i) % len];
    if (exclude.includes(kind)) continue;
    if (!canAsk(kind, word, pool, { audio })) continue;
    if (!buildQuestion(word, pool, kind, offset)) continue;
    return kind;
  }
  return null;
}

function audioSupported(): boolean {
  if (process.env.TARO_ENV === 'weapp') return isTtsLangSupported('en-US');
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

function readViewPref(): ViewPref {
  try {
    const raw = Taro.getStorageSync(VIEW_PREF_KEY);
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (obj && typeof obj === 'object' && typeof (obj as ViewPref).sourceId === 'string') {
      const unitBy = (obj as ViewPref).unitBy;
      return {
        sourceId: (obj as ViewPref).sourceId,
        unitBy: unitBy && typeof unitBy === 'object' ? unitBy : {}
      };
    }
  } catch (err) {
    console.warn('[wordDrill] read view pref failed', err);
  }
  return { sourceId: PACK_ID, unitBy: {} };
}

/** 只记「翻到哪儿」；写不进去也不影响作答（不是复习状态，不设闸） */
function writeViewPref(sourceId: string, unit: number): void {
  try {
    const prev = readViewPref();
    Taro.setStorageSync(VIEW_PREF_KEY, { sourceId, unitBy: { ...prev.unitBy, [sourceId]: unit } });
  } catch (err) {
    console.warn('[wordDrill] write view pref failed', err);
  }
}

function toSource(book: LoadedBook): UiSource {
  return {
    id: book.id,
    names: { zh: book.name, en: book.nameEn },
    units: book.units,
    words: book.words as DrillSourceWord[]
  };
}

export default function WordDrillPage() {
  const uiLang = (useLanguageStore((s) => s.lang) || 'zh') as UiLang;
  const t = TEXT[uiLang === 'en' ? 'en' : 'zh'];
  const lang: 'zh' | 'en' = uiLang === 'en' ? 'en' : 'zh';

  /** 首屏就是词表 —— 没有欢迎页，也没有"本周目标"这类文案 */
  const [view, setView] = useState<'list' | 'card' | 'quiz'>('list');
  const [sourceId, setSourceId] = useState<string>(PACK_ID);
  const [source, setSource] = useState<UiSource | null>(PACK_SOURCE);
  const [unit, setUnit] = useState(1);
  const [loadingId, setLoadingId] = useState('');
  const [loadError, setLoadError] = useState('');
  /** 词表的状态列：一次读存储，拿到的就是**已生效**的状态 */
  const [snapshot, setSnapshot] = useState<Record<string, Sm2State>>({});
  const [cardId, setCardId] = useState('');

  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [index, setIndex] = useState(0);
  const [pickedKey, setPickedKey] = useState('');
  const [input, setInput] = useState('');
  const [hintUsed, setHintUsed] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  /** 作答是否真的写进了本地存储；false 时翻页被拦下 */
  const [saveFailed, setSaveFailed] = useState(false);
  /** 发音失败的原因（空串 = 正常）；TTS 静默失败必须落到界面上 */
  const [ttsError, setTtsError] = useState('');
  const [imgBroken, setImgBroken] = useState(false);
  /** 词卡大图加载失败（与题干图分开记：一张图坏了不该影响另一张的判定） */
  const [cardImgBroken, setCardImgBroken] = useState(false);
  const [spellEmpty, setSpellEmpty] = useState(false);

  const startedAt = useRef<number>(Date.now());
  const pendingSave = useRef<{ wordId: string; quality: Sm2Quality; state: Sm2State } | null>(null);
  const audioOk = useMemo(() => audioSupported(), []);

  const pool = source?.words || DRILL_WORDS;

  /** 进哪本词书、哪一单元；书正文按需加载（小程序端未接分包会走到 catch） */
  const enterSource = useCallback(async (id: string, wantUnit: number) => {
    setSourceId(id);
    setLoadError('');
    setSnapshot(getAllSm2());
    if (id === PACK_ID) {
      setSource(PACK_SOURCE);
      setUnit(1);
      writeViewPref(PACK_ID, 1);
      return;
    }
    const meta = WORD_BOOKS.find((b) => b.id === id);
    if (!meta) return;
    setLoadingId(id);
    try {
      const book = await loadWordBook(meta);
      const nextUnit = Math.min(Math.max(1, Math.round(wantUnit) || 1), Math.max(1, book.units));
      setSource(toSource(book));
      setUnit(nextUnit);
      writeViewPref(id, nextUnit);
    } catch (err) {
      console.warn('[wordDrill] load book failed', err);
      setSource(null);
      setLoadError(err instanceof Error && err.message ? err.message : String(err));
    } finally {
      setLoadingId('');
    }
  }, []);

  // 上次翻到哪本、哪个单元就回哪儿；没有记录时落在闭环 24 词
  useEffect(() => {
    const pref = readViewPref();
    void enterSource(pref.sourceId, pref.unitBy[pref.sourceId] || 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => stopSpeak(), []);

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

  const current = view === 'quiz' ? queue[index] : undefined;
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
  }, [question?.wordId, question?.kind, index, view]);

  /** 当前单元的词（闭环包没有单元概念，整包就是一组） */
  const words = useMemo(() => {
    if (!source) return [];
    if (source.id === PACK_ID) return source.words;
    return source.words.filter((w) => (w.unit || 1) === unit);
  }, [source, unit]);

  const cardWord = useMemo(() => (source ? source.words.find((w) => w.id === cardId) : undefined), [source, cardId]);

  /**
   * 本组词的三个计数（词表与词卡共用）。
   * 只读 snapshot —— 也就是存储里**已生效**的状态（getAllSm2 的读回），不拿计划值撑场面。
   * 三个数互斥：已学（有记录）/ 待复习（已学里今天到期）/ 未学（没有记录），加起来 = 本组词数。
   */
  const tally = useMemo(() => {
    const now = Date.now();
    let due = 0;
    let fresh = 0;
    for (const w of words) {
      const st = snapshot[w.id];
      if (!st) fresh += 1;
      else if (isDue(st, now)) due += 1;
    }
    return { total: words.length, due, fresh, learned: words.length - fresh };
  }, [words, snapshot]);

  const selectSource = (id: string) => {
    if (id === sourceId) return;
    const pref = readViewPref();
    // 之前翻过这本就回到那一单元，没翻过从第 1 单元开始
    void enterSource(id, pref.unitBy[id] || 1);
  };

  const chooseUnit = (u: number) => {
    if (u === unit) return;
    setUnit(u);
    writeViewPref(sourceId, u);
  };

  const refreshSnapshot = () => setSnapshot(getAllSm2());

  const openCard = (w: QuizWord) => {
    setCardId(w.id);
    setView('card');
    setTtsError('');
    setImgBroken(false);
    setCardImgBroken(false);
    setFeedback(null);
    setSaveFailed(false);
    pendingSave.current = null;
  };

  const resetQuestion = () => {
    setPickedKey('');
    setInput('');
    setHintUsed(false);
    setFeedback(null);
    setSpellEmpty(false);
    setTtsError('');
    setImgBroken(false);
    pendingSave.current = null;
    startedAt.current = Date.now();
  };

  /** 开始练这个词：一次访问出一道题（答错会在本轮内换题型再考一次） */
  const startPractice = (word: QuizWord) => {
    const round = getRound();
    const kind = pickKind(word, pool, round, audioOk);
    if (!kind) return;
    setQueue([{ word, kind, seed: round }]);
    setIndex(0);
    resetQuestion();
    setSaveFailed(false);
    setView('quiz');
  };

  /** 回词表：状态直接从存储重读，列表上立刻是这一题之后的真实状态 */
  const backToList = () => {
    stopSpeak();
    refreshSnapshot();
    setQueue([]);
    setIndex(0);
    resetQuestion();
    setSaveFailed(false);
    setView('list');
  };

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
      // 答错：本轮内换一种题型再考一次（紧接着，不隔卡 —— 这一轮就这一个词）
      if (!correct && !current.relearn) {
        const nextKind = pickKind(current.word, pool, current.seed + 1, audioOk, [current.kind]);
        if (nextKind) {
          setQueue((prev) => {
            const next = prev.slice();
            next.splice(Math.min(next.length, index + 1), 0, {
              word: current.word,
              kind: nextKind,
              seed: current.seed + 1,
              relearn: true
            });
            return next;
          });
        }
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
    [current, index, pool, audioOk]
  );

  /** 保存失败后的重试：先看存储里是不是已经是这份状态，避免第二次落盘把间隔又推一档 */
  const retrySave = useCallback(() => {
    const pending = pendingSave.current;
    if (!pending) return;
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
    // 重试成功 = 这一题终于生效：反馈块要跟着回到「已保存」，再刷新词表快照
    setFeedback((prev) => (prev ? { ...prev, state } : prev));
    refreshSnapshot();
  }, []);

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
    if (index + 1 >= queue.length) {
      // 这一轮（这个词）做完：记一次轮次让下次换题型，再回词表
      finishRound();
      backToList();
      return;
    }
    setIndex(index + 1);
    resetQuestion();
  };

  const canPractice = useMemo(() => {
    if (!cardWord) return null;
    return pickKind(cardWord, pool, getRound(), audioOk);
  }, [cardWord, pool, audioOk]);

  /* ---------------- 词表（首屏） ---------------- */
  if (view === 'list') {
    const now = Date.now();
    const statusOf = (w: QuizWord) => {
      const st = snapshot[w.id];
      if (!st) return { text: t.newWord, kind: 'new' as const };
      if (isDue(st, now)) return { text: t.dueNow, kind: 'due' as const };
      return { text: fill(t.dueIn, { due: dueLabel(st, lang) }), kind: 'later' as const };
    };
    const { total: totalN, due: dueN, fresh: newN, learned: learnedN } = tally;
    const pct = totalN > 0 ? Math.round((learnedN / totalN) * 100) : 0;
    return (
      <View className={styles.page}>
        <View className={styles.topBar}>
          <View className={styles.topRow}>
            <View className={styles.backButton} onClick={() => Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/learn/index' }))}>
              <Text className={styles.backIcon}>‹</Text>
              <Text className={styles.backText}>{t.back}</Text>
            </View>
            <Text className={styles.title}>{source ? source.names[lang] : ''}</Text>
          </View>
        </View>

        {/*
         * 概览卡：这一页此前一句进度都没有 —— 进来只能看见 24 个「未学」，看不出学到哪。
         * 现在把「已学 / 待复习 / 未学」一次说清：一个总数 + 一条轨 + 两枚可行动的数。
         * 没有欢迎语、没有鼓励句，全部是存储里的真实计数。
         */}
        {totalN > 0 ? (
          <View className={styles.summary}>
            <View className={styles.summaryFigureRow}>
              <Text className={styles.summaryFigure}>{learnedN}</Text>
              <Text className={styles.summaryTotal}>/{totalN}</Text>
              <Text className={styles.summaryFigureLabel}>{t.learned}</Text>
            </View>
            <View className={styles.summaryPills}>
              <View className={styles.summaryPill}>
                <Text className={classnames(styles.summaryPillNum, dueN > 0 && styles.summaryPillNumDue)}>{dueN}</Text>
                <Text className={styles.summaryPillLabel}>{t.dueNow}</Text>
              </View>
              <View className={styles.summaryPill}>
                <Text className={styles.summaryPillNum}>{newN}</Text>
                <Text className={styles.summaryPillLabel}>{t.newWord}</Text>
              </View>
            </View>
            <View className={styles.summaryTrack}>
              <View className={styles.summaryFill} style={{ width: `${pct}%` }} />
            </View>
          </View>
        ) : null}

        {/* 切词书 */}
        <ScrollView scrollX className={styles.chipScroll}>
          <View className={styles.chipRow}>
            <View
              className={classnames(styles.chip, sourceId === PACK_ID && styles.chipOn)}
              onClick={() => selectSource(PACK_ID)}
            >
              <Text className={classnames(styles.chipText, sourceId === PACK_ID && styles.chipTextOn)}>
                {PACK_SOURCE.names[lang]}
              </Text>
            </View>
            {WORD_BOOKS.map((b) => (
              <View
                key={b.id}
                className={classnames(styles.chip, sourceId === b.id && styles.chipOn)}
                onClick={() => selectSource(b.id)}
              >
                <Text className={classnames(styles.chipText, sourceId === b.id && styles.chipTextOn)}>
                  {loadingId === b.id ? t.loading : uiLang === 'en' ? b.nameEn : b.name}
                </Text>
              </View>
            ))}
          </View>
        </ScrollView>

        {/* 切单元：只有一组时不占一行 */}
        {source && source.units > 1 ? (
          <ScrollView scrollX className={styles.chipScroll}>
            <View className={styles.chipRow}>
              {Array.from({ length: source.units }, (_, i) => i + 1).map((u) => (
                <View key={u} className={classnames(styles.unitChip, u === unit && styles.chipOn)} onClick={() => chooseUnit(u)}>
                  <Text className={classnames(styles.chipText, u === unit && styles.chipTextOn)}>{u}</Text>
                </View>
              ))}
            </View>
          </ScrollView>
        ) : null}

        {loadError ? (
          <View className={styles.listNote} onClick={() => void enterSource(sourceId, unit)}>
            <Text className={styles.listNoteText}>
              {t.loadFail}（{loadError}）
            </Text>
          </View>
        ) : null}

        {!source && !loadError ? <Text className={styles.emptyLine}>{t.loading}</Text> : null}
        {source && !words.length ? (
          <Text className={styles.emptyLine}>{source.id === PACK_ID ? t.emptyBook : t.emptyUnit}</Text>
        ) : null}

        {words.length ? (
          <View className={styles.sectionHead}>
            <Text className={styles.sectionTitle}>{t.listTitle}</Text>
          </View>
        ) : null}

        <View className={styles.list}>
          {words.map((w) => {
            const st = statusOf(w);
            return (
              <View key={w.id} className={styles.listRow} onClick={() => openCard(w)}>
                <View className={styles.listMain}>
                  <Text className={styles.listTerm}>{w.term}</Text>
                  <Text className={styles.listMeaning}>{w.meaning}</Text>
                </View>
                {/*
                 * 状态只有「待复习」带底色的胶囊 —— 一行里 18 个「未学」都带胶囊时，
                 * 24 个同样的灰块把真正要处理的那 2 个词淹掉了。文字一个都没少，只是分级。
                 */}
                <Text
                  className={classnames(
                    styles.statusChip,
                    st.kind === 'due' && styles.statusChipDue,
                    st.kind === 'later' && styles.statusChipLater
                  )}
                >
                  {st.text}
                </Text>
              </View>
            );
          })}
        </View>
      </View>
    );
  }

  /* ---------------- 词卡 ---------------- */
  if (view === 'card') {
    if (!cardWord) {
      return (
        <View className={styles.page}>
          <Text className={styles.emptyLine}>{t.noQuestion}</Text>
          <View className={styles.primaryBtn} onClick={backToList}>
            <Text className={styles.primaryBtnText}>{t.back}</Text>
          </View>
        </View>
      );
    }
    const st = snapshot[cardWord.id];
    const dueKind: 'new' | 'due' | 'later' = !st ? 'new' : isDue(st, Date.now()) ? 'due' : 'later';
    const dueText = !st ? t.newWord : dueKind === 'due' ? t.dueNow : fill(t.dueIn, { due: dueLabel(st, lang) });
    return (
      <View className={styles.page}>
        <View className={styles.topBar}>
          <View className={styles.topRow}>
            <View className={styles.backButton} onClick={backToList}>
              <Text className={styles.backIcon}>‹</Text>
              <Text className={styles.backText}>{t.back}</Text>
            </View>
            <Text className={styles.title}>{source ? source.names[lang] : ''}</Text>
          </View>
        </View>

        {/*
         * 词卡的排法（2026-12-10 重建）：
         *   图 → 词形 + 发音 → 音标 + 状态 → 分隔线 → 释义 → 例句 → 底部固定的「开始练习」。
         * 改前三处问题：状态挂在释义右边（离词太远、读起来像两个东西）、词条与例句之间没有分隔、
         * 卡片结束后屏幕下半截是死的（不同的词卡片高度不同，主按钮上下乱跳）。
         */}
        <View className={styles.card}>
          {/*
           * 有图才画图。无图（词书里 95/120 个词、以及图源还没落时的全部词）不留空图位、
           * 不放占位假图 —— 卡片直接从词形开始，和"这个词就只有文字"是同一件事，不是坏了。
           * 图文件缺失/加载失败同理：只留一句行内事实，不留一个灰框。
           */}
          {cardWord.image && !cardImgBroken ? (
            <Image
              className={styles.cardImage}
              src={cardWord.image}
              mode='aspectFill'
              lazyLoad
              onError={() => setCardImgBroken(true)}
            />
          ) : null}
          <View className={styles.cardHead}>
            <View className={styles.cardWordRow}>
              <Text className={styles.cardWord}>{cardWord.term}</Text>
              {audioOk ? (
                <View className={styles.speakBtn} onClick={() => speak(cardWord.term)}>
                  <Text className={styles.speakBtnText}>🔊</Text>
                </View>
              ) : null}
            </View>
            <View className={styles.cardMetaRow}>
              {cardWord.phonetic ? <Text className={styles.cardPhonetic}>/{cardWord.phonetic}/</Text> : <View />}
              <Text
                className={classnames(
                  styles.cardState,
                  dueKind === 'due' && styles.cardStateDue,
                  dueKind === 'later' && styles.cardStateLater
                )}
              >
                {dueText}
              </Text>
            </View>
            <View className={styles.cardDivider} />
            <Text className={styles.cardMeaning}>{cardWord.meaning}</Text>
          </View>
          {cardWord.example ? <Text className={styles.cardExample}>{cardWord.example}</Text> : null}
          {cardWord.exampleCn ? <Text className={styles.cardExampleCn}>{cardWord.exampleCn}</Text> : null}
          {cardImgBroken ? <Text className={styles.cardNote}>{t.imgFailed}</Text> : null}
          {ttsError ? <Text className={styles.cardNote}>{ttsError}</Text> : null}
          {canPractice ? (
            <View className={styles.cardActionWrap}>
              <View className={styles.primaryBtn} onClick={() => startPractice(cardWord)}>
                <Text className={styles.primaryBtnText}>{t.start}</Text>
              </View>
            </View>
          ) : (
            <Text className={styles.emptyLine}>{t.noQuestion}</Text>
          )}
        </View>
        {/* 卡片外的一行现状：这个词在哪个单元的进度里（已学 / 总数 · 今天到期）。
            词卡本身只讲一个词，单元进度放这儿，避免又往卡里塞一层。 */}
        {tally.total > 0 ? (
          <Text className={styles.cardFootMeta}>
            {`${t.learned} ${tally.learned} / ${tally.total} · ${t.dueNow} ${tally.due}`}
          </Text>
        ) : null}
      </View>
    );
  }

  /* ---------------- 题目 ---------------- */
  if (!question || !current) {
    return (
      <View className={styles.page}>
        <Text className={styles.emptyLine}>{t.noQuestion}</Text>
        <View className={styles.primaryBtn} onClick={backToList}>
          <Text className={styles.primaryBtnText}>{t.back}</Text>
        </View>
      </View>
    );
  }

  const answerLabel = feedback?.answerLabel || current.word.term;
  const isImageKind = question.kind === 'wordToImage' || question.kind === 'imageToWord';
  const position = Math.min(index + 1, queue.length);
  /*
   * 落盘三态（页面里唯一判定源是 saveFailed / pendingSave.current）：
   *   · 未落定 —— 还没有 feedback：反馈块不渲染，屏上不出现任何计划值；
   *   · 已落定 —— 写入被读回确认：反馈块给「下次复习 + ease」；
   *   · 失败   —— 反馈块换成失败说明 + 重试：两个数字都不出现，不留"默认值"。
   * 写入是同步的（Taro.setStorageSync + 同一 tick 读回比对），没有「正在保存」的渲染窗口，
   * 所以界面不会先按成功显示再改口 —— 计划值只在确认后出现，这是结构而不是自觉。
   */
  const plan = feedback ? planLine(!saveFailed, feedback.state, t.nextDue, lang) : null;
  const errorLine = imgBroken
    ? uiLang === 'en'
      ? 'Prompt image failed to load'
      : '题干图没加载出来'
    : ttsError
      ? uiLang === 'en'
        ? `Audio did not play (${ttsError})`
        : `发音没播出来（${ttsError}）`
      : '';

  return (
    <View className={styles.page}>
      <View className={styles.topBar}>
        <View className={styles.topRow}>
          <View className={styles.backButton} onClick={backToList}>
            <Text className={styles.backIcon}>‹</Text>
            <Text className={styles.backText}>{t.back}</Text>
          </View>
          <Text className={styles.title}>{source ? source.names[lang] : ''}</Text>
          {/* 只有真的有多题（答错后换题型重考一次）才显示题号：平时队列就 1 题，
              恒显示「1/1」是在报一个不存在的进度。 */}
          {queue.length > 1 ? (
            <Text className={styles.position}>
              {position}/{queue.length}
            </Text>
          ) : null}
        </View>
      </View>

      {errorLine ? <Text className={styles.inlineError}>{errorLine}</Text> : null}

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

        {/* 题干图加载失败时整块不画（上面那行已经说了原因），不留一个空灰框 */}
        {question.kind === 'imageToWord' && question.promptImage && !imgBroken ? (
          <View className={styles.promptBox}>
            <Image
              className={styles.promptImage}
              src={question.promptImage}
              mode='aspectFill'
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
                <Text className={styles.speakBtnText}>🔊</Text>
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
                  {question.kind === 'wordToImage' && opt.image ? (
                    <Image className={styles.optionImg} src={opt.image} mode='aspectFill' lazyLoad />
                  ) : null}
                  {question.kind === 'imageToWord' ? <Text className={styles.optionCaption}>{opt.label}</Text> : null}
                  {/* 边框颜色之外再给一枚角标：只靠红绿边框时，色弱用户看到的是两张一样的图 */}
                  {feedback && opt.key === question.answerKey ? (
                    <Text className={classnames(styles.optionMark, styles.optionMarkOk)}>✓</Text>
                  ) : null}
                  {feedback && opt.key === pickedKey && opt.key !== question.answerKey ? (
                    <Text className={classnames(styles.optionMark, styles.optionMarkBad)}>✗</Text>
                  ) : null}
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
                  {feedback && opt.key === question.answerKey ? (
                    <Text className={classnames(styles.optionMarkInline, styles.optionMarkOk)}>✓</Text>
                  ) : null}
                  {feedback && opt.key === pickedKey && opt.key !== question.answerKey ? (
                    <Text className={classnames(styles.optionMarkInline, styles.optionMarkBad)}>✗</Text>
                  ) : null}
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
              confirmType='done'
              disabled={!!feedback}
            />
            {/* 空输入不弹 toast：提示留在输入框下面，直到真的输入了字 */}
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
            {/* 判定行：图标 + 一句结论（改前把 ✓/✗ 直接拼进文字，判定与解释混在同一层字号里） */}
            <View className={styles.feedbackHead}>
              <View
                className={classnames(
                  styles.verdict,
                  feedback.correct ? styles.verdictOk : styles.verdictBad
                )}
              >
                <Text className={styles.verdictIcon}>{feedback.correct ? '✓' : '✗'}</Text>
              </View>
              <Text className={styles.feedbackTitle}>{feedback.correct ? t.correct : t.wrong}</Text>
            </View>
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
            {/* 计划行前一条分隔线：上面是「这道题的结果」，下面是「这个词接下来什么时候再考」 */}
            {plan ? (
              <>
                <View className={styles.feedbackDivider} />
                <Text className={styles.feedbackNext}>{plan}</Text>
              </>
            ) : null}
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
    </View>
  );
}
