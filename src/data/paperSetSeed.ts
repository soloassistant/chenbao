/**
 * 内置真题套卷（2026-12-10）。
 * 数据由 `paperSetSeed.json` 承载：3 套解答题（23 题）+ 1 套客观题（12 题），
 * 每题都带 pageRef、来源 URL 与 sha256，便于逐题核对。
 */
import raw from './paperSetSeed.json';
import type { PaperSet } from '../types/paperSet';

const doc = raw as unknown as { version: number; papers: PaperSet[] };

export const PAPER_SET_SEED_VERSION = doc.version;
export const PAPER_SET_SEED: PaperSet[] = doc.papers;
