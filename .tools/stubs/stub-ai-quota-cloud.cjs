// 额度链路门禁桩：云端 count 查询（llm_events，kind=chat）
// 只实现 aiQuota.countCloudToday 用到的那条链：
//   from().select({count, head}).eq().gte().lt() → { error, count }
module.exports = {
  getCloudDatabase: async () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          gte: () => ({
            lt: () => Promise.resolve({ error: null, count: Number(globalThis.__CLOUD_COUNT__ || 0) })
          })
        })
      })
    })
  })
};
