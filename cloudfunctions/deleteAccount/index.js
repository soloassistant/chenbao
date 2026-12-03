const cloud = require('wx-server-sdk');
const crypto = require('crypto');
const maskId = require('./maskId');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

/** 注销账号：删除用户全部数据（F18 合规硬门槛） */
exports.main = async () => {
  const { OPENID } = cloud.getWXContext();
  if (!OPENID) throw new Error('no openid');

  // 注销范围（F18 合规硬门槛）：必须覆盖**所有**按 openid 存储用户数据的集合，漏一个
  // 就等于「已注销」的用户数据仍留在云端。以下集合逐一对照 cloudfunctions/ 下
  // `db.collection(...)` 的实际写入点确认过，均含 openid 字段：
  //   users      login / getUsage / updateSettings / webSearch
  //   events     confirmItem / chat
  //   todos      confirmItem / chat
  //   items      confirmItem / getUsage
  //   briefings  getBriefing（定时 + 首次打开落库）
  //   usage      chat / getUsage / webSearch（LLM 额度账本）
  //   shopping   chat / getBriefing
  //   orders     createOrder
  //   user_prefs    chat savePrefs / getPrefs
  //   user_affinity chat saveAffinity / getAffinity
  //   newsFeedback  webSearch feedback
  //   errors        reportError（崩溃上报：openid / page / stack / extra）
  //   feedback      feedback（用户主动反馈：openid / type / content / contact / page）
  //   moderation_failures chat / extract（内容安全失败留证：openid / textHash，2026-11 新增）
  //   history    早期版本遗留，当前无写入点；保留以清理历史存量，集合不存在时忽略
  //
  // 2026-11-29 补：refund_attempts 也存 openid（退款尝试/审计记录，accepted 状态永久保留），
  //   改前不在注销清单里 ⇒ 注销后 openid 永久留在退款审计文档。
  //   它走**独立分支**而不是上面的数组，原因见下方注释（写入形态让静态对齐扫描器看不见它，
  //   塞进数组会被那条断言判成「写错名字」而假红）。
  //
  // 2026-10 补：原清单**漏了 errors**（reportError 会写 openid/page/stack），等于「注销后崩溃
  // 上报仍留着这个人的身份与页面」。现在由 .tools/verify-cloudfunctions-flow.mjs 的
  // 「注销清单 ↔ 写入点」静态对齐断言守着：任何按 openid 写入的集合没登记在这里，门禁即红。
  const collections = [
    'users',
    'events',
    'todos',
    'items',
    'briefings',
    'usage',
    'shopping',
    'orders',
    'user_prefs',
    'user_affinity',
    'newsFeedback',
    'errors',
    'feedback',
    'moderation_failures',
    'history'
  ];
  // ⚠️ 2026-10-12 修：原来 catch 只 console.warn 就继续，末尾**无条件** `return { code: 0,
  // data: { deleted: true } }` —— 于是任何真实失败（权限被拒 / 超时 / 单集合写入失败）都会被
  // 报告成「已删除全部」。实测：令 orders 访问抛权限错误时，用户的 3 条订单原样保留，
  // 接口仍返回 deleted:true。**这比抛错更糟 —— 用户会以为《隐私政策》承诺的「删除全部数据」完成了。**
  //
  // 但也不能简单地「有 catch 就算失败」：collections 里的 `history` 是早期版本遗留集合，
  // 多数用户根本没有这个集合，那样会让所有老用户都看到「注销失败」。
  // 所以必须**区分「集合不存在」与「真实错误」**，且认不出的错误一律按真实失败处理
  // （宁可多报一次失败，也不能把还在的数据说成已删）。
  const isCollectionMissing = (err) => {
    const code = err && (err.errCode || err.code);
    const msg = String((err && err.message) || err || '');
    return code === -502005 || /collection not exist|集合不存在|not exists/i.test(msg);
  };

  let deleted = 0;
  const failed = [];
  for (const name of collections) {
    try {
      const res = await db.collection(name).where({ openid: OPENID }).remove();
      deleted += (res.stats && res.stats.removed) || 0;
    } catch (err) {
      if (isCollectionMissing(err)) {
        // 集合尚未创建 = 本来就没有数据可删，不算失败
        console.info(`[deleteAccount] collection ${name} not exists, skipped`);
        continue;
      }
      console.error(`[deleteAccount] collection ${name} remove FAILED (${(err && err.code) || 'unknown'})`);
      failed.push(name);
    }
  }

  // 2026-10-31（I1b 清偿）：redeemCodes 的 usedBy 是**数组内成员**（redeemCode 云函数
  // `_.push([OPENID])` 写入），按 openid 的文档删除一条也匹配不到。注销承诺必须覆盖
  // 「我的兑换记录」——用 where(数组字段含本人) + `_.pull` 原子拉除本人；
  // 池文档本身与其他用户的记录原样保留（码池是运营资产，不是个人数据）。
  try {
    const _ = db.command;
    const res = await db
      .collection('redeemCodes')
      .where({ usedBy: OPENID })
      .update({ data: { usedBy: _.pull(OPENID) } });
    deleted += (res.stats && res.stats.updated) || 0;
  } catch (err) {
    if (isCollectionMissing(err)) {
      console.info(`[deleteAccount] collection redeemCodes not exists, skipped`);
    } else {
      console.error(`[deleteAccount] redeemCodes pull FAILED (${(err && err.code) || 'unknown'})`);
      failed.push('redeemCodes');
    }
  }

  // 2026-11-29 补：refund_attempts（退款尝试记录）——改前行为：**不在注销清单里**。
  //   它由 cloudfunctions/refundOrder/index.js 写入，每条文档带 openid；
  //   而 status='accepted' 的记录是**永久保留**的退款审计凭据
  //   （purgeRefundAttempts 只删 180 天前的 failed，pending 是并发锁永不按龄删）。
  //   ⇒ 改前：用户注销后，他发起过的每一笔退款（含已成功的）都还带着他的 openid 留在云端，
  //     与《账号注销与数据删除指引》docs/legal/07 的「删除全部数据」承诺不符。
  //   改后：按 openid 一并删除本人名下的全部退款尝试记录。
  //
  //   ⚠️ 为什么走**独立分支**而不是塞进上面的 collections 数组：
  //     .tools/verify-cloudfunctions-flow.mjs 的「注销清单 ↔ 写入点」静态对齐断言
  //     （caseStaticAlignment）是靠扫「collection(X) 后面紧跟 add/set/update，
  //     且该片段里出现 openid」来判定「这个集合有 openid 写入点」的。
  //     而 refundOrder 写它的形态是
  //       db.collection(ATTEMPTS).add({ data: Object.assign({ _id: meta.refundNo }, meta) })
  //     —— openid 在**调用处**的 meta 里（reserveAttempt({ orderId, openid: OPENID, ... })），
  //     不在这段代码片段内 ⇒ 扫描器扫不到 refund_attempts ⇒ 把它写进 collections 数组
  //     会被那条断言判成「写错名字 / 无任何写入点」而**假红**（实测：382/1）。
  //     独立分支的删除语义与数组里的 remove 完全一致（where({ openid: OPENID }).remove()），
  //     且「集合不存在」照样按「本来就没有数据可删」跳过。
    try {
      const refundRes = await db
        .collection('refund_attempts')
        .where({ openid: OPENID })
        .remove();
      deleted += (refundRes.stats && refundRes.stats.removed) || 0;
    } catch (err) {
      if (isCollectionMissing(err)) {
        console.info(`[deleteAccount] collection refund_attempts not exists, skipped`);
      } else {
        console.error(`[deleteAccount] collection refund_attempts remove FAILED (${(err && err.code) || 'unknown'})`);
        failed.push('refund_attempts');
      }
    }

    // 2026-11-29 补：login_sessions（登录会话记录）。
    //   该集合**按哈希归属**（`openidHash = sha256(openid) 前 32 位`）—— 落库不存身份标识原文。
    //   ⇒ 上面那种 `where({ openid: OPENID })` **删不到它** ⇒ 注销后登录记录会残留
    //      （与《账号注销与数据删除指引》docs/legal/07「删除全部数据」的承诺不符）。
    //   ⇒ 这里按同一哈希口径删除，且**只删自己的**（哈希由服务端从 OPENID 现算，客户端传不了）。
    //   改前行为：本集合根本不在注销覆盖范围内。
    try {
      const ownerHash = crypto.createHash('sha256').update(String(OPENID)).digest('hex').slice(0, 32);
      const sessionRes = await db
        .collection('login_sessions')
        .where({ openidHash: ownerHash })
        .remove();
      deleted += (sessionRes.stats && sessionRes.stats.removed) || 0;
    } catch (err) {
      if (isCollectionMissing(err)) {
        // 集合还没在控制台建（2026-11-29 新增）⇒ 「本来就没有数据可删」⇒ 不算失败。
        console.info(`[deleteAccount] collection login_sessions not exists, skipped`);
      } else {
        console.error(`[deleteAccount] collection login_sessions remove FAILED (${(err && err.code) || 'unknown'})`);
        failed.push('login_sessions');
      }
    }


  // 2026-11-19：OpenID 是用户标识，绝不进日志。只留尾 4 位用于把同一请求的多行日志串起来，
  // 且这 4 位不足以定位到个人；失败原因只写表名，不拼原始异常对象（异常里可能带标识）。
  console.info(
    `[deleteAccount] openid=${maskId(OPENID)} removed=${deleted} failed=${failed.join(',') || 'none'}`
  );
  if (failed.length) {
    // 如实报告部分失败；客户端 services/cloud.ts:313 会把 code!==0 抛成异常 → 页面显示「注销失败」
    return {
      code: -1,
      message: `部分数据删除失败：${failed.join(',')}`,
      data: { deleted: false, removed: deleted, failed }
    };
  }
  return { code: 0, data: { deleted: true, removed: deleted } };
};
