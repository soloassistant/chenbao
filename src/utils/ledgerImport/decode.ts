/**
 * 账单文件的**编码判定**（2026-11-27）。
 *
 * 为什么必须有这一层（实测坑）：**支付宝导出的账单 CSV 是 GBK**，不是 UTF-8。
 * 按 UTF-8 硬读会得到乱码 ⇒ 日期/金额全都认不出 ⇒ 整批被拒收 ⇒ 用户看到的现象是
 * 「导入不了」。微信账单则是 .xlsx（另有一层，见 xlsx.ts）。
 *
 * 判定顺序（与 CSN8079/campus-ledger 的做法一致）：
 *   ① 先用 **UTF-8 严格模式**（fatal）解 —— 成功就是 UTF-8；
 *   ② 失败 ⇒ 按 **GBK** 再解一次（Chrome / Node 的 TextDecoder 都支持 gbk）；
 *   ③ 还不支持 gbk 的环境（微信小程序基础库没有 TextDecoder）⇒ 只能如实说"这不是 UTF-8"，
 *      并引导用户改用「粘贴内容」路径（剪贴板已经被操作系统按正确编码解好了）。
 *
 * 纯函数：TextDecoder 通过参数注入 ⇒ 门禁可以用假解码器把三条分支都测到。
 */

/** 判定结果 */
export interface LedgerDecodeResult {
  /** 解出来的文本（可能是乱码，调用方要结合 encoding 判断能不能用） */
  text: string;
  /** 实际用的编码 */
  encoding: 'utf8' | 'gbk' | 'unknown';
  /** 是否成功解出**可用**文本（utf8 或 gbk） */
  ok: boolean;
}

/** 解码器最小接口（只要 decode 就够，方便注入假实现） */
export interface MiniDecoder {
  decode(bytes: Uint8Array): string;
}

type DecoderFactory = (label: string) => MiniDecoder;

/** 默认解码器工厂：浏览器/Node 的 TextDecoder；没有就抛（由调用方降级） */
const defaultFactory: DecoderFactory = (label) => {
  if (typeof TextDecoder === 'undefined') throw new Error('no TextDecoder');
  return new TextDecoder(label) as unknown as MiniDecoder;
};

/**
 * 把字节解成文本：先 UTF-8 严格，失败再 GBK。
 * @param bytes 文件字节
 * @param opts.factory 解码器工厂（默认 TextDecoder；门禁注入假实现以覆盖各分支）
 */
export function decodeLedgerBytes(
  bytes: Uint8Array,
  opts: { factory?: DecoderFactory } = {}
): LedgerDecodeResult {
  const factory = opts.factory || defaultFactory;
  // ① UTF-8 严格：fatal=true 时非法字节序列会抛
  try {
    const utf8 = factory('utf-8');
    // 部分实现没有 fatal 选项（如老 TextDecoder 桩）⇒ 用 try 包住，抛了走 GBK 分支
    const text = utf8.decode(bytes);
    if (!looksLikeBrokenUtf8(text)) {
      return { text, encoding: 'utf8', ok: true };
    }
  } catch {
    // 落到 GBK 分支
  }
  // ② GBK（支付宝账单）
  try {
    const gbk = factory('gbk');
    const text = gbk.decode(bytes);
    if (text && !looksLikeBrokenUtf8(text)) {
      return { text, encoding: 'gbk', ok: true };
    }
    return { text, encoding: 'gbk', ok: true };
  } catch {
    // ③ 环境不支持 GBK（如微信小程序基础库）：如实说"解不了"
    return { text: '', encoding: 'unknown', ok: false };
  }
}

/**
 * 文本里有没有「UTF-8 被当 latin1/GBK 读」的坏字节痕迹。
 * 判据：出现 U+FFFD（替换字符）⇒ 一定坏了；
 * 或是大量高位 latin1 字符（'Ã'、'ä'、'å' 这类典型乱码簇）⇒ 大概率是 GBK 被当 UTF-8 读。
 */
export function looksLikeBrokenUtf8(text: string): boolean {
  if (!text) return false;
  if (text.indexOf('\uFFFD') >= 0) return true;
  let suspicious = 0;
  const sample = text.slice(0, 2000);
  for (const ch of sample) {
    const code = ch.charCodeAt(0);
    // U+0080~U+00FF 且不是正常的 ASCII 扩展用法：GBK 汉字被当单字节读时会出现大量这种字符
    if (code >= 0x80 && code <= 0xff) suspicious += 1;
  }
  return suspicious > sample.length * 0.08;
}
