/**
 * 词书正文的按需加载（2026-12-10）。
 *
 * 为什么不 import：六本词书合计 5 MB 左右（28k 词），打进主包会让启动包炸掉，
 * 微信小程序主包还有 2 MB 硬上限。所以正文放 `assets/wordbooks/*.json`，
 * 由 config/index.ts 的 copy 拷进产物，**选中哪本才请求哪本**。
 *
 * 端差异（如实写清楚，别假装都一样）：
 *   · H5：Taro.request 走 XHR，同源相对路径，能直接拉到；
 *   · 微信小程序：包内 JSON 不能用 request 读（要域名白名单），本期**未接分包**，
 *     会走到 catch ⇒ 页面提示「小程序端完整词书待接分包」，同时闭环 24 词仍可用
 *     （那 24 词是打包进去的，不走本文件）。
 */
import Taro from '@tarojs/taro';
import type { WordBookMeta, WordRow } from '@/data/wordbookCatalog';
import { imageOf } from '@/data/wordImages';
import type { QuizWord } from './wordQuiz';

export interface BookWord extends QuizWord {
  unit: number;
  exampleCn?: string;
  exampleSrc?: string;
  attribution?: string;
}

export interface LoadedBook extends WordBookMeta {
  words: BookWord[];
}

const cache = new Map<string, LoadedBook>();

/** 词条数组 → 题型用的词对象（id 用 w:term，跨词书共享 SRS） */
export function rowToWord(row: WordRow): BookWord {
  const [term, phonetic, pos, meaning, example, exampleCn, exampleSrc, unit, attribution] = row;
  return {
    id: `w:${term}`,
    term,
    phonetic,
    pos,
    meaning,
    example,
    exampleCn: exampleCn || undefined,
    exampleSrc,
    attribution: attribution || undefined,
    unit,
    image: imageOf(term)
  };
}

export async function loadWordBook(meta: WordBookMeta): Promise<LoadedBook> {
  const hit = cache.get(meta.id);
  if (hit) return hit;
  const res = await Taro.request({
    url: `assets/wordbooks/${meta.id}.json`,
    method: 'GET',
    dataType: 'json',
    timeout: 15000
  });
  const data = res.data as { words?: WordRow[] } | string;
  const rows = typeof data === 'string' ? JSON.parse(data).words : data?.words;
  if (res.statusCode !== 200 || !Array.isArray(rows)) {
    throw new Error(`wordbook ${meta.id} unavailable (status ${res.statusCode})`);
  }
  const book: LoadedBook = { ...meta, words: rows.map(rowToWord) };
  cache.set(meta.id, book);
  return book;
}

/** 某本词书的某一单元（unit 从 1 开始） */
export function unitWords(book: LoadedBook, unit: number): BookWord[] {
  return book.words.filter((w) => w.unit === unit);
}
