/**
 * 词书清单（由 .tools/build-wordbooks.py 生成，勿手改）。
 * 词书正文在 src/assets/wordbooks/*.json，按需 fetch，不进主包。
 * 生成日期 2026-12-10；词源 ECDICT(MIT) + Tatoeba(CC-BY 2.0 FR)。
 * 合计 29942 词 / 4.9 MB。
 */
export interface WordBookMeta {
  id: string;
  name: string;
  nameEn: string;
  desc: string;
  total: number;
  unitSize: number;
  units: number;
  bytes: number;
  tag: string;
}

export const WORD_BOOKS: WordBookMeta[] = [
  {
    "id": "cet4",
    "name": "四级核心",
    "nameEn": "CET-4",
    "desc": "四级：CET-4 新增词 + 高中基础词（ECDICT tag=cet4 ∪ gk）",
    "total": 5163,
    "unitSize": 40,
    "units": 130,
    "bytes": 906828,
    "tag": "cet4+gk"
  },
  {
    "id": "cet6",
    "name": "六级核心",
    "nameEn": "CET-6",
    "desc": "六级：ECDICT tag=cet6（已含四级重叠词）",
    "total": 5377,
    "unitSize": 40,
    "units": 135,
    "bytes": 926999,
    "tag": "cet6"
  },
  {
    "id": "ky",
    "name": "考研核心",
    "nameEn": "Postgraduate",
    "desc": "考研：ECDICT tag=ky（考研英语大纲口径）",
    "total": 4789,
    "unitSize": 40,
    "units": 120,
    "bytes": 837696,
    "tag": "ky"
  },
  {
    "id": "ielts",
    "name": "雅思核心",
    "nameEn": "IELTS",
    "desc": "雅思：ECDICT tag=ielts（雅思无官方词表，此标签为公开整理口径）",
    "total": 4777,
    "unitSize": 40,
    "units": 120,
    "bytes": 826089,
    "tag": "ielts"
  },
  {
    "id": "toefl",
    "name": "托福核心",
    "nameEn": "TOEFL",
    "desc": "托福：ECDICT tag=toefl（托福无官方词表，此标签为公开整理口径）",
    "total": 6836,
    "unitSize": 40,
    "units": 171,
    "bytes": 1125367,
    "tag": "toefl"
  },
  {
    "id": "core",
    "name": "核心高频",
    "nameEn": "Core 3000",
    "desc": "按 ECDICT 词频取前 3000（剔除功能词）",
    "total": 3000,
    "unitSize": 40,
    "units": 75,
    "bytes": 549261,
    "tag": "frq-top3000"
  }
];

/** 词书正文字段顺序（与 json 里的数组一一对应，改顺序必须同步构建脚本） */
export type WordRow = [
  term: string, phonetic: string, pos: string, meaning: string,
  example: string, exampleCn: string, exampleSrc: string, unit: number,
  attribution: string
];
