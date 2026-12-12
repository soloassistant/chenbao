/**
 * 工具侧加载 `src/` 下的 **TS 共享实现**。
 *
 * ## 为什么需要这个胶水层
 *
 * 判定逻辑只写一份，放在仓库的 `src/data/*.ts` 里（应用侧与工具侧共用）：
 *   · `src/data/paperTextQuality.ts` —— 文本层**乱码检测**；
 *   · `src/data/paperDualSource.ts`  —— **双源核验**判定。
 *
 * 但 `.tools/lib/*.mjs` 是纯 ESM（Node 直接跑），**不能 import 一个 .ts**。
 * `.tools/verify-paper-dual-source.mjs` 与 `.tools/extract-caie-mc.mjs` 早就是
 * 「用 esbuild 打包 .ts 再 require」这么干的，只是没抽成公用件 ⇒ 这里补上，
 * 免得每个脚本各抄一遍打包代码（抄一遍就容易抄歪 ⇒ 门禁与流水线分叉）。
 *
 * ## 代价
 *
 *  · 每次 import 要打一次包（esbuild，~50ms）—— 只在进程启动时发生一次；
 *  · 临时目录不主动清理（进程退出即消失）。
 *
 * ⚠️ 改了 `src/data/*.ts` 之后，**跑门禁前不需要重新构建**（打包是运行时的）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');

/**
 * 打包并加载一个 TS 共享实现（返回它的导出对象）。
 * @param {string} relTsPath 相对仓库根，例如 'src/data/paperTextQuality.ts'
 */
export async function loadTsImpl(relTsPath) {
  const requireRepo = createRequire(path.join(REPO, 'package.json'));
  const esbuild = requireRepo('esbuild');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-shared-'));
  const built = await esbuild.build({
    entryPoints: [path.join(REPO, relTsPath)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent'
  });
  const implPath = path.join(tmp, 'impl.cjs');
  fs.writeFileSync(implPath, built.outputFiles[0].text, 'utf8');
  return requireRepo(implPath);
}

/**
 * 文本层乱码检测（单一事实源 = `src/data/paperTextQuality.ts`）。
 * 抽取器与门禁都从这里取 ⇒ 不会出现「流水线判有乱码、门禁判没乱码」。
 */
const textQuality = await loadTsImpl('src/data/paperTextQuality.ts');

export const detectTextGarble = textQuality.detectTextGarble;
export const isGarbledText = textQuality.isGarbledText;
