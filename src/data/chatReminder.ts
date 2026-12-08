/**
 * 提醒类自然语言 → 本机待办（P1-2，2026-12-08）。
 *
 * 为什么单独一个文件：api 层（apiChat / apiChatStream）要在**调用 LLM 之前**拦下这类
 * 指令 —— LLM 写不了本机 storage，让它代答就必然出现「说已收到、实际零写入」。
 * 但 src/data/chat.ts 还 import 了热点/购物等一堆 mock 数据，静态拉进首屏包不划算；
 * 这里只依赖 dayjs + dailyPlan，供 chat.ts 与 services/api.ts 共用。
 *
 * 支持的说法（触发词：提醒我 / 记得 / 别忘了；含问号的当提问，不写库）：
 *   「明天提醒我开会」「提醒我明天下午3点开会」「明天上午10点提醒我开会」
 *   「记得后天中午交材料」「别忘了今晚8点给妈妈打电话」
 *
 * 时间解析（纯本地，规则写死，不猜「下周几」这类模糊表达）：
 *   · 日子：今天/今早/今晚=0，明天/明早/明晚=+1，后天=+2，大后天=+3；缺省=今天
 *   · 时段：早上/上午=09:00，中午=12:00，下午=14:00，傍晚=18:00，晚上=19:00
 *   · 钟点：H点 / H点半 / H点M分 / H:MM；下午/晚上/今晚/明晚 且 H<12 → H+12
 *   · 只给日子 → 09:00；只给时段/钟点 → 今天该时刻，已过则顺延到明天
 *   · 什么都没给 → 今天 09:00，已过则明天 09:00
 *   · 明确写了「今天」但时刻已过 → 保留今天（回复里写出具体日期时间，用户自己能改）
 *
 * 写库只在 readPlan 回读校验通过时才说「已记成待办」（见 commitReminder）：
 * 写失败就说失败，不报「已提醒」。
 */
import dayjs from 'dayjs';
import type { TodoItem } from '../types';
import { readPlan, writePlan, nextId } from './dailyPlan';
import type { DailyPlan } from './dailyPlan';

export function matchReminder(msg: string): boolean {
  if (!/(提醒我|记得|别忘了)/.test(msg)) return false;
  // 「你还记得我为什么…吗」这类是提问，不是排程；不写库，交给兜底/LLM
  return !/[?？]|怎么|为什么|如何/.test(msg);
}

export interface ReminderTime {
  at: string;
  /** 从标题里要剔掉的时间词（逐个替换成空格，避免「明天开会」把明天带进标题） */
  tokens: string[];
}

export function parseReminderTime(text: string): ReminderTime {
  const now = dayjs();
  const dayMatch = text.match(/(今天|今早|今晚|明天|明早|明晚|后天|大后天)/);
  const dayWord = dayMatch ? dayMatch[1] : '';
  const dayOffset =
    dayWord === '明天' || dayWord === '明早' || dayWord === '明晚' ? 1 : dayWord === '后天' ? 2 : dayWord === '大后天' ? 3 : 0;

  const slotMatch = text.match(/(早上|早晨|上午|中午|下午|傍晚|晚上|晚间)/);
  const slotWord = slotMatch ? slotMatch[1] : '';
  const slotHour = /早上|早晨|上午/.test(slotWord)
    ? 9
    : slotWord === '中午'
      ? 12
      : slotWord === '下午'
        ? 14
        : slotWord === '傍晚'
          ? 18
          : slotWord
            ? 19
            : null;

  const clock = text.match(/(\d{1,2})\s*[点:：]\s*(半|\d{1,2})?\s*分?/);
  let hour = slotHour ?? 9;
  let minute = 0;
  if (clock) {
    hour = Number(clock[1]);
    minute = clock[2] === '半' ? 30 : Number(clock[2] || 0);
    // 12 小时制的下午/晚上：只看钟点前文，避免「8点给妈妈打电话」被后面的字误判
    const beforeClock = text.slice(0, clock.index ?? 0);
    const pm = /下午|晚上|晚间|今晚|明晚/.test(dayWord + slotWord + beforeClock);
    if (pm && hour < 12) hour += 12;
  }
  if (!Number.isFinite(hour) || hour > 23) hour = 9;
  if (!Number.isFinite(minute) || minute > 59) minute = 0;

  let at = now.add(dayOffset, 'day').hour(hour).minute(minute).second(0).millisecond(0);
  // 没写日子时，过去时刻顺延到明天（写「今天」的按用户原话保留）
  if (!dayWord && at.isBefore(now)) at = at.add(1, 'day');

  const tokens = [dayWord, slotWord, clock ? clock[0] : ''].filter(Boolean);
  return { at: at.format('YYYY-MM-DD HH:mm'), tokens };
}

/** 写后回读：writePlan 会吞掉 storage 异常，不校验就报「已记成待办」等于假成功。 */
function commitReminder(plan: DailyPlan, verify: (next: DailyPlan) => boolean, okText: string): string {
  writePlan(plan);
  return verify(readPlan()) ? okText : '⚠️ 这次没有写入成功，待办没记上，请重试。';
}

export function handleReminder(msg: string): string {
  const plan = readPlan();
  const time = parseReminderTime(msg);
  let title = msg;
  for (const token of time.tokens) title = title.split(token).join(' ');
  title = title
    .replace(/提醒我|记得|别忘了/g, ' ')
    .replace(/^(请|麻烦|帮我|劳驾)\s*/, ' ')
    .replace(/[，,。.；;：:\s]+/g, ' ')
    .trim()
    .slice(0, 40);
  if (!title) {
    return '要提醒你什么？说「提醒我明天9点开会」这样的句子，我直接记成待办。';
  }
  const todo: TodoItem = { id: nextId('todo'), title, dueDate: time.at, status: 'confirmed', source: 'AI 新增' };
  plan.todos.unshift(todo);
  return commitReminder(
    plan,
    (next) => next.todos.some((t) => t.id === todo.id && t.dueDate === time.at),
    `📝 已记成待办：「${title}」（${time.at}）。可在日程页查看或改时间。`
  );
}

/** api 层快速通道：命中提醒类指令就直接本地执行，不把「写本机 storage」交给 LLM 代答。 */
export function runReminderIntent(message: string): { reply: string; action: string } | null {
  const msg = (message || '').trim();
  if (!msg || !matchReminder(msg)) return null;
  return { reply: handleReminder(msg), action: 'none' };
}
