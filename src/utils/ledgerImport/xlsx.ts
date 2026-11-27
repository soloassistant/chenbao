/**
 * 最小 xlsx 读取器（2026-11-27）。
 *
 * 为什么自己写、而不是直接用 SheetJS：
 *  · SheetJS 在 GitHub 上**已停更**（README 指向新家 git.sheetjs.com），v0.19+ 许可条款有变化；
 *    锁 0.18.5 虽仍是 Apache-2.0，但体积大（~1MB+）、小程序端还要 polyfill Buffer/stream。
 *  · 我们只需要**读第一张表**（账单明细）⇒ 自写最小读取足够，且零 polyfill。
 *  · 解压用 fflate（MIT，纯 JS，~30KB ESM 浏览器版）——AGENTS.md 只接受 MIT/Apache-2.0/BSD。
 *
 * 参考设计：CSN8079/campus-ledger 的 `web/js/xlsx.js`（MIT）——同样只解
 * `xl/worksheets/sheet1.xml` + `xl/sharedStrings.xml`，够用即可。
 *
 * 支持：共享字符串（t="s"）、内联字符串（t="inlineStr"）、数值/日期序列号（t 缺省）。
 * 不支持：公式重算、样式、多表（只取第一张）、加密文件（会如实抛错）。
 */
import { unzipSync } from 'fflate';

/** Excel 日期序列号 → 'YYYY-MM-DD'（Excel 纪元是 1899-12-30，含 1900 闰年 bug 的修正） */
export function excelSerialToDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial <= 0) return null;
  const days = Math.floor(serial);
  const ms = (days - 25569) * 86400000; // 25569 = 1970-01-01 的 Excel 序列号
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

/** 单元格引用（A1 / B12）→ 列下标（0 基） */
export function columnIndexFromRef(ref: string): number {
  const m = String(ref || '').match(/^([A-Z]+)/i);
  if (!m) return -1;
  let n = 0;
  const letters = m[1].toUpperCase();
  for (let i = 0; i < letters.length; i++) {
    n = n * 26 + (letters.charCodeAt(i) - 64);
  }
  return n - 1;
}

/** 解 XML 实体（账单里常见的 &amp; &lt; &gt; &quot;） */
function decodeXmlText(s: string): string {
  return String(s || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, '&');
}

/**
 * 读 xlsx 的第一张表 ⇒ 二维字符串数组（每行长度对齐到最大列数）。
 * @param bytes xlsx 文件字节（zip 容器）
 */
export function parseXlsxRows(bytes: Uint8Array): string[][] {
  const files = unzipSync(bytes);
  const read = (name: string): string => {
    const f = files[name] || files[name.replace(/^\//, '')];
    if (!f) return '';
    return new TextDecoder('utf-8').decode(f);
  };
  const sheetName = Object.keys(files).find((k) => /^xl\/worksheets\/sheet1\.xml$/.test(k)) || 'xl/worksheets/sheet1.xml';
  const sheetXml = read(sheetName);
  if (!sheetXml) throw new Error('xlsx 里找不到第一张表（xl/worksheets/sheet1.xml）');

  // 共享字符串表
  const shared: string[] = [];
  const sharedXml = read('xl/sharedStrings.xml');
  if (sharedXml) {
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m: RegExpExecArray | null;
    while ((m = siRe.exec(sharedXml))) {
      const texts: string[] = [];
      const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let tm: RegExpExecArray | null;
      while ((tm = tRe.exec(m[1]))) texts.push(decodeXmlText(tm[1]));
      shared.push(texts.join(''));
    }
  }

  // 行 → 单元格
  const rows: string[][] = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(sheetXml))) {
    const cells: string[] = [];
    const cellRe = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(rm[2]))) {
      const attrs = cm[1] || '';
      const body = cm[2] || '';
      const ref = (attrs.match(/r="([A-Z]+\d+)"/i) || [])[1] || '';
      const type = (attrs.match(/t="([^"]+)"/i) || [])[1] || '';
      const idx = ref ? columnIndexFromRef(ref) : cells.length;
      let value = '';
      if (type === 's') {
        const v = (body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/) || [])[1] || '';
        value = shared[Number(v)] ?? '';
      } else if (type === 'inlineStr') {
        const texts: string[] = [];
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm: RegExpExecArray | null;
        while ((tm = tRe.exec(body))) texts.push(decodeXmlText(tm[1]));
        value = texts.join('');
      } else {
        value = decodeXmlText((body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/) || [])[1] || '');
      }
      while (cells.length < idx) cells.push('');
      cells[idx] = value;
    }
    rows.push(cells);
  }
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  return rows.map((r) => {
    const copy = r.slice();
    while (copy.length < width) copy.push('');
    return copy;
  });
}

/** 是不是 zip/xlsx 容器（PK 头） */
export function isZipContainer(bytes: Uint8Array): boolean {
  return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}
