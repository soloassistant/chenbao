/**
 * caie-cover.mjs —— 从 CAIE 卷的**卷首页**派生「时长 / 官方题数 / 总分」（纯函数）。
 *
 * ## 为什么要单独抽一层
 *
 * 这三个数字都会出现在用户能看到的地方（考试时长倒计时、标题里的「入库 N/M 题」）。
 * 手写就会出现「代码里的 50 分钟、卷首写的 45 分钟」这种**静默说错**——
 * 实测 0610 s26 就有一处：卷首写 `45 minutes`，仓库里存的是 50。
 * ⇒ 两个抽取流水线（`extract-caie-mc.mjs` / `extract-official-mc.mjs`）都调这一份实现，
 * 抽不出声明时才退回各自的兜底值。
 *
 * ## 实测到的两种时长形态
 *
 *   · `1 hour 15 minutes`（9700/9701/9702）⇒ 75
 *   · `45 minutes`（0610/0620/0625）⇒ 45
 *
 * ⚠️ 不能用同一条正则分支算：把「45 minutes」按「小时 + 分钟」那套算会变成 2700
 * （实测踩过，见 `extract-official-mc.mjs` 里的同名注释）。
 */

/** 英文数字 → 数字（卷首声明「There are forty questions on this paper」）。 */
export const WORD_NUMBERS = {
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60
};

/**
 * @param {{page:number,lines:string[]}[]} pages 按视觉顺序重建过的页
 * @returns {{durationMin:number|null, declaredQuestions:number|null, declaredTotalMark:number|null}}
 */
export function coverFacts(pages) {
  const first = (pages?.[0]?.lines || []).join('\n');
  const qn = /there are\s+(\w+)\s+questions on this paper/i.exec(first);
  const mk = /the total mark for this paper is\s+(\d+)/i.exec(first);

  let durationMin = null;
  const hm = /(\d+)\s*hours?\s*(\d+)?\s*minutes?/i.exec(first);
  if (hm) durationMin = Number(hm[1]) * 60 + Number(hm[2] || 0);
  else {
    const m = /(\d+)\s*minutes?/i.exec(first);
    if (m) durationMin = Number(m[1]);
  }

  return {
    durationMin,
    declaredQuestions: qn ? (WORD_NUMBERS[String(qn[1]).toLowerCase()] ?? null) : null,
    declaredTotalMark: mk ? Number(mk[1]) : null
  };
}
