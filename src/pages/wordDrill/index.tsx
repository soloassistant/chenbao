import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Image, Input, ScrollView } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { DRILL_PACK, DRILL_PACK_ID } from '@/data/wordDrillPack';
import { WORD_BOOKS, type WordBookMeta } from '@/data/wordbookCatalog';
import { imageOf } from '@/data/wordImages';
import {
  assignKinds,
  buildQuestion,
  checkSpelling,
  spellHint,
  KIND_CYCLE,
  type QuizKind,
  type QuizQuestion,
  type QuizWord
} from '@/utils/wordQuiz';
import { buildSession, finishRound, getAllSm2, getRound, gradeDrill } from '@/utils/wordDrillStore';
import { dueLabel, isMastered, type Sm2Quality, type Sm2State } from '@/utils/sm2';
import { loadWordBook, unitWords, type LoadedBook } from '@/utils/wordBooksLoader';
import { isTtsLangSupported, startSpeak, stopSpeak } from '@/utils/tts';
import { useLanguageStore } from '@/store/language';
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
    audioOff: '当前端不支持语音合成，听音题已自动跳过',
    spellPlaceholder: '在这里输入单词',
    empty: '这个单元暂时没有词',
    listTitle: '词书库'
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
    audioOff: 'Speech synthesis unavailable: listening questions skipped',
    spellPlaceholder: 'Type the word',
    empty: 'No words in this unit',
    listTitle: 'Word books'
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
  due: string;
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
  const [roundLabel, setRoundLabel] = useState('');

  const [pool, setPool] = useState<QuizWord[]>(DRILL_WORDS);
  const [book, setBook] = useState<LoadedBook | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [openBookId, setOpenBookId] = useState<string | null>(null);
  /** 词书库的进度快照（一次读存储，避免 172 个单元各读一遍） */
  const [srsSnapshot, setSrsSnapshot] = useState<Record<string, Sm2State>>({});

  const startedAt = useRef<number>(Date.now());
  const audioOk = useMemo(() => audioSupported(), []);
  const [audioWarned, setAudioWarned] = useState(false);

  const speak = useCallback(
    (text: string) => {
      if (!audioOk) return;
      try {
        stopSpeak();
        startSpeak([text], { onError: (msg) => Taro.showToast({ title: msg, icon: 'none' }) }, { lang: 'en-US', rate: 0.9, scene: 'learning' });
      } catch (err) {
        console.warn('[wordDrill] speak failed', err);
      }
    },
    [audioOk]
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
      setRoundLabel(`${s.reviewWords.length} 复习 · ${s.newWords.length} 新词`);
      startedAt.current = Date.now();
      if (!audioOk) setAudioWarned(true);
    },
    [audioOk]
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
    if (!question || question.kind !== 'listen' || feedback) return;
    speak(question.speakText || question.term);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [question?.wordId, question?.kind, index]);

  const total = queue.length;
  const percent = total ? Math.round((index / total) * 100) : 0;

  const commitAnswer = useCallback(
    (correct: boolean, quality: Sm2Quality, answerLabel: string) => {
      if (!current) return;
      const { state } = gradeDrill(current.word.id, correct ? quality : 2);
      setFeedback({
        correct,
        answerLabel,
        example: current.word.example || '',
        exampleCn: current.word.exampleCn,
        state
      });
      setResults((prev) => [
        ...prev.filter((r) => r.wordId !== current.word.id),
        { wordId: current.word.id, term: current.word.term, correct, due: dueLabel(state, uiLang === 'en' ? 'en' : 'zh') }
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
    },
    [current, index, uiLang]
  );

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
      Taro.showToast({ title: t.spellPlaceholder, icon: 'none' });
      return;
    }
    const correct = checkSpelling(text, current.word.term);
    commitAnswer(correct, correct ? (hintUsed ? 3 : 5) : 2, current.word.term);
  };

  const goNext = () => {
    if (!feedback) return;
    setFeedback(null);
    setPickedKey('');
    setInput('');
    setHintUsed(false);
    startedAt.current = Date.now();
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
    if (book && book.id === meta.id) return;
    setLoadingId(meta.id);
    try {
      const loaded = await loadWordBook(meta);
      setBook(loaded);
    } catch (err) {
      console.warn('[wordDrill] load book failed', err);
      Taro.showToast({ title: t.loadFail, icon: 'none' });
    } finally {
      setLoadingId(null);
    }
  };

  const startUnit = (unit: number) => {
    if (!book) return;
    const words = unitWords(book, unit);
    if (!words.length) {
      Taro.showToast({ title: t.empty, icon: 'none' });
      return;
    }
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

  const correctCount = results.filter((r) => r.correct).length;
  const wrongCount = results.length - correctCount;
  const accuracy = results.length ? Math.round((correctCount / results.length) * 100) : 0;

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
              {openBookId === b.id && opened ? (
                <>
                  <Text className={styles.bookHint}>
                    {t.learned} {learnedOf(opened.words.map((w) => w.id))}/{opened.total} · {masteredOf(opened.words.map((w) => w.id))} 已掌握
                  </Text>
                  <View className={styles.unitGrid}>
                    {Array.from({ length: opened.units }, (_, i) => i + 1).map((u) => {
                      const ids = opened.words.filter((w) => w.unit === u).map((w) => w.id);
                      const learned = learnedOf(ids);
                      return (
                        <View
                          key={u}
                          className={classnames(styles.unitCell, ids.length > 0 && learned >= ids.length && styles.unitCellDone)}
                          onClick={(e) => {
                            e.stopPropagation?.();
                            startUnit(u);
                          }}
                        >
                          <Text className={styles.unitNum}>{u}</Text>
                          <Text className={styles.unitMeta}>
                            {learned}/{ids.length}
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
        </View>
        <View className={styles.section}>
          <Text className={styles.sectionTitle}>{t.reviewQueue}</Text>
          {results.map((r) => (
            <View key={r.wordId} className={styles.resultRow}>
              <Text className={classnames(styles.resultMark, r.correct ? styles.markOk : styles.markBad)}>{r.correct ? '✓' : '✗'}</Text>
              <Text className={styles.resultTerm}>{r.term}</Text>
              <Text className={styles.resultDue}>{r.due}</Text>
            </View>
          ))}
        </View>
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
  if (!current || !question) {
    return (
      <View className={styles.page}>
        <View className={styles.card}>
          <Text className={styles.summaryTitle}>{t.empty}</Text>
          <View className={styles.primaryBtn} onClick={() => setView('books')}>
            <Text className={styles.primaryBtnText}>{t.books}</Text>
          </View>
        </View>
      </View>
    );
  }

  const answerLabel = feedback?.answerLabel || current.word.term;
  const isImageKind = question.kind === 'wordToImage' || question.kind === 'imageToWord';

  return (
    <View className={styles.page}>
      <View className={styles.topBar}>
        <View className={styles.topRow}>
          <View className={styles.backButton} onClick={goBack}>
            <Text className={styles.backIcon}>‹</Text>
            <Text className={styles.backText}>{t.back}</Text>
          </View>
          <Text className={styles.title}>{sessionTitle}</Text>
          <View className={styles.progressWrap}>
            <View className={styles.progressTrack}>
              <View className={styles.progressFill} style={{ width: `${percent}%` }} />
            </View>
            <Text className={styles.progressText}>
              {Math.min(index + 1, total)}/{total}
            </Text>
          </View>
        </View>
        {roundLabel ? <Text className={styles.roundLabel}>{roundLabel}</Text> : null}
        {audioWarned ? <Text className={styles.audioWarn}>{t.audioOff}</Text> : null}
      </View>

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
            <Image className={styles.promptImage} src={question.promptImage} mode="aspectFill" lazyLoad />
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
            <Text className={styles.promptHint}>{t.listen}</Text>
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
              onInput={(e) => setInput(e.detail.value)}
              onConfirm={onSubmitSpell}
              confirmType="done"
              disabled={!!feedback}
            />
            {hintUsed && !feedback ? <Text className={styles.spellHintText}>{spellHint(current.word.term)}</Text> : null}
            <View className={styles.spellActions}>
              <View className={styles.hintBtn} onClick={() => !feedback && setHintUsed(true)}>
                <Text className={styles.hintBtnText}>{t.hint}</Text>
              </View>
              <View className={styles.primaryBtn} onClick={feedback ? goNext : onSubmitSpell}>
                <Text className={styles.primaryBtnText}>{feedback ? t.next : t.submit}</Text>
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
            <Text className={styles.feedbackNext}>
              {t.nextDue}：{dueLabel(feedback.state, uiLang === 'en' ? 'en' : 'zh')} · ease {feedback.state.ef.toFixed(2)}
            </Text>
            {question.kind !== 'spell' ? (
              <View className={styles.primaryBtn} onClick={goNext}>
                <Text className={styles.primaryBtnText}>{t.next}</Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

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
}
