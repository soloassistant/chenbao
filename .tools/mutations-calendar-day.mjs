/**
 * 变异用例：证明「日历当日面板」门禁**有判别力**（2026-12-03）。
 *
 * 门禁 verify-calendar-day.js 里三条判据分别对应真实线上缺陷，这里逐条把它改回去，
 * 要求门禁必须变红 —— 否则那几条断言只是"写着好看"，改坏了也没人发现：
 *   ① 当日日程排序：把比较器改成恒 0（等价于不排）⇒ 仍然按落库序渲染；
 *   ② 编辑时段校验：把 `>` 改成 `>=` ⇒ 零时长（结束=开始）重新被放行；
 *   ③ confirmItem 回读：把回读换成内存里的 plan ⇒ 写盘失败也照样报 saved=N（假成功回归）。
 *
 * cmd 直接跑门禁本体（纯 Node，无浏览器，单条 ~0.5s）。
 */
const CMD = 'node .tools/verify-calendar-day.js';

export default [
  {
    label: '当日日程排序比较器恒 0（退回落库序渲染）',
    file: 'src/utils/schedule.ts',
    from: '    return av - bv;',
    to: '    return 0; /* MUT: 不排序 */',
    cmd: CMD
  },
  {
    label: '编辑时段校验放宽成 >=（零时长事件重新放行）',
    file: 'src/utils/schedule.ts',
    from: '  return end.isValid() && end.valueOf() > start.valueOf();',
    to: '  return end.isValid() && end.valueOf() >= start.valueOf(); /* MUT */',
    cmd: CMD
  },
  {
    label: 'confirmItem 不回读（写盘失败也报 saved=N）',
    file: 'src/data/confirmItem.ts',
    from: '  const persisted = readPlan();',
    to: '  const persisted = plan; /* MUT: 不读盘，直接信内存 */',
    cmd: CMD
  },
  {
    // 删除分支（#203）追加：云函数把「硬删」改成「只读」⇒ 假删除（返回成功但条目还在）
    label: '云函数删除退化成只读（saved 记了但没删）',
    file: 'cloudfunctions/chat/index.js',
    from: '        await db.collection(\'events\').doc(item.eventId).remove();',
    to: '        await db.collection(\'events\').doc(item.eventId).get(); /* MUT */',
    cmd: CMD
  },
  {
    // 2026-12-10 走查追加：把「非法时间拦下」改回「静默改成 09:00」⇒ 用户设的时间被悄悄替换
    label: '非法时间静默退回 09:00（2026-12-10 的原始缺陷）',
    file: 'src/pages/calendar/index.tsx',
    from: '    const hm = normalizeHm(addTime);',
    to: "    const hm = /^([0-1]?\\d|2[0-3]):[0-5]\\d$/.test(addTime.trim()) ? addTime.trim() : '09:00'; /* MUT */",
    cmd: CMD
  },
  {
    // 2026-12-10 走查追加：去掉落库前的重叠检查 ⇒ 又变成「先写进去、事后只报个数」
    label: '新建不再做冲突预检（退回落库后才提示）',
    file: 'src/pages/calendar/index.tsx',
    from: '    const clash = dayEvents.find((evt) => isOverlap(startTime, undefined, evt.startTime, evt.endTime));',
    to: '    const clash = undefined; /* MUT: 不预检 */',
    cmd: CMD
  }
];
