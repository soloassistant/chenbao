import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Button, Input } from '@tarojs/components';
import Taro, { useDidShow, useRouter } from '@tarojs/taro';
import { useSyncRefresh } from '@/hooks/useSyncRefresh';
import dayjs, { Dayjs } from 'dayjs';
import classnames from 'classnames';
import EmptyState from '@/components/EmptyState';
import PlanProposalCard from '@/components/PlanProposalCard';
import UndoBar from '@/components/UndoBar';
import SearchJumpBar from '@/components/SearchJumpBar';
import { useSearchFocusLocate } from '@/hooks/useSearchFocusLocate';
import { focusDomId, focusHighlightStyle, readSearchFocus } from '@/utils/searchFocus';
import {
  apiGetBriefing,
  apiConfirmItem,
  apiApplyPlan,
  apiTodoSetStatus,
  apiUpdateEvent,
  apiDeleteEvent
} from '@/services/api';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import { formatEventTime } from '@/utils/date';
import { logActivity } from '@/utils/activityLog';
import {
  isOverlap,
  hasGapBuffer,
  buildPlanProposal,
  DEFAULT_DURATION_MINUTES,
  SCHED_GAP_BUFFER_MINUTES,
  sortEventsByStart,
  isValidEventRange,
  findDayConflicts,
  suggestSlotCandidates,
  SCAN_NO_LIMIT
} from '@/utils/schedule';
import type { PlanProposal, PlanApplyEvent } from '@/utils/schedule';
import { undoAppliedPlan, type AppliedPlanSnapshot } from '@/utils/planUndo';
import type { Briefing, ScheduleEvent, TodoItem } from '@/types';
import { buildIcs } from '@/utils/icsExport';
import { useT, useLanguageStore } from '@/store/language';
import FlowNextSteps from '@/components/FlowNextSteps';
import styles from './index.module.scss';

const isWeapp = process.env.TARO_ENV === 'weapp';
const WEEKDAYS_FULL_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAYS_FULL_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** 一键重排：空闲槽扫描步长（分钟） */
const RESCHEDULE_STEP_MINUTES = 30;
/** 一键重排：顺延当日上界（小时），超出即视为当天无空闲槽 */
const RESCHEDULE_END_HOUR = 22;
/** 切回 tab 的数据新鲜窗口（60s）：窗口内不重拉晨报，避免每次切回都白跑一次请求 */
const LOAD_FRESH_MS = 60_000;

function CalendarPage() {
  const t = useT();
  const lang = useLanguageStore((s) => s.lang);
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  /* 搜索结果定位（P1）：先按 URL query 里的日期切到事件所在天，再滚动 + 短暂高亮。 */
  const router = useRouter();
  const routerFocus = readSearchFocus(router.params);
  const [month, setMonth] = useState(() => (routerFocus.date ? dayjs(routerFocus.date) : dayjs()));
  const [selected, setSelected] = useState(() => routerFocus.date || dayjs().format('YYYY-MM-DD'));
  const eventExists = useCallback(
    (id: string) => (briefing?.events || []).some((evt) => evt.id === id),
    [briefing]
  );
  const { focus, missing: focusMissing, highlightId } = useSearchFocusLocate(router.params, !!briefing, eventExists);
  const [doneIds, setDoneIds] = useState<Set<string>>(new Set());
  /** 手动快速添加日程（真实录入入口，不再只有 AI 提取一条路） */
  const [addTitle, setAddTitle] = useState('');
  const [addTime, setAddTime] = useState('09:00');
  /**
   * 落库前的冲突提示（2026-12-10 走查）：非空表示「这条和当天日程撞了、还没写进去」，
   * 用户点「仍然添加 / 改到 HH:mm / 取消」才继续。存标题与时间是为了在提示里直接落库，
   * 不必让用户回到输入框再按一次（那时输入可能已被改动，落库的就不是提示里那一条了）。
   */
  const [pendingAdd, setPendingAdd] = useState<{
    title: string;
    hm: string;
    clashTitle: string;
    clashRange: string;
    altHm: string;
  } | null>(null);
  /** 一键重排提案（S-01：仅预览，勾选确认后才经 apiApplyPlan 落库） */
  const [rescheduleProposal, setRescheduleProposal] = useState<PlanProposal | null>(null);
  /** 最近一次**成功**加载完成时间：useDidShow 据此做 60s 新鲜窗口判断 */
  const lastBriefingAt = useRef(0);
  /** 日程编辑（fix(calendar-edit)）：此前只有新增/删除，事件行没有任何编辑入口 */
  const [editing, setEditing] = useState<ScheduleEvent | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editStart, setEditStart] = useState('');
  const [editEnd, setEditEnd] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  /** 编辑保存前的冲突提示（同 pendingAdd：非空 = 撞了、还没写）。force 仅供「仍然保存」二次提交 */
  const [editClash, setEditClash] = useState<{ title: string; range: string } | null>(null);
  /** 刚批准的重排快照（非空 = 显示「已写入 N 条 · 撤销」）；切换日期即作废 */
  const [appliedPlan, setAppliedPlan] = useState<AppliedPlanSnapshot | null>(null);
  const [undoing, setUndoing] = useState(false);

  const loadBriefing = useCallback(async (): Promise<Briefing | null> => {
    try {
      const data = await apiGetBriefing();
      setBriefing(data);
      // 只有成功才记时间：失败时保持旧值，下次切回 tab 仍会重试
      lastBriefingAt.current = Date.now();
      return data;
    } catch (err) {
      console.error('[CalendarPage] load failed:', err);
      Taro.showToast({ title: t('common.loadFailed'), icon: 'none' });
      return null;
    }
    // t 仅用于失败提示文案；若列入 deps 会让下方 useDidShow 随语言切换重跑并重复请求，故不列入
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 与 ledger 同范式：只挂 useDidShow（首次显示也会触发），不另加挂载 effect，
  // 否则从收件箱/AI 加完日程切回来看到的是旧数据
  useDidShow(() => {
    // 60s 新鲜窗口：切回 tab 不重拉（页面没卸载，briefing 还在）。
    // 显式刷新（加日程 / 确认重排）直接调 loadBriefing，不受此判断影响。
    if (Date.now() - lastBriefingAt.current < LOAD_FRESH_MS) return;
    void loadBriefing();
  });

  // 另一台设备改日程/待办 → 非编辑态重拉；编辑弹窗打开时延后，避免覆盖正在改的字段
  useSyncRefresh(['dailyPlanStore'], () => void loadBriefing(), { editing: () => editing !== null });

  // 已勾选态必须从服务端状态回填（2026-10-24 审计，与 briefing 页 :517-521 同范式）。
  // 缺陷：doneIds 初始为空且只在 handleToggleTodo 里更新，briefing.todos[].status==='done'
  // 从未回填 —— 刷新/重进 App 后已完成待办全部变回未勾选；在晨报页勾完切到日历页，
  // 日历页仍显示未勾选（两个 tab 各存一份状态，互相矛盾）。
  useEffect(() => {
    if (!briefing) return;
    setDoneIds(new Set((briefing.todos || []).filter((td) => td.status === 'done').map((td) => td.id)));
  }, [briefing]);

  /** 42 格月视图：从当月首个所在周的周日开始 */
  const cells = useMemo(() => {
    const first = month.startOf('month').startOf('week');
    return Array.from({ length: 42 }, (_, i) => first.add(i, 'day'));
  }, [month]);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, number>();
    (briefing?.events || []).forEach((e) => {
      const key = dayjs(e.startTime).format('YYYY-MM-DD');
      map.set(key, (map.get(key) || 0) + 1);
    });
    return map;
  }, [briefing]);

  const todosByDay = useMemo(() => {
    const map = new Map<string, number>();
    (briefing?.todos || []).forEach((todo) => {
      if (doneIds.has(todo.id)) return;
      const key = todo.dueDate ? dayjs(todo.dueDate).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD');
      map.set(key, (map.get(key) || 0) + 1);
    });
    return map;
  }, [briefing, doneIds]);

  /** F24 忙闲统计：本月日程/待办/忙日（日程 ≥3 场的天数）与最忙星期 */
  const monthStats = useMemo(() => {
    const prefix = month.format('YYYY-MM');
    const events = (briefing?.events || []).filter((e) => dayjs(e.startTime).format('YYYY-MM') === prefix);
    const todos = (briefing?.todos || []).filter((td) => td.dueDate && dayjs(td.dueDate).format('YYYY-MM') === prefix);
    const byDay = new Map<string, number>();
    events.forEach((e) => {
      const key = dayjs(e.startTime).format('YYYY-MM-DD');
      byDay.set(key, (byDay.get(key) || 0) + 1);
    });
    const byWeekday = new Array<number>(7).fill(0);
    let busyDays = 0;
    byDay.forEach((count, key) => {
      if (count >= 3) busyDays += 1;
      byWeekday[dayjs(key).day()] += count;
    });
    const peak = byWeekday.indexOf(Math.max(...byWeekday));
    // 该星期 ≥2 场才展示「最忙星期」，避免日程极少时的误导
    const peakLabel = byWeekday[peak] >= 2 ? (lang === 'en' ? WEEKDAYS_FULL_EN[peak] : WEEKDAYS_FULL_ZH[peak]) : null;
    return { events: events.length, todos: todos.length, busyDays, peakLabel };
  }, [briefing, month, lang]);

  const selectedDate = dayjs(selected);
  /** 当日日程：briefing.events 的数组序是落库序，不是时间序，必须显式排序
   *  （与晨报页「今日时间线」同口径；此前先加的 17:00 会排在后加的 09:00 前面） */
  const dayEvents = sortEventsByStart(
    (briefing?.events || []).filter((e) => dayjs(e.startTime).format('YYYY-MM-DD') === selected)
  );

  /**
   * 翻月必须带着选中日一起走：此前只改 month，下方当日面板仍停在别的月份
   * （标题写着「11月」，列表却是 12 月 3 日的日程）。
   * 翻月本身用函数式更新（连点两下不丢步），选中日的纠正交给下面按 month 触发的 effect。
   */
  const goMonth = (delta: number) => setMonth((m) => m.add(delta, 'month'));

  // 月变化后把选中日收进可见月：目标月含今天则落今天，否则落 1 号。
  // selected 刻意不列入 deps —— 本 effect 只负责「翻月后纠正」，用户点日期时不该被反向覆盖。
  useEffect(() => {
    if (dayjs(selected).isSame(month, 'month')) return;
    setSelected(month.isSame(dayjs(), 'month') ? dayjs().format('YYYY-MM-DD') : month.startOf('month').format('YYYY-MM-DD'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  /** 选中某天；点到相邻月的灰格时月视图跟着翻过去，避免「选中了但看不见选中的格」 */
  const selectDate = (key: string) => {
    setSelected(key);
    if (!dayjs(key).isSame(month, 'month')) setMonth(dayjs(key));
  };
  /** 无截止日期的待办默认归入今日（与晨报页"今日日程"口径一致） */
  const dayTodos = (briefing?.todos || []).filter(
    (todo) =>
      todo.dueDate ? dayjs(todo.dueDate).format('YYYY-MM-DD') === selected : selected === dayjs().format('YYYY-MM-DD')
  );

  /** 冲突检测：当天日程两两做时间重叠判断（endTime 为空的按项目缺省时长语义处理——
   *  复用 schedule.ts 的 isOverlap，其内部对空 endTime 按 DEFAULT_DURATION_MINUTES=90 兜底，
   *  项目无 DEFAULT_EVENT_MINUTES 常量，不重复造轮子）
   *
   *  2026-12-10 走查：此前只有 conflictCount 一个数字，用户知道「有 1 处冲突」却不知道是
   *  **哪两条**。现在同时留明细（findDayConflicts 与计数同源：同一份排序 + 同一套 isOverlap），
   *  冲突条直接点名；计数口径不变（重叠一对算一处，不做传递合并）。 */
  const conflictPairs = useMemo(() => findDayConflicts(dayEvents), [dayEvents]);
  const conflictCount = conflictPairs.length;

  /** 切换日期时收起提案与编辑态（编辑只属于当前选中日）；冲突提示同理，不能跨天残留 */
  useEffect(() => {
    setRescheduleProposal(null);
    setEditing(null);
    setPendingAdd(null);
    setEditClash(null);
    setAppliedPlan(null);
  }, [selected]);

  const handleToggleTodo = async (todo: TodoItem) => {
    const next = new Set(doneIds);
    const finishing = !next.has(todo.id);
    if (finishing) next.add(todo.id);
    else next.delete(todo.id);
    // 状态变更不再经过 LLM 通道：LLM 只负责理解自然语言指令，不承担状态写入。
    // 先落库、成功才更新 UI —— 反过来会出现「勾上了但没写进去」的假完成。
    const res = await apiTodoSetStatus({
      id: todo.id,
      status: finishing ? 'done' : 'confirmed'
    });
    if (!res.ok) {
      Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
      return;
    }
    setDoneIds(next);
    if (finishing) logActivity('✅', `完成待办：${todo.title.slice(0, 14)}`);
  };

  /** 把 '9:30' 归一成 '09:30'；格式非法返回 null（**不再静默改成 09:00**，见 handleQuickAdd 注释） */
  const normalizeHm = (v: string): string | null => {
    const m = /^([0-1]?\d|2[0-3]):([0-5]\d)$/.exec(v.trim());
    if (!m) return null;
    return `${m[1].padStart(2, '0')}:${m[2]}`;
  };

  /** 真正落库（预检通过后才调用）：写入当前选中日期，完成后刷新视图 */
  const saveQuickAdd = async (title: string, hm: string) => {
    try {
      const res = await apiConfirmItem({
        events: [{ title: title.slice(0, 24), startTime: `${selected} ${hm}`, source: '手动添加' }],
        todos: []
      });
      await loadBriefing();
      // saved=0 就是没写进去（H5 的 confirmItem 已改为回读后才计数）：
      // 此前无条件弹「已添加（0 条）」成功提示，用户以为加上了、列表里却没有。
      if (!res || res.saved <= 0) {
        Taro.showToast({ title: t('calendar.addFailed'), icon: 'none' });
        return;
      }
      setAddTitle(''); // 只有真落库才清输入，失败时保留内容供重试
      Taro.showToast({ title: t('calendar.addedEvents', { n: res.saved }), icon: 'success' });
    } catch (err) {
      console.error('[CalendarPage] quick add failed:', err);
      Taro.showToast({ title: t('calendar.addFailed'), icon: 'none' });
    }
  };

  /**
   * 快速添加：先校验时间，再**在落库前**查冲突。
   *
   * 2026-12-10 走查实测的两个问题：
   *  ① 时间填错（"9:5"）会被静默改成 09:00 照样入库 —— 用户以为自己设的就是那个时间；
   *  ② 撞车要等存进去之后才在下方出现「今日有 1 处时间冲突」，不指名、也不给候选，
   *     唯一出口是「一键重排」把整天一起动。
   * 现在：格式非法就拦下并说清；与当天日程重叠则**不落库**，就地给出「改到 HH:mm / 仍然添加 / 取消」。
   */
  const handleQuickAdd = async () => {
    const title = addTitle.trim();
    if (!title) {
      Taro.showToast({ title: t('calendar.enterTitleFirst'), icon: 'none' });
      return;
    }
    const hm = normalizeHm(addTime);
    if (!hm) {
      Taro.showToast({ title: t('calendar.timeInvalid'), icon: 'none' });
      return;
    }
    const startTime = `${selected} ${hm}`;
    const clash = dayEvents.find((evt) => isOverlap(startTime, undefined, evt.startTime, evt.endTime));
    if (clash) {
      /**
       * 建议时段：取**最早的、且与相邻日程留 ≥10 分钟间隙**的空档（P1-F 的既有规则），
       * 而不是按打分排序的第一名 —— 打分里「留白」权重很大，实测会把 09:00 的撞车
       * 建议成 14:00（当天 10:00 之后明明空着），用户看到的是「让我挪到下午」。
       * 一个都找不到时退回最早的可用候选（只是不满足间隙，仍然如实标出时间）。
       */
      const usable = suggestSlotCandidates(startTime, undefined, dayEvents, { limit: SCAN_NO_LIMIT })
        .filter((c) => c.busyness !== 'clash')
        .sort((a, b) => (a.startTime < b.startTime ? -1 : 1));
      const alt = usable.find((c) => hasGapBuffer(c.startTime, c.endTime, dayEvents)) || usable[0];
      const clashStart = dayjs(clash.startTime);
      // 结束时间缺失时按项目缺省 90 分钟推算（与 isOverlap 同口径），不谎报成「只占一格」
      const clashEnd = clash.endTime && dayjs(clash.endTime).isValid()
        ? dayjs(clash.endTime)
        : clashStart.add(DEFAULT_DURATION_MINUTES, 'minute');
      setPendingAdd({
        title,
        hm,
        clashTitle: clash.title,
        clashRange: `${clashStart.format('HH:mm')}–${clashEnd.format('HH:mm')}`,
        altHm: alt ? dayjs(alt.startTime).format('HH:mm') : ''
      });
      return;
    }
    setPendingAdd(null);
    await saveQuickAdd(title, hm);
  };

  /** 冲突提示里点「仍然添加」：用户已知情，照原时间写入 */
  const handleClashKeep = async () => {
    if (!pendingAdd) return;
    const { title, hm } = pendingAdd;
    setPendingAdd(null);
    await saveQuickAdd(title, hm);
  };

  /** 冲突提示里点「改到 HH:mm」：一步改成建议时段并直接写入（不要求再点一次添加） */
  const handleClashMove = async () => {
    if (!pendingAdd || !pendingAdd.altHm) return;
    const { title, altHm } = pendingAdd;
    setPendingAdd(null);
    setAddTime(altHm);
    await saveQuickAdd(title, altHm);
  };

  /** 进入编辑态：用当前事件值预填（日期与时间从 startTime 拆出） */
  const startEdit = (evt: ScheduleEvent) => {
    const start = dayjs(evt.startTime);
    setEditing(evt);
    setEditTitle(evt.title);
    setEditDate(start.isValid() ? start.format('YYYY-MM-DD') : selected);
    setEditStart(start.isValid() ? start.format('HH:mm') : '09:00');
    setEditEnd(evt.endTime && dayjs(evt.endTime).isValid() ? dayjs(evt.endTime).format('HH:mm') : '');
    setEditLocation(evt.location || '');
    setEditNote(evt.note || '');
  };

  /**
   * 保存编辑：走正常持久化通道（H5 dailyPlan / 小程序 chat.applyPlan），成功才刷新视图。
   *
   * force=true 只由冲突提示里的「仍然保存」传入 —— 用户已经看过「和哪条重叠」并选择照存。
   * 2026-12-10 走查：改时间此前不做任何重叠检查，改完才发现下方多了一条「今日有 N 处冲突」。
   */
  const handleSaveEdit = async (force = false) => {
    if (!editing || editSaving) return;
    const title = editTitle.trim();
    const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(editDate) && dayjs(editDate).isValid() && dayjs(editDate).format('YYYY-MM-DD') === editDate;
    const hmOk = (v: string) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(v);
    const startHm = editStart.trim();
    const endHm = editEnd.trim();
    const startTime = `${editDate} ${startHm}`;
    const endTime = endHm ? `${editDate} ${endHm}` : '';
    // 填了结束时间就必须合法且晚于开始：此前 end <= start 会被原样落库成负时长事件，
    // isOverlap 对负时长恒判「不冲突」（冲突条永不出现），一键重排也会把它当 0 时长挪。
    if (
      !title ||
      !dateOk ||
      !hmOk(startHm) ||
      (endHm && !hmOk(endHm)) ||
      (endHm && !isValidEventRange(startTime, endTime))
    ) {
      Taro.showToast({ title: t('calendar.editInvalid'), icon: 'none' });
      return;
    }
    if (!force) {
      // dayEvents 只代表「当前选中日」：改到别的日期时这里没有可比对象，交给保存后的冲突条
      const sameDay = editDate === selected ? dayEvents.filter((evt) => evt.id !== editing.id) : [];
      const clash = sameDay.find((evt) => isOverlap(startTime, endTime || undefined, evt.startTime, evt.endTime));
      if (clash) {
        const cStart = dayjs(clash.startTime);
        const cEnd =
          clash.endTime && dayjs(clash.endTime).isValid()
            ? dayjs(clash.endTime)
            : cStart.add(DEFAULT_DURATION_MINUTES, 'minute');
        setEditClash({ title: clash.title, range: `${cStart.format('HH:mm')}–${cEnd.format('HH:mm')}` });
        return;
      }
    }
    setEditClash(null);
    setEditSaving(true);
    try {
      const res = await apiUpdateEvent({
        id: editing.id,
        title: title.slice(0, 30),
        startTime,
        endTime,
        location: editLocation.trim(),
        note: editNote.trim()
      });
      if (!res.ok) {
        Taro.showToast({ title: res.reason === 'not_found' ? t('calendar.editNotFound') : t('calendar.editFailed'), icon: 'none' });
        return;
      }
      setEditing(null);
      selectDate(editDate); // 改到别的日期/月份时，让用户直接看到新位置
      await loadBriefing();
      Taro.showToast({ title: t('calendar.editSaved'), icon: 'success' });
      logActivity('✏️', `编辑日程：${title.slice(0, 14)}`);
    } catch (err) {
      console.error('[CalendarPage] edit failed:', err);
      Taro.showToast({ title: t('calendar.editFailed'), icon: 'none' });
    } finally {
      setEditSaving(false);
    }
  };

  /**
   * 删除当前编辑中的日程（2026-12-03，补上「加错了删不掉」的缺口）。
   * 破坏性操作必须二次确认；失败一律如实提示，不把行从界面抹掉假装成功。
   */
  const handleDeleteEvent = async () => {
    if (!editing || editSaving) return;
    const target = editing;
    const confirm = await Taro.showModal({
      title: t('calendar.deleteConfirmTitle'),
      content: t('calendar.deleteConfirmBody', { title: target.title }),
      confirmText: t('calendar.deleteConfirmOk'),
      cancelText: t('calendar.deleteCancel'),
      confirmColor: '#c62828'
    });
    if (!confirm.confirm) return;
    setEditSaving(true);
    try {
      const res = await apiDeleteEvent(target.id);
      if (!res.ok) {
        Taro.showToast({
          title: res.reason === 'not_found' ? t('calendar.deleteNotFound') : t('calendar.deleteFailed'),
          icon: 'none'
        });
        return;
      }
      setEditing(null);
      // 重排提案里可能还引用着这条日程，删掉后不能再让它被批准落库
      setRescheduleProposal(null);
      await loadBriefing();
      Taro.showToast({ title: t('calendar.deleteDone'), icon: 'success' });
      logActivity('🗑', `删除日程：${target.title.slice(0, 14)}`);
    } catch (err) {
      console.error('[CalendarPage] delete failed:', err);
      Taro.showToast({ title: t('calendar.deleteFailed'), icon: 'none' });
    } finally {
      setEditSaving(false);
    }
  };

  // ===== .ics 导出（2026-10-31，产品评估 §7.2 C）=====
  // 只在 H5 显示：weapp 已有 addPhoneCalendar 单向写入；H5 没有系统日历通道，ics 是唯一出口。
  // 导的是**当前选中日**的日程+待办（一次性文件，不是订阅链接 —— 评估文档写明的诚实边界）。
  const handleExportIcs = () => {
    // 2026-11-26：导的必须是**当前选中日**，而不是「briefing 里任意一天有东西」——
    // 之前用整份 briefing 判空，选中日没有日程时既不提示也不产出文件（看起来像按钮坏了）。
    if (dayEvents.length === 0 && dayTodos.length === 0) {
      Taro.showToast({ title: t('calendar.icsNothing'), icon: 'none' });
      return;
    }
    try {
      const text = buildIcs({ events: dayEvents, todos: dayTodos });
      const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `晨报日程-${selected.replace(/-/g, '')}.ics`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      Taro.showToast({ title: t('calendar.icsSaved'), icon: 'success', duration: 1800 });
    } catch (err) {
      // 生成/下载失败必须说话，不能静默
      console.error('[Calendar] ics export failed:', err);
      Taro.showToast({ title: t('calendar.icsFailed'), icon: 'none' });
    }
  };

  /** 单向写入手机系统日历（小程序支持写入、不支持读取） */
  const handleWriteSystemCalendar = async () => {
    if (!isWeapp) {
      Taro.showToast({ title: t('calendar.weappOnlyCalendar'), icon: 'none' });
      return;
    }
    if (dayEvents.length === 0) {
      Taro.showToast({ title: t('calendar.noEventsToday'), icon: 'none' });
      return;
    }
    try {
      for (const evt of dayEvents) {
        await Taro.addPhoneCalendar({
          title: evt.title,
          startTime: dayjs(evt.startTime).unix(),
          endTime: evt.endTime ? dayjs(evt.endTime).unix() : dayjs(evt.startTime).add(1, 'hour').unix(),
          location: evt.location,
          description: evt.source ? `${t('calendar.sourcePrefix')}${evt.source}` : undefined,
          alarm: true,
          alarmOffset: 15 * 60
          // Taro 类型把 endTime 标为 string，微信运行时实际收 unix 秒（wx.addPhoneCalendar 文档），双段断言屏蔽该类型缺陷
        } as unknown as Taro.addPhoneCalendar.Option);
      }
      Taro.showToast({ title: t('calendar.writtenEvents', { n: dayEvents.length }), icon: 'success' });
    } catch (err) {
      console.error('[CalendarPage] addPhoneCalendar failed:', err);
      Taro.showToast({ title: t('calendar.writeFailed'), icon: 'none' });
    }
  };

  /**
   * 一键重排提案（按 buildPlanProposal 语义本地构造 raw，再交其组装补候选）：
   * - 按开始时间排序，首件事保持不动；
   * - 后续与已占时段重叠的日程，从原开始时间起按 30 分钟步进顺延，
   *   落到当日第一个不重叠的空闲槽（22:00 前截止），保留原时长（endTime 缺省按
   *   DEFAULT_DURATION_MINUTES=90）与地点（走 eventId 更新，未传字段云端不覆盖）；
   * - P1-F：新时段与前后相邻事件各留 ≥ SCHED_GAP_BUFFER_MINUTES 分钟（不背靠背），
   *   找不到带间隙的槽时回退为无缓冲槽并置 noBufferFallback 标注，不直接失败；
   * - 保守策略：已顺延事件的原时段仍视为占用，避免链式腾挪；找不到空闲槽的条目保持原状不入提案。
   */
  const buildRescheduleRaw = () => {
    const sorted = [...dayEvents].sort((a, b) => dayjs(a.startTime).valueOf() - dayjs(b.startTime).valueOf());
    if (sorted.length < 2) return [];
    // placed：重排模拟中的已占时段（初值 = 全部原时段）；下标与 sorted 一一对应，供排除「自身原时段」
    const placed = sorted.map((e) => ({ startTime: e.startTime, endTime: e.endTime || undefined }));
    const dayEnd = dayjs(`${selected} ${String(RESCHEDULE_END_HOUR).padStart(2, '0')}:00`);
    const raw: Array<{ title: string; fromTime: string; toTime: string; endTime?: string; eventId: string; noBufferFallback?: boolean }> = [];
    for (let i = 1; i < sorted.length; i += 1) {
      const evt = sorted[i];
      // 触发检查排除自身原时段（placed[i]），否则自重叠恒真、无冲突事件也会被冗余重排
      const clashWithOthers = placed.some(
        (p, idx) => idx !== i && isOverlap(evt.startTime, evt.endTime, p.startTime, p.endTime)
      );
      if (!clashWithOthers) continue;
      const durationMin =
        evt.endTime && dayjs(evt.endTime).isValid()
          ? Math.max(1, dayjs(evt.endTime).diff(dayjs(evt.startTime), 'minute'))
          : DEFAULT_DURATION_MINUTES;
      // 候选的占位参照：除自身原时段外的全部已占时段（原时段保留占用，供后续事件避让）
      const others = placed.filter((_, idx) => idx !== i);
      /** 顺延扫描：requireGap=true 时要求与相邻事件各留 ≥10 分钟 */
      const findSlot = (requireGap: boolean): string | null => {
        let cursor = dayjs(evt.startTime);
        while (cursor.add(durationMin, 'minute').valueOf() <= dayEnd.valueOf()) {
          const candStart = cursor.format('YYYY-MM-DD HH:mm');
          const candEnd = cursor.add(durationMin, 'minute').format('YYYY-MM-DD HH:mm');
          const clashFree = !others.some((p) => isOverlap(candStart, candEnd, p.startTime, p.endTime));
          const gapOk = !requireGap || hasGapBuffer(candStart, candEnd, others, SCHED_GAP_BUFFER_MINUTES);
          if (clashFree && gapOk) return candStart;
          cursor = cursor.add(RESCHEDULE_STEP_MINUTES, 'minute');
        }
        return null;
      };
      let newStart = findSlot(true);
      let noBuffer = false;
      if (!newStart) {
        // P1-F：无带间隙槽 → 回退无缓冲并标注（不直接失败）
        newStart = findSlot(false);
        noBuffer = true;
      }
      if (newStart) {
        // endTime 随新起点平移（保留原时长），避免顺延后出现 end ≤ start 的坏数据
        const newEnd = evt.endTime
          ? dayjs(newStart).add(durationMin, 'minute').format('YYYY-MM-DD HH:mm')
          : undefined;
        raw.push({
          title: evt.title,
          fromTime: evt.startTime,
          toTime: newStart,
          endTime: newEnd,
          eventId: evt.id,
          noBufferFallback: noBuffer || undefined
        });
        // 顺延后新时段占用；原时段保持占用（保守，见上注释）
        placed.push({ startTime: newStart, endTime: newEnd });
      }
    }
    return raw;
  };

  /** 点「一键重排」：生成提案预览（不写库，S-01） */
  const handleStartReschedule = () => {
    const raw = buildRescheduleRaw();
    if (raw.length === 0) {
      Taro.showToast({ title: t('calendar.rescheduleNoSlot'), icon: 'none' });
      return;
    }
    // buildPlanProposal(raw, existing)：toTime 无冲突则沿用，冲突时自动落 ranked 候选
    setRescheduleProposal(buildPlanProposal(raw, dayEvents));
  };

  /** 确认落库：唯一写库通道 apiApplyPlan（S-01）。内部已 catch 不 reject，必须检查返回值 ok */
  const handleApproveReschedule = async (events: PlanApplyEvent[], src: PlanProposal) => {
    // 批准前先留快照：撤销时要按原值写回（见 utils/planUndo.ts）
    const before = dayEvents.slice();
    const result = await apiApplyPlan({ events, proposalId: src.id, count: events.length });
    if (result.ok) {
      Taro.showToast({ title: t('calendar.rescheduleSaved', { n: result.saved }), icon: 'success' });
      setRescheduleProposal(null);
      setAppliedPlan({ events, before });
      await loadBriefing(); // 刷新当天数据
    } else {
      Taro.showToast({ title: t('calendar.rescheduleFailed'), icon: 'none' });
    }
  };

  /**
   * 撤销刚批准的重排（2026-12-10 走查：一键重排把整天一起动，批准后没有任何回退入口）。
   * 失败如实报数：撤了 1 条、剩 1 条没撤掉，就照这个说，不宣称「已恢复」。
   */
  const handleUndoReschedule = async () => {
    if (!appliedPlan || undoing) return;
    const snap = appliedPlan;
    setUndoing(true);
    try {
      const fresh = await loadBriefing();
      const result = await undoAppliedPlan(snap, fresh?.events || []);
      // 撤销是**逐条写库**：写完必须重新拉一次，否则界面还停在批准后的时间（看起来像没撤成功）
      await loadBriefing();
      const done = result.restored + result.removed;
      if (result.failed === 0 && done > 0) {
        Taro.showToast({ title: t('plan.undoDone', { n: done }), icon: 'success' });
        setAppliedPlan(null);
      } else if (done > 0) {
        Taro.showToast({ title: t('plan.undoPartial', { n: done, m: result.failed }), icon: 'none' });
        setAppliedPlan(null);
      } else {
        Taro.showToast({ title: t('plan.undoFailed'), icon: 'none' });
      }
    } finally {
      setUndoing(false);
    }
  };

  const monthLabel = t('calendar.monthFormat', { y: month.year(), m: month.month() + 1 });
  /** 快速添加框上方的日期说明：「添加到 12月11日 周五」 */
  const addDateLabel = `${t('calendar.dateFormat', {
    m: selectedDate.month() + 1,
    d: selectedDate.date()
  })} ${t('calendar.weekdays').split('|')[selectedDate.day()]}`;

  const renderCell = (d: Dayjs) => {
    const key = d.format('YYYY-MM-DD');
    const inMonth = d.isSame(month, 'month');
    const isToday = d.isSame(dayjs(), 'day');
    const isSelected = key === selected;
    const evtCount = eventsByDay.get(key) || 0;
    const todoCount = todosByDay.get(key) || 0;
    return (
      <View
        key={key}
        className={classnames(
          styles.cell,
          evtCount >= 3 ? styles.cellHot : evtCount >= 1 && styles.cellWarm,
          !inMonth && styles.dim,
          isSelected && styles.selected,
          isToday && styles.today
        )}
        onClick={() => selectDate(key)}
      >
        <Text className={styles.cellDay}>{d.date()}</Text>
        <View className={styles.dots}>
          {evtCount > 0 ? <View className={styles.dotEvent} /> : null}
          {todoCount > 0 ? <View className={styles.dotTodo} /> : null}
        </View>
      </View>
    );
  };

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <SearchJumpBar focus={focus} missing={focusMissing} />
      <View className={styles.panel}>
        <View className={styles.monthBar}>
          <Button
            className={styles.navButton}
            onClick={() => goMonth(-1)}
            aria-label={t('calendar.prevMonth')}
          >
            ‹
          </Button>
          <Text className={styles.monthLabel}>{monthLabel}</Text>
          <Button
            className={styles.navButton}
            onClick={() => goMonth(1)}
            aria-label={t('calendar.nextMonth')}
          >
            ›
          </Button>
        </View>

        <View className={styles.weekHead}>
          {t('calendar.weekdaysHead').split('|').map((w, i) => (
            <Text key={i} className={styles.weekDay}>
              {w}
            </Text>
          ))}
        </View>
        <View className={styles.grid}>{cells.map(renderCell)}</View>

        <View className={styles.legend}>
          <View className={styles.legendItem}>
            <View className={styles.dotEvent} />
            <Text className={styles.legendText}>{t('calendar.legendSchedule')}</Text>
          </View>
          <View className={styles.legendItem}>
            <View className={styles.dotTodo} />
            <Text className={styles.legendText}>{t('calendar.legendTodo')}</Text>
          </View>
        </View>

        {/* F24 忙闲统计：本月日程 / 待办 / 忙日 / 最忙星期 */}
        <View className={styles.statsBar}>
          <Text className={styles.statsTitle}>{t('calendar.statsTitle')}</Text>
          {monthStats.events + monthStats.todos === 0 ? (
            <Text className={styles.statsEmpty}>{t('calendar.statsEmpty')}</Text>
          ) : (
            <View className={styles.statsRow}>
              <View className={styles.statItem}>
                <Text className={styles.statValue}>{monthStats.events}</Text>
                <Text className={styles.statLabel}>{t('calendar.statsEvents')}</Text>
              </View>
              <View className={styles.statItem}>
                <Text className={styles.statValue}>{monthStats.todos}</Text>
                <Text className={styles.statLabel}>{t('calendar.statsTodos')}</Text>
              </View>
              <View className={styles.statItem}>
                <Text className={styles.statValue}>{monthStats.busyDays}</Text>
                <Text className={styles.statLabel}>{t('calendar.statsBusy')}</Text>
              </View>
              {monthStats.peakLabel ? (
                <View className={styles.statItem}>
                  <Text className={styles.statValue}>{monthStats.peakLabel}</Text>
                  <Text className={styles.statLabel}>{t('calendar.statsPeak')}</Text>
                </View>
              ) : null}
            </View>
          )}
        </View>
      </View>

      <View className={styles.dayPanel}>
        <View className={styles.dayHeader}>
          <Text className={styles.dayTitle}>
            {selectedDate.isSame(dayjs(), 'day') ? `${t('calendar.today')} · ` : ''}
            {t('calendar.dateFormat', { m: selectedDate.month() + 1, d: selectedDate.date() })}{' '}
            {t('calendar.weekdays').split('|')[selectedDate.day()]}
          </Text>
          {!isWeapp && (
            <Button className={styles.syncButton} onClick={handleExportIcs}>
              {t('calendar.icsExport')}
            </Button>
          )}
          {/* F-07：H5 没有系统日历通道，这个按钮点了只会弹「微信端可写入」——
              隐藏而不是留一个假按钮；H5 的出口是左边的 .ics 导出。 */}
          {isWeapp ? (
            <Button className={styles.syncButton} onClick={handleWriteSystemCalendar}>
              {t('calendar.writeToPhone')}
            </Button>
          ) : null}
        </View>

        {/* 2026-12-10 走查：日期此前只体现在上方的日头标题里，添加框本身不说是加到哪天；
            时间框也没有标签（看上去像占位符）。这里补一行「添加到 …」，并给时间框可读标签。 */}
        <Text className={styles.qaCaption}>{t('calendar.addingTo', { d: addDateLabel })}</Text>
        <View className={styles.quickAdd}>
          <Input
            className={styles.qaTitle}
            value={addTitle}
            placeholder={t('calendar.manualAddPlaceholder')}
            maxlength={24}
            onInput={(e) => {
              setAddTitle(e.detail.value);
              setPendingAdd(null);
            }}
            confirmType='done'
            onConfirm={handleQuickAdd}
          />
          <Input
            className={styles.qaTime}
            value={addTime}
            placeholder='09:00'
            maxlength={5}
            aria-label={t('calendar.timeLabel')}
            onInput={(e) => {
              setAddTime(e.detail.value);
              setPendingAdd(null);
            }}
            onConfirm={handleQuickAdd}
          />
          <View className={styles.qaBtn} onClick={handleQuickAdd}>
            {t('calendar.addBtn')}
          </View>
        </View>

        {/* 落库前的冲突提示：说清和哪条重叠 + 三个出口（改到建议时段 / 仍然添加 / 取消） */}
        {pendingAdd ? (
          <View className={styles.clashHint}>
            <Text className={styles.clashHintText}>
              ⚠️ {t('calendar.clashWith', { title: pendingAdd.clashTitle, range: pendingAdd.clashRange })}
            </Text>
            <View className={styles.clashActions}>
              {pendingAdd.altHm ? (
                <View className={styles.clashPrimary} onClick={handleClashMove}>
                  <Text className={styles.clashPrimaryText}>{t('calendar.clashMove', { time: pendingAdd.altHm })}</Text>
                </View>
              ) : null}
              <View className={styles.clashGhost} onClick={handleClashKeep}>
                <Text className={styles.clashGhostText}>{t('calendar.clashKeep')}</Text>
              </View>
              <View className={styles.clashGhost} onClick={() => setPendingAdd(null)}>
                <Text className={styles.clashGhostText}>{t('calendar.clashCancel')}</Text>
              </View>
            </View>
          </View>
        ) : null}

        {/* 刚批准的重排：写明写了几条 + 撤销（批准后提案卡片已移除，这里是唯一回退入口） */}
        {appliedPlan ? (
          <UndoBar count={appliedPlan.events.length} onUndo={handleUndoReschedule} busy={undoing} />
        ) : null}

        {/* 编辑日程（fix(calendar-edit)）：标题/日期/时间/地点/备注，保存走正常持久化通道 */}
        {editing ? (
          <View className={styles.editPanel}>
            <Text className={styles.editHeading}>{t('calendar.editTitle')}</Text>
            <View className={styles.editField}>
              <Text className={styles.editLabel}>{t('calendar.eventTitleLabel')}</Text>
              <Input className={styles.editInput} value={editTitle} maxlength={30} onInput={(e) => setEditTitle(e.detail.value)} />
            </View>
            <View className={styles.editField}>
              <Text className={styles.editLabel}>{t('calendar.eventDateLabel')}</Text>
              <Input className={styles.editInput} value={editDate} maxlength={10} onInput={(e) => setEditDate(e.detail.value)} />
            </View>
            <View className={styles.editField}>
              <Text className={styles.editLabel}>{t('calendar.eventStartLabel')}</Text>
              <Input className={styles.editInput} value={editStart} maxlength={5} onInput={(e) => setEditStart(e.detail.value)} />
            </View>
            <View className={styles.editField}>
              <Text className={styles.editLabel}>{t('calendar.eventEndLabel')}</Text>
              <Input className={styles.editInput} value={editEnd} maxlength={5} onInput={(e) => setEditEnd(e.detail.value)} />
            </View>
            <View className={styles.editField}>
              <Text className={styles.editLabel}>{t('calendar.eventLocationLabel')}</Text>
              <Input className={styles.editInput} value={editLocation} maxlength={30} onInput={(e) => setEditLocation(e.detail.value)} />
            </View>
            <View className={styles.editField}>
              <Text className={styles.editLabel}>{t('calendar.eventNoteLabel')}</Text>
              <Input className={styles.editInput} value={editNote} maxlength={60} onInput={(e) => setEditNote(e.detail.value)} />
            </View>
            {editClash ? (
              <View className={styles.clashHint}>
                <Text className={styles.clashHintText}>
                  ⚠️ {t('calendar.clashWith', { title: editClash.title, range: editClash.range })}
                </Text>
                <View className={styles.clashActions}>
                  <View className={styles.clashPrimary} onClick={() => void handleSaveEdit(true)}>
                    <Text className={styles.clashPrimaryText}>{t('calendar.clashKeepSave')}</Text>
                  </View>
                  <View className={styles.clashGhost} onClick={() => setEditClash(null)}>
                    <Text className={styles.clashGhostText}>{t('calendar.clashCancel')}</Text>
                  </View>
                </View>
              </View>
            ) : null}
            <View className={styles.editActions}>
              <View className={styles.editDelete} onClick={handleDeleteEvent}>{t('calendar.eventDelete')}</View>
              <View className={styles.editCancel} onClick={() => setEditing(null)}>{t('calendar.eventCancel')}</View>
              {/* 必须包一层：直接把 handleSaveEdit 当 handler 会把事件对象当 force 传进去，等于永远跳过冲突检查 */}
              <View className={styles.editSave} onClick={() => void handleSaveEdit()}>{t('calendar.eventSave')}</View>
            </View>
          </View>
        ) : null}

        {/* 冲突条 + 一键重排（S-01：有冲突才渲染，无冲突不留空壳；提案预览替换冲突条） */}
        {rescheduleProposal ? (
          <View className={styles.rescheduleWrap}>
            <PlanProposalCard
              proposal={rescheduleProposal}
              existing={dayEvents}
              onApprove={handleApproveReschedule}
              onAbandon={() => setRescheduleProposal(null)}
            />
          </View>
        ) : conflictCount > 0 ? (
          <View className={styles.conflictBar}>
            <View className={styles.conflictBody}>
              <Text className={styles.conflictText}>{t('calendar.conflictCount', { n: conflictCount })}</Text>
              {/* 点名：只报数目时用户无法判断该动哪条（2026-12-10 走查） */}
              <Text className={styles.conflictNames}>
                {conflictPairs
                  .slice(0, 2)
                  .map((p) => t('calendar.conflictDetail', { a: p.aTitle, b: p.bTitle }))
                  .join('、')}
                {conflictPairs.length > 2 ? ` +${conflictPairs.length - 2}` : ''}
              </Text>
            </View>
            <View className={styles.rescheduleBtn} onClick={handleStartReschedule}>
              <Text className={styles.rescheduleBtnText}>{t('calendar.rescheduleBtn')}</Text>
            </View>
          </View>
        ) : null}

        {dayEvents.length === 0 && dayTodos.length === 0 ? (
          <EmptyState
            icon='🗓'
            title={t('calendar.emptyDayTitle')}
            hint={t('calendar.emptyDayHint')}
            action={t('calendar.emptyDayAction')}
            onAction={() => Taro.navigateTo({ url: '/pages/inbox/index' })}
          />
        ) : (
          <>
            {dayEvents.map((evt) => (
              <View
                key={evt.id}
                id={focusDomId(evt.id)}
                style={highlightId === evt.id ? focusHighlightStyle : undefined}
                className={styles.eventRow}
              >
                <View className={styles.timeTag}>
                  <Text className={styles.timeText}>{dayjs(evt.startTime).format('HH:mm')}</Text>
                </View>
                <View className={styles.eventBody}>
                  <Text className={styles.eventTitle}>{evt.title}</Text>
                  {evt.location ? <Text className={styles.eventLoc}>📍 {evt.location}</Text> : null}
                  {evt.note ? <Text className={styles.eventLoc}>{evt.note}</Text> : null}
                </View>
                {/* 编辑入口：稳定 className 供自动化选择（Taro Text 不透传 data-testid，见 AGENTS §6.3） */}
                <View className={classnames(styles.eventEditBtn, 'event-edit-btn')} onClick={() => startEdit(evt)}>
                  <Text className={styles.eventEditText}>{t('calendar.edit')}</Text>
                </View>
              </View>
            ))}
            {dayTodos.map((todo) => {
              const done = doneIds.has(todo.id);
              return (
                <View key={todo.id} className={styles.todoRow} onClick={() => handleToggleTodo(todo)}>
                  <View className={classnames(styles.todoCheck, done && styles.todoChecked)}>
                    {done ? <Text className={styles.checkMark}>✓</Text> : null}
                  </View>
                  <Text className={classnames(styles.todoTitle, done && styles.todoDone)}>{todo.title}</Text>
                  {todo.dueDate ? <Text className={styles.todoDue}>{formatEventTime(todo.dueDate)}</Text> : null}
                </View>
              );
            })}
          </>
        )}
      </View>
      <FlowNextSteps from='calendar' />
    </View>
  );
}

export default CalendarPage;
