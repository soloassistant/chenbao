#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
构建「百词斩式」词书数据（2026-12-10）。

输入（均不入库，放在 .tmp-worddata/，见 docs 里的下载命令）：
  · ECDICT-master/ecdict.csv   —— 开源英汉词典（MIT，skywind3000/ECDICT）
  · cmn-eng.txt                —— Tatoeba 中英句对（CC-BY 2.0 FR，32k 条）
  · eng_sentences.tsv.bz2      —— Tatoeba 英语单语语料（CC-BY 2.0 FR）

输出：
  · src/assets/wordbooks/<book>.json   词书正文（运行期按需 fetch，不进主包）
  · src/data/wordbookCatalog.ts        词书清单（小，直接打包）
  · docs/wordbooks/audit.json   可核查的统计 + 20 词抽查

口径（写进文档，别悄悄改）：
  · 只保留**单词**（不含词组/缩写），且必须有音标、有中文释义。
  · 考试标签直接取 ECDICT 的 tag 列（cet4/cet6/ky/ielts/toefl）——
    这是公开整理的考试标签，不是任何商业词书。
  · 「核心高频」= 按 ECDICT frq 词频取前 3000（剔除功能词），不是官方大纲。
  · 例句优先 Tatoeba 中英句对（带中文），其次 Tatoeba 英语单语（无中文），
    再没有才用自造模板句（标注 generated，绝不抄词典例句）。
  · 单元按词频排序后每 40 词一组（每天一组，落在 30–50 区间）。
"""
import bz2
import csv
import json
import os
import random
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
DATA = os.path.join(ROOT, '.tmp-worddata')
ECDICT = os.path.join(DATA, 'ECDICT-master', 'ecdict.csv')
PAIRS = os.path.join(DATA, 'cmn-eng.txt')
ENGLISH = os.path.join(DATA, 'eng_sentences.tsv.bz2')
OUT_JSON = os.path.join(ROOT, 'src', 'assets', 'wordbooks')
OUT_CATALOG = os.path.join(ROOT, 'src', 'data', 'wordbookCatalog.ts')
OUT_AUDIT = os.path.join(ROOT, 'docs', 'wordbooks', 'audit.json')

UNIT_SIZE = 40
WORD_RE = re.compile(r"^[a-z][a-z'-]{1,19}$")
CJK_RE = re.compile(r'[\u4e00-\u9fff]')
# 繁体字标记：Tatoeba 的译文简繁混杂，同分时优先选不含这些字的（界面是简体）
TRAD_CHARS = set('說們這來時會對開關麼樣為國學後裡點還發現過實間題讓覺聽買賣錢飯館機廠灣萬與專業車長門問東麗幾頭兒兩內無邊進遠選錯鐵銀鐘隻雙難應該準備記認識語話讀寫書筆紙張')
# 功能词不进「核心高频」：背 the/of/and 没有意义
STOPWORDS = set("""
a an the and or but if because so as of to in on at by for with from into onto over under
about above below between among through during before after since until while than then
this that these those there here where when who whom whose which what how why
i you he she it we they me him her us them my your his its our their mine yours
is am are was were be been being have has had do does did will would shall should can could
may might must not no nor yes very too also just only even still yet again ever
one two three first second next last other another such same own more most much many few
""".split())

POS_ZH = [
    ('vt', 'vt.'), ('vi', 'vi.'), ('v', 'v.'), ('n', 'n.'), ('adj', 'adj.'),
    ('adv', 'adv.'), ('prep', 'prep.'), ('conj', 'conj.'), ('pron', 'pron.'),
    ('num', 'num.'), ('art', 'art.'), ('int', 'int.'), ('aux', 'aux.'),
]


def norm_phonetic(s: str) -> str:
    """ECDICT 里混用了西里尔字母 ә/ɡ 等，统一成 IPA 常用字符。"""
    if not s:
        return ''
    s = s.strip()
    s = s.replace('ә', 'ə').replace('ɑ', 'ɑ').replace('ɡ', 'ɡ')
    s = s.replace('/', '').replace('[', '').replace(']', '')
    return s.strip()


def parse_translation(raw: str):
    """'vt. 放弃, 抛弃\\nn. 放任' → (['vt. 放弃；抛弃', 'n. 放任'], 'vt')

    ⚠️ ECDICT 的 translation 列里换行是**字面量 \\n 两个字符**（不是真换行），
    不先替换就会整条挤成一行，还会把 [计]/[网络] 这类领域注解放进释义里。
    """
    raw = (raw or '').replace('\\n', '\n').replace('\\r', '')
    lines = [ln.strip() for ln in raw.split('\n') if ln.strip()]
    out, pos = [], ''
    for ln in lines:
        if ln.startswith('[') or ln.startswith('【'):
            continue
        m = re.match(r'^([a-zA-Z]{1,5})\.\s*(.+)$', ln)
        if m:
            p, body = m.group(1).lower(), m.group(2)
            if not pos:
                pos = p if p in ('vt', 'vi', 'v', 'n', 'adj', 'adv') else p
            body = re.sub(r'\s+', ' ', body).replace(', ', '；').replace(',', '；')
            out.append(f'{p}. {body}')
        else:
            body = re.sub(r'\s+', ' ', ln).replace(', ', '；').replace(',', '；')
            out.append(body)
    # 最多 3 条，够用为止（百词斩卡片也是先给主释义）
    return out[:3], pos


def load_ecdict():
    words = {}
    with open(ECDICT, 'r', encoding='utf-8', newline='') as f:
        for row in csv.DictReader(f):
            w = (row['word'] or '').strip().lower()
            if not WORD_RE.match(w):
                continue
            # 缩写（don't / I'm / o'clock）不适合做拼写题，也不适合当词条
            if "'" in w:
                continue
            trans, pos = parse_translation(row['translation'])
            if not trans or not CJK_RE.search(' '.join(trans)):
                continue
            ph = norm_phonetic(row['phonetic'])
            if not ph:
                continue
            tags = set((row['tag'] or '').split())
            try:
                frq = int(row['frq'] or 0)
                bnc = int(row['bnc'] or 0)
            except ValueError:
                frq = bnc = 0
            # 卡片上只放得下两三行：释义超过 72 字就截断（完整释义在 ECDICT 原表里）
            def_text = '；'.join(trans)
            if len(def_text) > 72:
                def_text = def_text[:70] + '…'
            words[w] = {
                'w': w, 'ph': ph, 'pos': (pos + '.') if pos else '', 'def': def_text,
                'tags': tags, 'frq': frq, 'bnc': bnc,
                'collins': row['collins'] or '', 'oxford': row['oxford'] or '',
            }
    return words


def load_pairs():
    """Tatoeba 中英句对：word → [(en, zh, attribution)]，每词最多留 8 条候选。"""
    idx = {}
    if not os.path.exists(PAIRS):
        print('! 缺少 cmn-eng.txt，跳句中英对照')
        return idx
    with open(PAIRS, 'r', encoding='utf-8') as f:
        for line in f:
            parts = line.rstrip('\n').split('\t')
            if len(parts) < 2:
                continue
            en, zh = parts[0].strip(), parts[1].strip()
            attr = ','.join(re.findall(r'#(\d+)', parts[2] if len(parts) > 2 else ''))
            if not en or not zh:
                continue
            tokens = re.findall(r"[A-Za-z][A-Za-z'-]*", en.lower())
            if not 3 <= len(tokens) <= 14:
                continue
            for tok in set(tokens):
                bucket = idx.setdefault(tok, [])
                if len(bucket) < 8:
                    bucket.append((en, zh, attr))
    return idx


def load_english():
    """Tatoeba 英语单语：word → 最佳候选句（每词只留 1 条，控制内存）。"""
    idx = {}
    if not os.path.exists(ENGLISH):
        print('! 缺少 eng_sentences.tsv.bz2，跳过单语句子')
        return idx
    n = 0
    with bz2.open(ENGLISH, 'rt', encoding='utf-8') as f:
        for line in f:
            n += 1
            parts = line.rstrip('\n').split('\t')
            if len(parts) < 3:
                continue
            sid = parts[0].strip()
            sent = parts[2].strip()
            if not sent or len(sent) > 90:
                continue
            tokens = re.findall(r"[A-Za-z][A-Za-z'-]*", sent.lower())
            if not 4 <= len(tokens) <= 12:
                continue
            if not sent[0].isupper() or sent[-1] not in '.?!':
                continue
            if re.search(r'\d', sent) or 'http' in sent.lower():
                continue
            for tok in set(tokens):
                if tok in idx:
                    continue
                idx[tok] = (sent, sid)
    print(f'  英语句子 {n} 行，命中候选 {len(idx)} 词')
    return idx


def trad_score(zh: str) -> int:
    """译文里的繁体字个数（0 = 看着是简体）。只用于排序，不修改原文。"""
    return sum(1 for ch in (zh or '') if ch in TRAD_CHARS)


def pick_example(word, pairs, english):
    """返回 (例句, 例句中文, 来源)。来源：tatoeba-pair / tatoeba-en / generated"""
    cands = pairs.get(word, [])
    if cands:
        # 优先简体译文 → 短句 → 不用第一人称开头的句子
        best = sorted(cands, key=lambda c: (trad_score(c[1]) > 0, len(c[0]), 'I ' in c[0]))[0]
        return best[0], best[1], 'tatoeba-pair', best[2]
    hit = english.get(word)
    if hit:
        return hit[0], '', 'tatoeba-en', hit[1]
    return make_sentence(word), '', 'generated', ''


def make_sentence(word):
    """兜底自造句：只做最小可用的陈述句，明确标注 generated（不是词典例句）。"""
    return f'She wrote the word "{word}" on the board.'


def build_books(words, pairs, english):
    tag_books = [
        # (bookId, 名称, 英文名, 主标签, 说明, 并集标签)
        #
        # ★ 四级为什么要并上 gk：ECDICT 的 tag 列是**多份公开词表聚合**的结果，
        #   口径不统一 —— "umbrella/coffee/bridge" 这类高中就学过的词只有 zk/gk 标签，
        #   没有 cet4（实测 3,837 条里缺一大批基础词）。四级考试本身是"高中 + 四级新增"，
        #   所以四级册 = cet4 ∪ gk，否则用户打开四级词书找不到 coffee，会认为数据坏了。
        #   六级/考研/雅思/托福的标签本身已包含低阶词（cet6 与 cet4 重叠 3,444），不再并集。
        ('cet4', '四级核心', 'CET-4', 'cet4', '四级：CET-4 新增词 + 高中基础词（ECDICT tag=cet4 ∪ gk）', 'gk'),
        ('cet6', '六级核心', 'CET-6', 'cet6', '六级：ECDICT tag=cet6（已含四级重叠词）', None),
        ('ky', '考研核心', 'Postgraduate', 'ky', '考研：ECDICT tag=ky（考研英语大纲口径）', None),
        ('ielts', '雅思核心', 'IELTS', 'ielts', '雅思：ECDICT tag=ielts（雅思无官方词表，此标签为公开整理口径）', None),
        ('toefl', '托福核心', 'TOEFL', 'toefl', '托福：ECDICT tag=toefl（托福无官方词表，此标签为公开整理口径）', None),
    ]
    books = []
    for bid, name, name_en, tag, desc, extra in tag_books:
        picked = [w for w in words.values() if w['w'] not in STOPWORDS and (tag in w['tags'] or (extra and extra in w['tags']))]
        books.append((bid, name, name_en, desc, picked, tag if not extra else f'{tag}+{extra}'))

    core = [w for w in words.values() if w['w'] not in STOPWORDS and w['frq'] > 0]
    core.sort(key=lambda w: w['frq'])
    books.append(('core', '核心高频', 'Core 3000', '按 ECDICT 词频取前 3000（剔除功能词）', core[:3000], 'frq-top3000'))
    return books


def finalize(book_id, picked, pairs, english):
    # 排序：有词频的按词频（越小越常见），无词频的按字母
    picked = sorted(picked, key=lambda w: (w['frq'] == 0, w['frq'] or 10 ** 9, w['w']))
    rows, stat = [], {'phonetic': 0, 'meaning': 0, 'example': 0, 'exampleCn': 0,
                      'generated': 0, 'pair': 0, 'en': 0}
    for i, w in enumerate(picked):
        ex, ex_cn, src, attr = pick_example(w['w'], pairs, english)
        unit = i // UNIT_SIZE + 1
        rows.append([w['w'], w['ph'], w['pos'], w['def'], ex, ex_cn, src, unit, attr])
        stat['phonetic'] += 1 if w['ph'] else 0
        stat['meaning'] += 1 if w['def'] else 0
        stat['example'] += 1 if ex else 0
        stat['exampleCn'] += 1 if ex_cn else 0
        stat[{'tatoeba-pair': 'pair', 'tatoeba-en': 'en', 'generated': 'generated'}[src]] += 1
    return rows, stat


def main():
    if not os.path.exists(ECDICT):
        print('缺少 ECDICT 数据：', ECDICT)
        sys.exit(2)
    os.makedirs(OUT_JSON, exist_ok=True)
    os.makedirs(os.path.dirname(OUT_AUDIT), exist_ok=True)
    print('读取 ECDICT ...')
    words = load_ecdict()
    print('  合格单词', len(words))
    print('读取 Tatoeba 中英句对 ...')
    pairs = load_pairs()
    print('读取 Tatoeba 英语语料 ...')
    english = load_english()

    catalog = []
    audit = {'generatedAt': '2026-12-10', 'sources': [], 'books': []}
    for bid, name, name_en, desc, picked, tag in build_books(words, pairs, english):
        rows, stat = finalize(bid, picked, pairs, english)
        units = (len(rows) + UNIT_SIZE - 1) // UNIT_SIZE
        payload = {
            'id': bid, 'name': name, 'nameEn': name_en, 'desc': desc,
            'unitSize': UNIT_SIZE, 'total': len(rows), 'units': units,
            'words': rows,
        }
        with open(os.path.join(OUT_JSON, f'{bid}.json'), 'w', encoding='utf-8') as f:
            json.dump(payload, f, ensure_ascii=False, separators=(',', ':'))
        size = os.path.getsize(os.path.join(OUT_JSON, f'{bid}.json'))
        catalog.append({
            'id': bid, 'name': name, 'nameEn': name_en, 'desc': desc,
            'total': len(rows), 'unitSize': UNIT_SIZE, 'units': units, 'bytes': size,
            'tag': tag,
        })
        audit['books'].append({'id': bid, 'name': name, 'total': len(rows), 'units': units,
                               'unitSize': UNIT_SIZE, 'bytes': size, 'fields': stat, 'tag': tag})
        print(f'  {bid}: {len(rows)} 词 / {units} 单元 / {size/1024:.0f} KB')

    # 20 词抽查：从「六级」抽（词量最大、来源最杂）
    rnd = random.Random(20261210)
    sample_book = next(b for b in audit['books'] if b['id'] == 'cet6')
    rows = json.load(open(os.path.join(OUT_JSON, 'cet6.json'), encoding='utf-8'))['words']
    picks = rnd.sample(rows, 20)
    audit['spotCheck'] = {
        'book': 'cet6', 'count': 20, 'unitSize': UNIT_SIZE,
        'items': [{'word': r[0], 'phonetic': r[1], 'pos': r[2], 'meaning': r[3],
                   'example': r[4], 'exampleCn': r[5], 'src': r[6], 'unit': r[7],
                   'complete': bool(r[0] and r[1] and r[3] and r[4])} for r in picks],
    }
    audit['spotCheck']['allComplete'] = all(i['complete'] for i in audit['spotCheck']['items'])
    audit['sources'] = [
        {'name': 'ECDICT', 'url': 'https://github.com/skywind3000/ECDICT',
         'license': 'MIT', 'used': '音标 / 词性 / 中文释义 / 词频 / 考试标签'},
        {'name': 'Tatoeba (中英句对 cmn-eng)', 'url': 'https://www.manythings.org/anki/',
         'license': 'CC-BY 2.0 FR（每条附 tatoeba.org 句号）', 'used': '带中文的例句'},
        {'name': 'Tatoeba (英语单语)', 'url': 'https://downloads.tatoeba.org/exports/',
         'license': 'CC-BY 2.0 FR', 'used': '无中文的英文例句'},
    ]
    with open(OUT_AUDIT, 'w', encoding='utf-8') as f:
        json.dump(audit, f, ensure_ascii=False, indent=2)

    total_bytes = sum(c['bytes'] for c in catalog)
    ts = [
        '/**',
        ' * 词书清单（由 .tools/build-wordbooks.py 生成，勿手改）。',
        ' * 词书正文在 src/assets/wordbooks/*.json，按需 fetch，不进主包。',
        f' * 生成日期 2026-12-10；词源 ECDICT(MIT) + Tatoeba(CC-BY 2.0 FR)。',
        f' * 合计 {sum(c["total"] for c in catalog)} 词 / {total_bytes/1024/1024:.1f} MB。',
        ' */',
        'export interface WordBookMeta {',
        '  id: string;',
        '  name: string;',
        '  nameEn: string;',
        '  desc: string;',
        '  total: number;',
        '  unitSize: number;',
        '  units: number;',
        '  bytes: number;',
        '  tag: string;',
        '}',
        '',
        'export const WORD_BOOKS: WordBookMeta[] = ' + json.dumps(catalog, ensure_ascii=False, indent=2) + ';',
        '',
        '/** 词书正文字段顺序（与 json 里的数组一一对应，改顺序必须同步构建脚本） */',
        'export type WordRow = [',
        '  term: string, phonetic: string, pos: string, meaning: string,',
        '  example: string, exampleCn: string, exampleSrc: string, unit: number,',
        '  attribution: string',
        '];',
        '',
    ]
    with open(OUT_CATALOG, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(ts))
    print(f'清单 → {OUT_CATALOG}')
    print(f'审计 → {OUT_AUDIT}')
    print(f'合计 {sum(c["total"] for c in catalog)} 词，{total_bytes/1024/1024:.1f} MB')


if __name__ == '__main__':
    main()
