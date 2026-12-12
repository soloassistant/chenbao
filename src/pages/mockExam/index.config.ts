export default definePageConfig({
  // 2026-12-09 视觉审计 V-20：题库/模考的浏览器标题停留在上一页（「记账」/「语言学习」）。
  // H5 的 document.title 取自页面 config；本页此前没有 config，标题就沿用上一个实例。
  navigationBarTitleText: '模拟考试',
  navigationBarBackgroundColor: '#FFF3EC',
  backgroundColor: '#F7F8FA'
});
