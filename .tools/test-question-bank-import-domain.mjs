#!/usr/bin/env node
/**
 * test-question-bank-import-domain.mjs —— 题目批量导入的**领域校验**回归。
 *
 * 四类输入各一组断言（JSON 与 CSV 都跑）：
 *   ① 合法（照常导入，不被误伤）  ② 未知学科  ③ 未知知识点  ④ 空值
 * 外加两条落库口不变量：
 *   ⑤ 变体只给规范写法提示，不静默改写（大小写 / 全半角 / 多余空白）
 *   ⑥ 仓储层 importQuestions 自己也必须有白名单（它是导入的落库口，绕过它 = 脏数据进库）
 *
 * 口径：不合格行只拒自己、带行号与字段；合法行照常导入，一条坏数据不让整批失败。
 */
import path from 'node:path';
import vm from 'node:vm';
import esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
let pass = 0, fail = 0;
function assert(name, cond, detail) {
  if (cond) pass++; else fail++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${cond || !detail ? '' : `\n        → ${detail}`}`);
}
async function load(entry) {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, entry)], bundle: true, write: false, format: 'cjs',
    platform: 'node', target: 'node18', logLevel: 'silent'
  });
  const sandbox = { module: { exports: {} }, exports: {}, console };
  vm.runInNewContext(built.outputFiles[0].text, sandbox);
  return sandbox.module.exports;
}
const { importQuestionBank } = await load('src/data/questionBankImport.ts');
const { createQuestionBankRepo } = await load('src/data/questionBankRepo.ts');

const FIXED = '2026-12-13T00:00:00.000Z';
const repoOf = () => createQuestionBankRepo(
  (() => {
    const map = new Map();
    return {
      getStorageSync: (k) => (map.has(k) ? map.get(k) : ''),
      setStorageSync: (k, v) => map.set(k, JSON.parse(JSON.stringify(v)))
    };
  })(),
  { now: () => FIXED }
);
const mk = (patch = {}) => ({
  stem: '计算 $2+3$ 的值。', options: [{ key: 'A', text: '4' }, { key: 'B', text: '5' }],
  type: 'single', answerKey: 'B', examSystem: 'gaokao', board: 'china_moe', subject: '数学',
  level: 'na', knowledgeTags: ['集合与常用逻辑'], difficulty: 1, source: 'import', langCode: 'zh', ...patch
});
const EN = { examSystem: 'igcse', board: 'cie', subject: 'mathematics', level: 'foundation', langCode: 'en', knowledgeTags: ['number'] };
const runJson = (rows) => {
  const repo = repoOf();
  return { repo, res: importQuestionBank(repo, JSON.stringify(rows), { now: () => FIXED }) };
};
const CSV_HEAD = 'id,stem,options,type,answerKey,examSystem,board,subject,level,knowledgeTags,difficulty,langCode';
/** CSV 行号：表头是第 1 行，第一条数据是第 2 行。 */
const csvCell = (subject, tags, tagCol = tags) => [
  CSV_HEAD,
  `,计算 $1+1$ 的值。,A|1;B|2,single,A,gaokao,china_moe,${subject},na,${tagCol},1,zh`
].join('\n');
const runCsv = (text) => {
  const repo = repoOf();
  return { repo, res: importQuestionBank(repo, text, { now: () => FIXED }) };
};

console.log('\n① 合法输入：照常导入，不被误伤');
{
  const { repo, res } = runJson([
    mk({ id: 'qb_ok00000001' }),
    mk({ id: 'qb_ok00000002', stem: '求 $7\\times 8$ 的值。', knowledgeTags: ['数列', '函数与导数'] }),
    mk({ id: 'qb_ok00000003', ...EN, stem: 'What is the value of $3+4$?' })
  ]);
  assert('合法：3 行全部导入、0 拒绝、0 重复', res.imported === 3 && res.rejected.length === 0 && res.duplicates.length === 0, JSON.stringify(res.rejected));
  assert('合法：3 条真的落盘', repo.list().length === 3);
  assert('合法：学科与知识点按原值入库', repo.list()[0].subject === '数学' && repo.list()[0].knowledgeTags[0] === '集合与常用逻辑');
  assert('合法：含空格/多知识点的学科不被改写', repo.list()[1].knowledgeTags.join('|') === '数列|函数与导数');
  const csv = runCsv([
    CSV_HEAD,
    ',计算 $1+1$ 的值。,A|1;B|2,single,A,gaokao,china_moe,数学,na,集合与常用逻辑,1,zh',
    ',求根号九的值。,,fill,3,gaokao,china_moe,数学,na,函数与导数,1,zh'
  ].join('\n'));
  assert('合法（CSV）：2 行全部导入', csv.res.imported === 2 && csv.res.rejected.length === 0, JSON.stringify(csv.res.rejected));
}

console.log('\n① 合法与坏数据混排：坏行只拒自己，好行照常导入');
{
  const { repo, res } = runJson([
    mk({ id: 'qb_mix0000001' }),
    mk({ id: 'qb_mix0000002', subject: '不存在的学科' }),
    mk({ id: 'qb_mix0000003', stem: '求 $9-4$ 的值。' })
  ]);
  assert('混排：3 行里导入 2 行', res.imported === 2 && res.totalRows === 3, `imported=${res.imported}`);
  assert('混排：只拒第 2 行，行号=2', res.rejected.length === 1 && res.rejected[0].row === 2, JSON.stringify(res.rejected));
  assert('混排：库里没有坏行那条 id', !repo.list().some((q) => q.id === 'qb_mix0000002') && repo.list().length === 2);
  assert('混排：没有把整批判失败', res.failedBatches === 0);
}

console.log('\n② 未知学科：拒绝并给行/字段/原因');
{
  const { repo, res } = runJson([mk({ subject: 'physics' })]);
  const r = res.rejected[0];
  assert('未知学科：0 导入', res.imported === 0 && repo.list().length === 0);
  assert('未知学科：row/field/code/layer 四要素齐', r && r.row === 1 && r.field === 'subject' && r.code === 'subject.unknown' && r.layer === 'semantic', JSON.stringify(r));
  assert('未知学科：原因点名体系并列出可选学科', /不属于 gaokao/.test(r.message) && /可选：/.test(r.message) && r.message.includes('数学'), r.message);
  assert('未知学科：不再叠一条 syllabus.unknown 噪音', res.rejected.filter((x) => x.code === 'syllabus.unknown').length === 0, JSON.stringify(res.rejected));
  const csv = runCsv(csvCell('physics', '集合与常用逻辑'));
  assert('未知学科（CSV）：拒绝，行号=2', csv.res.imported === 0 && csv.res.rejected[0]?.row === 2 && csv.res.rejected[0]?.code === 'subject.unknown', JSON.stringify(csv.res.rejected));
}

console.log('\n③ 未知知识点：拒绝并给行/字段/原因');
{
  const { repo, res } = runJson([mk({ knowledgeTags: ['牛顿力学'] })]);
  const r = res.rejected[0];
  assert('未知知识点：0 导入', res.imported === 0 && repo.list().length === 0);
  assert('未知知识点：row/field/code 齐', r && r.row === 1 && r.field === 'knowledgeTags' && r.code === 'knowledgeTags.unknown' && r.layer === 'semantic', JSON.stringify(r));
  assert('未知知识点：原因点名闭集并列出可选', /不在 gaokao:数学 闭集内/.test(r.message) && /可选：/.test(r.message), r.message);
  const multi = runJson([mk({ knowledgeTags: ['集合与常用逻辑', '牛顿力学', '热学'] })]);
  assert('未知知识点：数组里每个坏值各报一条，好值不连坐', multi.res.rejected.length === 2 && multi.res.rejected.every((x) => x.row === 1), JSON.stringify(multi.res.rejected));
  const csv = runCsv(csvCell('数学', '牛顿力学'));
  assert('未知知识点（CSV）：拒绝，行号=2', csv.res.imported === 0 && csv.res.rejected[0]?.row === 2 && csv.res.rejected[0]?.code === 'knowledgeTags.unknown', JSON.stringify(csv.res.rejected));
}

console.log('\n④ 空值：明确拒绝，不静默入库');
{
  const emptySubject = runJson([mk({ subject: '' })]);
  const e1 = emptySubject.res.rejected[0];
  assert('空学科：结构层必填拒绝', emptySubject.res.imported === 0 && e1?.field === 'subject' && e1?.code === 'structure.required', JSON.stringify(e1));
  const emptyTags = runJson([mk({ knowledgeTags: [] })]);
  assert('空知识点（[]）：语义层拒绝', emptyTags.res.imported === 0 && emptyTags.res.rejected[0]?.code === 'knowledgeTags.empty', JSON.stringify(emptyTags.res.rejected));
  const blankTags = runJson([mk({ knowledgeTags: [''] })]);
  assert('空知识点（[\'\']）：归一后仍为空 ⇒ 拒绝', blankTags.res.imported === 0 && blankTags.res.rejected[0]?.code === 'knowledgeTags.empty', JSON.stringify(blankTags.res.rejected));
  const missingTags = runJson([mk({ knowledgeTags: undefined })]);
  assert('缺 knowledgeTags 字段：拒绝', missingTags.res.imported === 0 && missingTags.res.rejected.length === 1);
  for (const [label, text] of [['空学科', csvCell('', '集合与常用逻辑')], ['空知识点', csvCell('数学', '')]]) {
    const { repo, res } = runCsv(text);
    assert(`空值（CSV·${label}）：拒绝且行号=2`, res.imported === 0 && res.rejected[0]?.row === 2 && repo.list().length === 0, JSON.stringify(res.rejected));
  }
}

console.log('\n⑤ 拼写变体：指出规范写法，不静默改写');
{
  const { repo, res } = runJson([mk({ ...EN, subject: 'Mathematics' })]);
  assert('变体学科：拒绝（不自动改成 mathematics）', res.imported === 0 && repo.list().length === 0);
  assert('变体学科：原因给出规范写法', /规范写法是「mathematics」/.test(res.rejected[0]?.message || ''), res.rejected[0]?.message);
  const tag = runJson([mk({ ...EN, knowledgeTags: ['Number'] })]);
  assert('变体知识点：原因给出规范写法', tag.res.imported === 0 && /规范写法是「number」/.test(tag.res.rejected[0]?.message || ''), tag.res.rejected[0]?.message);
  const full = runJson([mk({ ...EN, subject: 'ｍａｔｈｅｍａｔｉｃｓ' })]);
  assert('变体学科：全角写法也指向同一规范值', /规范写法是「mathematics」/.test(full.res.rejected[0]?.message || ''), full.res.rejected[0]?.message);
  const spaced = runJson([mk({ subject: ' 数学 ' })]);
  assert('边界：前后空白按既定规则归一后接受（不是变体拒绝）', spaced.res.imported === 1 && spaced.repo.list()[0].subject === '数学', JSON.stringify(spaced.res.rejected));
}

console.log('\n⑥ 落库口（repo.importQuestions）自身必须有领域白名单');
{
  const good = runJson([mk({ id: 'qb_guard000001' })]).res.candidates[0].question;
  const bad = { ...good, id: 'qb_guard000002', subject: '不存在的学科', knowledgeTags: ['不存在的知识点'] };
  const repo = repoOf();
  const out = repo.importQuestions([bad]);
  assert('直写坏数据：added 为空、rejected 报出该 id', out.added.length === 0 && out.rejected.length === 1 && out.rejected[0].id === 'qb_guard000002', JSON.stringify(out));
  assert('直写坏数据：库里一条都没有', repo.list().length === 0);
  // 学科不合法时不再叠知识点错误（一处原因对应一个字段）；坏知识点单独一次调用验证
  assert('直写坏数据：学科一条原因、不叠 syllabus 噪音', out.rejected[0]?.errors?.length === 1 && out.rejected[0]?.errors?.[0]?.code === 'subject.unknown', JSON.stringify(out.rejected[0]?.errors));
  const tagOnly = repoOf().importQuestions([{ ...good, id: 'qb_guard000003', knowledgeTags: ['不存在的知识点'] }]);
  assert('直写坏数据：知识点越界同样被落库口拒收', tagOnly.added.length === 0 && tagOnly.rejected[0]?.errors?.some((e) => e.code === 'knowledgeTags.unknown'), JSON.stringify(tagOnly.rejected));
  const mixed = repoOf();
  const out2 = mixed.importQuestions([good, bad]);
  assert('同批混排：合法行照常写入、坏行被拒', out2.added.length === 1 && out2.rejected.length === 1 && mixed.list().length === 1, JSON.stringify({ added: out2.added.length, rejected: out2.rejected.length }));
}

console.log(`\n结果: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
