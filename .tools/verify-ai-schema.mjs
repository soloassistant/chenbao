/**
 * verify-ai-schema.mjs —— `validateExtractResult` 的行为回归（2026-12-04）
 *
 * 背景：SYSTEM_PROMPT 让模型给 todos.dueDate 输出 `YYYY-MM-DD HH:mm`，
 * 但校验器原来只认 `YYYY-MM-DD`。模型一给时刻，整次提取就被判非法
 * （`todos[0].dueDate:bad_date`），日程/收藏一起丢。
 *
 * 这里直接编译 `src/utils/aiSchema.ts` 跑真实校验器，覆盖：
 *   · 待办截止时间：日期 / 日期时间 / null 都通过；
 *   · 非法日期（2026-02-30）、非法时刻（25:00）、自然语言（明天下午）必须失败；
 *   · 事件 end < start 必须失败；
 *   · 账单 amount 字符串必须失败（不允许静默转数字）。
 */
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const require = createRequire(import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(os.tmpdir(), `ai-schema-${process.pid}.cjs`);

esbuild.buildSync({
  entryPoints: [path.join(ROOT, 'src/utils/aiSchema.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: OUT,
  logLevel: 'error'
});
const { validateExtractResult } = require(OUT);

let pass = 0;
let fail = 0;
function check(name, input, shouldPass, expectReason) {
  try {
    const out = validateExtractResult(input);
    if (shouldPass) {
      pass++;
      console.log(`PASS ${name}`);
      return out;
    }
    fail++;
    console.log(`FAIL ${name}（本应失败却通过）`);
  } catch (err) {
    const reason = err && err.reason ? err.reason : err && err.message;
    if (!shouldPass && (!expectReason || String(reason).includes(expectReason))) {
      pass++;
      console.log(`PASS ${name}（按预期拒绝：${reason}）`);
    } else {
      fail++;
      console.log(`FAIL ${name}（${shouldPass ? '本应通过' : '拒绝原因不符'}：${reason || err}）`);
    }
  }
}

const base = (over) => ({
  events: [],
  todos: [],
  bills: [],
  shoppingItems: [],
  vocabularies: [],
  ...over
});

const t1 = check('待办截止时间带时刻通过', base({ todos: [{ title: '交报告', dueDate: '2026-12-05 15:00' }] }), true);
if (t1 && t1.todos[0].dueDate !== '2026-12-05 15:00') {
  fail++;
  console.log('FAIL 带时刻的 dueDate 被改写');
}
check('待办只有日期通过', base({ todos: [{ title: '交报告', dueDate: '2026-12-05' }] }), true);
check('待办截止时间为 null 通过', base({ todos: [{ title: '交报告', dueDate: null }] }), true);
check('自然语言日期拒绝', base({ todos: [{ title: '交报告', dueDate: '明天下午' }] }), false, 'bad_date');
check('不存在的日历日拒绝', base({ todos: [{ title: '交报告', dueDate: '2026-02-30 10:00' }] }), false, 'invalid_datetime');
check('非法小时拒绝', base({ todos: [{ title: '交报告', dueDate: '2026-12-05 25:00' }] }), false, 'invalid_datetime');
check(
  '事件结束早于开始拒绝',
  base({ events: [{ title: '会', startTime: '2026-12-05 16:00', endTime: '2026-12-05 15:00' }] }),
  false,
  'end_before_start'
);
check('账单金额字符串拒绝', base({ bills: [{ title: '话费', amount: '30' }] }), false, 'bad_number');
check('账单不存在的日期拒绝', base({ bills: [{ title: '话费', amount: 30, dueDate: '2026-02-30' }] }), false, 'invalid_date');
check('合法事件通过', base({ events: [{ title: '会', startTime: '2026-12-05 15:00', endTime: '2026-12-05 16:00' }] }), true);
check('缺 startTime 的事件通过（留给用户手动补）', base({ events: [{ title: '周四跟客户吃饭' }] }), true);
check('只有 endTime 的事件通过（不比较倒挂）', base({ events: [{ title: '待定', endTime: '2026-12-05 16:00' }] }), true);

try {
  fs.unlinkSync(OUT);
} catch (e) {
  /* 临时文件删不掉不影响结论 */
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} ${pass} / FAIL ${fail}`);
process.exit(fail === 0 ? 0 : 1);
