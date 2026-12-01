#!/usr/bin/env node
/**
 * context-brief.mjs —— 会话开场摘要（**只读，不写文件**）
 *
 * STATE.md 是入库快照，必然落后一个提交；开新会话时先跑这个拿实时状态，
 * 避免把「STATE 里的旧 HEAD」当成现状。输出控制在 15 行内。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
function gitBin() {
  for (const b of ['git', path.join(os.homedir(), '.local/bin/mingit/cmd/git.exe'), 'C:/Program Files/Git/cmd/git.exe']) {
    try { execFileSync(b, ['--version'], { stdio: 'ignore' }); return b; } catch {}
  }
  throw new Error('找不到 git');
}
const GIT = process.env.GIT_BIN || gitBin();
const git = (args) => execFileSync(GIT, args, { cwd: ROOT, encoding: 'utf8' }).trim();

const head = git(['rev-parse', 'HEAD']);
const subject = git(['log', '-1', '--pretty=%s']);
const branch = (() => { try { const b = git(['rev-parse', '--abbrev-ref', 'HEAD']); return b === 'HEAD' ? '(detached)' : b; } catch { return '(unknown)'; } })();
const dirty = git(['status', '--porcelain']).split('\n').filter(Boolean).length;

let ab = '';
try {
  // A...B 输出「A 独有\tB 独有」= 落后\t领先（第一版写反，单提交实测暴露）
  const [behind, ahead] = git(['rev-list', '--left-right', '--count', 'origin/main...HEAD']).split(/\s+/);
  ab = `领先 ${ahead} / 落后 ${behind}`;
} catch { ab = '无法对比 origin/main'; }

const distIndex = path.join(process.env.CONTEXT_DIST || 'D:/Agent/dist', 'index.html');
let deployed = '未检测（无发布目录）';
if (fs.existsSync(distIndex)) {
  const m = fs.readFileSync(distIndex, 'utf8').match(/app\.[a-f0-9]+\.js/);
  deployed = m ? m[0] : '(未找到 app.*.js)';
}

let stateLag = '';
try {
  const stateHead = (fs.readFileSync(path.join(ROOT, 'docs/context/STATE.md'), 'utf8').match(/^> HEAD：([0-9a-f]{40})$/m) || [])[1];
  if (stateHead) stateLag = `STATE 落后 ${git(['rev-list', '--count', `${stateHead}..HEAD`])} 个提交`;
} catch {}

console.log(`HEAD      ${head.slice(0, 7)}  ${subject}`);
console.log(`分支      ${branch}（相对 origin/main：${ab}）`);
console.log(`工作区    ${dirty} 个未提交条目`);
console.log(`线上      ${deployed}`);
if (stateLag) console.log(`快照      ${stateLag}`);
console.log('最近提交');
for (const l of git(['log', '-3', '--pretty=%h %s']).split('\n')) console.log('  ' + l);
