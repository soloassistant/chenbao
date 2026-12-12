#!/usr/bin/env node
/**
 * verify-routes-all.mjs —— 全路由巡检（31 路由 × 两档视口，落盘 + 退出码）
 *
 * 为什么还要一条（既有 `verify:routes` 只打控制台、三档视口、无产物）：
 *   每次审计都要有人**现场写脚本、现场判读**——同一件事重复做，结论却只活在会话里。
 *   本脚本把「逐页整页加载 → 量挂载/错误/溢出/首段文本」固化成一条命令，
 *   产物 routes.json + routes.failures.md 可直接进报告，退出码 = 失败数 > 0 ? 1 : 0。
 *
 * 复用而不是另起一套：
 *   · Chrome 解析走 `.tools/lib/chrome.mjs`（与 verify-routes 同源）
 *   · 测试登录态用 `.tools/cdp-probe-session.js`（审计任务用过的同一份桩）
 *   · 静态服务/会话/截图工具在 `.tools/lib/e2e-harness.mjs`（与 verify-flows 共用）
 *
 * 用法：
 *   node .tools/verify-routes-all.mjs                      # 31 路由 × 390/640，写 .tmp/verify-routes-all/
 *   node .tools/verify-routes-all.mjs --only=briefing,mine # 缩范围
 *   node .tools/verify-routes-all.mjs --width=390          # 只跑一档
 *   node .tools/verify-routes-all.mjs --out=<dir>          # 换产物目录
 *   npm run verify:routes:all
 *
 * 退出码：0 全绿 / 1 有失败 / 2 harness 出错（产物缺失、Chrome 起不来）
 *
 * 判据（故意只判「这页能不能正常加载并排版」，不按正文体量判红绿）：
 *   R1 挂载：可见 taro 节点 ≥ 5 且有可见文字
 *   R2 无 console.error / 未捕获异常
 *   R3 无 4xx/5xx（文档 / 脚本 / 样式 / XHR / Fetch；**图片与字体单独计数、不判红**——
 *      资讯缩略图来自第三方，被防盗链拦是常态，拿它判红会天天假红）
 *   R4 无横向溢出（documentElement.scrollWidth > innerWidth，容差 1px）
 *   R5 没被门禁重定向到登录页（登录墙挡住 = 这一页没测到，不能算通过）
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import {
  openSession,
  dismissOverlays,
  gotoRoute,
  gotoShell,
  waitMounted,
  sleep,
  FIRST_TEXT_EXPR,
  ROOT
} from './lib/e2e-harness.mjs';

const argv = process.argv.slice(2);
const arg = (k) => {
  const hit = argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.slice(k.length + 3) : null;
};

const DIST = path.resolve(arg('dist') || path.join(ROOT, 'dist'));
const OUT = path.resolve(arg('out') || path.join(ROOT, '.tmp', 'verify-routes-all'));
const ONLY = (arg('only') || '').split(',').map((s) => s.trim()).filter(Boolean);
const ONLY_WIDTH = arg('width') ? Number(arg('width')) : null;
const SETTLE_MS = Number(arg('settle') || 4000);

const VIEWPORTS = [
  { w: 390, h: 844, label: '390x844' },
  { w: 640, h: 900, label: '640x900' }
].filter((v) => !ONLY_WIDTH || v.w === ONLY_WIDTH);

/** 路由从 app.config.ts 读，不写死列表（写死的名单在加页面那天就腐烂） */
function routesFromConfig() {
  const src = fs.readFileSync(path.join(ROOT, 'src/app.config.ts'), 'utf8');
  const list = [...src.matchAll(/'pages\/([A-Za-z0-9]+)\/index'/g)].map((m) => m[1]);
  return [...new Set(list)];
}

function readStamp() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(DIST, 'build-stamp.json'), 'utf8'));
    return { head: s.head, builtAt: s.builtAt, dirty: s.dirty };
  } catch {
    return null;
  }
}

function gitHead() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

const HTTP_BAD_TYPES = new Set(['Document', 'Script', 'Stylesheet', 'XHR', 'Fetch', 'Manifest']);
const pad = (s, n) => String(s).padEnd(n);

/**
 * 预热：先完整加载一次简报页，把「冷启动」成本付掉。
 * 为什么需要：冷启动第一次进简报页，内容要到 ~8s 才出现（之后同一个浏览器里 <0.5s），
 * 于是「第一格按 4s 量」必然量到骨架态 —— 那是测量顺序造成的，不是页面坏了。
 */
async function warmUp(cdp, base) {
  await gotoShell(cdp, base);
  await cdp.send('Page.navigate', { url: `${base}/?e2e-warm=1#/pages/briefing/index` });
  await waitMounted(cdp, 15000);
  await sleep(1200);
  await dismissOverlays(cdp);
  // 固定等 9s：冷启动实测内容在 ~8.1s 才出现（骨架态在 0.5~7.5s 之间完全静止，
  // 用「文本不再变化」判据会在 3s 就误判为稳定 —— 实测过，别再用启发式）。
  await sleep(9000);
  return cdp.eval(`(()=>{try{return (document.body.innerText||'').length}catch(e){return -1}})()`);
}

async function main() {
  const t0 = Date.now();
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.error(`✗ 未跑：${DIST} 里没有 index.html（先 npm run build:h5）`);
    process.exit(2);
  }
  const allRoutes = routesFromConfig();
  const routes = ONLY.length ? allRoutes.filter((r) => ONLY.includes(r)) : allRoutes;
  if (!routes.length) {
    console.error(`✗ --only 没有命中任何路由；可用：${allRoutes.join(',')}`);
    process.exit(2);
  }
  fs.mkdirSync(OUT, { recursive: true });

  const session = await openSession({ dist: DIST, width: VIEWPORTS[0].w, height: VIEWPORTS[0].h });
  const { cdp } = session;
  const rows = [];

  try {
    // 冷启动预热（见 warmUp 注释）：不做这一步，第一格一定量到骨架态
    const warmed = await warmUp(cdp, session.base);
    console.log(`预热完成（简报页正文约 ${warmed} 字符），开始逐路由测量`);
    for (const vp of VIEWPORTS) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vp.w,
        height: vp.h,
        deviceScaleFactor: 1,
        mobile: vp.w < 600
      });
      for (const route of routes) {
        const started = Date.now();
        // ⚠️ 清错误袋必须在 about:blank 之后：换页会中止上一页的在途请求，
        //    那些 ERR_ABORTED 事件在清袋之后才到账，会被算到这一页头上（实测 6 条假红）
        await gotoRoute(cdp, session.base, route, {
          beforeNavigate: async () => {
            await sleep(200);
            cdp.reset();
          }
        });
        const mounted = await waitMounted(cdp, 15000);
        // 稳定态：固定 4s 再量。
        // 为什么不用「网络静默」判据：本页数据多半来自**本地 mock**（不产生请求），
        // 空闲判据会在骨架态就提前返回；而冷启动下简报页 2.5s 时还是 34 节点/57 字，
        // 4s 才稳定到 70/415。固定时长在这里比"聪明"的判据更可复现。
        await sleep(SETTLE_MS);
        await dismissOverlays(cdp);
        await sleep(300);

        const measure = () =>
          cdp.evalJson(`(()=>{
          // ⚠️ 只排除 tabBar **自身**（.taro-tabbar__tabbar），不能排除 .taro-tabbar__panel ——
          //    后者是页面正文的容器，排除它会把整页内容一起跳过（实测所有页量到 0 节点）
          const SKIP='[class*="__nav___"],[class*="taro-tabbar__tabbar"],[class*="__splash__"],[class*="consentMask"]';
          const skipped=el=>!!(el.closest&&el.closest(SKIP));
          const vis=el=>{const r=el.getBoundingClientRect();if(r.width<=0||r.height<=0)return false;
            const cs=getComputedStyle(el);if(cs.visibility==='hidden'||cs.display==='none')return false;
            return el.checkVisibility?el.checkVisibility({visibilityProperty:true,opacityProperty:true}):true};
          let nodes=0,chars=0;
          document.querySelectorAll('taro-view-core,taro-text-core').forEach(el=>{
            if(skipped(el))return;
            if(!vis(el))return;nodes++;
            if(el.tagName==='TARO-TEXT-CORE')chars+=(el.innerText||'').trim().length;
          });
          const de=document.documentElement,root=document.querySelector('#container')||document.body;
          const innerW=window.innerWidth;
          let worst=0,worstTag='';
          document.querySelectorAll('taro-view-core,taro-text-core').forEach(el=>{
            const r=el.getBoundingClientRect();if(r.width<=0)return;
            const over=Math.round(r.right-innerW);
            if(over>worst){worst=over;worstTag=el.tagName+'.'+String(el.className||'').slice(0,30)}
          });
          return JSON.stringify({
            nodes,chars,
            title:document.title,
            hash:location.hash,
            overflow:Math.max(0,Math.max(de.scrollWidth,root.scrollWidth||0)-innerW),
            worstOver:worst,worstTag,
            firstText: (${FIRST_TEXT_EXPR})
          });
        })()`);

        let info = await measure();
        // 被重定向的页（目前只有「已登录桩下的登录页」）跳转后还要再加载一次数据：
        // 跳转当口量到的节点数会偏少（实测 34 vs 70），且数据要到第 6 秒才齐 ——
        // 这里按「字数还在涨就再等一拍」收敛，最多多等 3 拍（仅影响这一条路由）。
        const firstHash = info && !info.__error ? info.hash || '' : '';
        if (firstHash && firstHash !== `#/pages/${route}/index`) {
          for (let i = 0; i < 3; i++) {
            await sleep(1200);
            const next = await measure();
            if ((next?.chars || 0) > (info?.chars || 0)) info = next;
            else break;
          }
        }
        const ms = Date.now() - started;
        const infoObj = info && !info.__error ? info : {};
        const measureError = info && info.__error ? info.__error : null;

        const httpBad = cdp.httpErrors.filter((e) => HTTP_BAD_TYPES.has(e.type));
        const httpSoft = cdp.httpErrors.filter((e) => !HTTP_BAD_TYPES.has(e.type));
        // 网络层失败要分本地/外站：
        //   · 本地静态服务的脚本/样式取不到 = 产物坏了 ⇒ 判红；
        //   · 外站 fetch 失败（open-meteo 地名、gh-pages 兜底热点）是**环境**问题，
        //     本机 --no-proxy-server 下必然可能发生 ⇒ 只记账不判红（否则天天假红）。
        const localNetFailures = cdp.loadFailures.filter((f) => f.url.startsWith(session.base));
        const externalNetFailures = cdp.loadFailures.filter((f) => !f.url.startsWith(session.base));
        const redirectedLogin = /#\/pages\/login\/index/.test(infoObj.hash || '');
        const row = {
          route,
          viewport: vp.label,
          ok: mounted && (infoObj.nodes || 0) >= 5 && (infoObj.chars || 0) > 0 && !redirectedLogin,
          ms,
          nodes: infoObj.nodes || 0,
          chars: infoObj.chars || 0,
          title: infoObj.title || '',
          firstText: infoObj.firstText || '',
          hash: infoObj.hash || '',
          consoleErrors: cdp.consoleErrors.slice(0, 5),
          consoleErrorCount: cdp.consoleErrors.length,
          httpErrors: httpBad.slice(0, 5),
          httpErrorCount: httpBad.length,
          httpSoftErrors: httpSoft.length,
          loadFailures: cdp.loadFailures.slice(0, 3),
          localNetFailures: localNetFailures.slice(0, 3),
          externalNetFailureCount: externalNetFailures.length,
          overflowPx: infoObj.overflow || 0,
          worstOver: infoObj.worstOver || 0,
          worstTag: infoObj.worstTag || '',
          redirectedLogin
        };
        row.reasons = [];
        if (measureError) row.reasons.push(`量测表达式抛错：${measureError.slice(0, 160)}`);
        if (!mounted) row.reasons.push('未挂载（可见 taro 节点 < 5）');
        else if (redirectedLogin) row.reasons.push('被门禁重定向到登录页（测试登录态未生效）');
        else if (!row.ok) row.reasons.push(`挂载了但正文为空（节点 ${row.nodes} / 文字 ${row.chars}）`);
        // 登录页在「已登录桩」下会按设计跳走 —— 这不算失败，但必须说清「这一档没渲染登录页」，
        // 否则报告里会把它当成「登录页已验证」。
        if (route === 'login' && /#\/pages\/(?!login)/.test(infoObj.hash || '')) {
          row.note = `已登录桩：登录页按设计跳转到 ${infoObj.hash}`;
        }
        if (row.consoleErrorCount) row.reasons.push(`console.error ×${row.consoleErrorCount}`);
        if (row.httpErrorCount) row.reasons.push(`HTTP 4xx/5xx ×${row.httpErrorCount}（${httpBad[0]?.status} ${String(httpBad[0]?.url || '').split('/').pop()}）`);
        if (row.overflowPx > 1) row.reasons.push(`横向溢出 ${row.overflowPx}px（最宽 ${row.worstTag} +${row.worstOver}）`);
        if (row.localNetFailures.length)
          row.reasons.push(`本地资源失败：${row.localNetFailures[0].error}（${row.localNetFailures[0].type} ${row.localNetFailures[0].url}）`);
        row.pass = row.reasons.length === 0;
        rows.push(row);

        const mark = row.pass ? 'PASS' : 'FAIL';
        console.log(
          `${mark} ${pad(vp.label, 9)} ${pad(route, 20)} ${pad(ms + 'ms', 8)} nodes=${pad(row.nodes, 5)} chars=${pad(row.chars, 5)} ov=${pad(row.overflowPx, 4)} err=${row.consoleErrorCount} http=${row.httpErrorCount}${row.pass ? '' : '  ← ' + row.reasons.join(' / ')}`
        );
      }
    }
  } finally {
    await session.close();
  }

  const durationMs = Date.now() - t0;
  const failures = rows.filter((r) => !r.pass);
  const externalNetTotal = rows.reduce((s, r) => s + (r.externalNetFailureCount || 0), 0);
  const payload = {
    meta: {
      generatedAt: new Date().toISOString(),
      head: readStamp()?.head || null,
      repoHead: gitHead(),
      buildStamp: readStamp(),
      dist: DIST,
      viewports: VIEWPORTS.map((v) => v.label),
      routeCount: routes.length,
      totalCells: rows.length,
      pass: rows.length - failures.length,
      fail: failures.length,
      externalNetFailures: externalNetTotal,
      durationMs,
      durationSec: Math.round(durationMs / 1000),
      judge: {
        R1: '可见 taro 节点 ≥5 且有可见文字',
        R2: 'console.error / 未捕获异常 = 0',
        R3: '文档/脚本/样式/XHR/Fetch 的 4xx/5xx = 0（图片、字体单独计数不判红）',
        R4: 'documentElement.scrollWidth - innerWidth ≤ 1px',
        R5: '未被重定向到登录页',
        note: '外站 fetch 的网络层失败（DNS/网络切换）只记账不判红：本机 --no-proxy-server 下必然可能发生，属于环境而非产物'
      }
    },
    rows,
    failures
  };
  fs.writeFileSync(path.join(OUT, 'routes.json'), JSON.stringify(payload, null, 2), 'utf8');

  const md = [];
  md.push('# 全路由巡检 · 失败清单');
  md.push('');
  md.push(`- 生成时间：${payload.meta.generatedAt}`);
  md.push(`- 产物构建：head=${payload.meta.buildStamp?.head || 'unknown'}${payload.meta.buildStamp?.dirty ? '（dirty 构建）' : ''}`);
  md.push(`- 覆盖：${routes.length} 路由 × ${VIEWPORTS.length} 档（${VIEWPORTS.map((v) => v.label).join(' / ')}）= ${rows.length} 格`);
  md.push(`- 结果：**${payload.meta.pass} 通过 / ${failures.length} 失败**，单次耗时 **${payload.meta.durationSec}s**`);
  md.push(
    `- 外站网络失败（只记账、不判红）：${payload.meta.externalNetFailures} 次（本机无代理时地名服务/热点兜底会失败，属环境）`
  );
  md.push('');
  if (!failures.length) {
    md.push('失败项：无。');
  } else {
    md.push('| 视口 | 路由 | 判红原因 | console | HTTP | 溢出 |');
    md.push('|---|---|---|---|---|---|');
    for (const f of failures) {
      md.push(
        `| ${f.viewport} | \`${f.route}\` | ${f.reasons.join('；').replace(/\|/g, '\\|')} | ${f.consoleErrorCount} | ${f.httpErrorCount} | ${f.overflowPx}px |`
      );
    }
    md.push('');
    md.push('## 逐条明细');
    for (const f of failures) {
      md.push('');
      md.push(`### ${f.viewport} · \`${f.route}\``);
      md.push(`- 挂载：${f.ok ? '是' : '否'}（节点 ${f.nodes} / 文字 ${f.chars}）`);
      md.push(`- 标题：${f.title || '（空）'}`);
      md.push(`- 首段可见文本：${f.firstText || '（无）'}`);
      if (f.consoleErrors.length) {
        md.push('- console（前 5 条）：');
        for (const e of f.consoleErrors) md.push(`  - \`${e.replace(/`/g, "'")}\``);
      }
      if (f.httpErrors.length) {
        md.push('- HTTP（前 5 条）：');
        for (const e of f.httpErrors) md.push(`  - ${e.status} ${e.type} \`${e.url}\``);
      }
      if (f.localNetFailures.length)
        md.push(`- 本地资源失败：${f.localNetFailures.map((x) => `\`${x.error}\` ${x.type} ${x.url}`).join('、')}`);
      if (f.overflowPx > 1) md.push(`- 溢出：${f.overflowPx}px，最宽元素 \`${f.worstTag}\`（+${f.worstOver}）`);
    }
  }
  const noted = rows.filter((r) => r.note);
  if (noted.length) {
    md.push('');
    md.push('## 覆盖说明（不算失败，但也别当成已验证）');
    md.push('');
    for (const r of noted) md.push(`- ${r.viewport} \`${r.route}\`：${r.note}`);
  }
  md.push('');
  md.push('## 复现');
  md.push('');
  md.push('```powershell');
  md.push('npm run build:h5                 # 产物需与源码同版本');
  md.push('npm run verify:routes:all        # 全量；失败时退出码 1');
  md.push(`node .tools/verify-routes-all.mjs --only=${failures[0]?.route || 'briefing'} --width=${failures[0]?.viewport?.split('x')[0] || 390}`);
  md.push('```');
  fs.writeFileSync(path.join(OUT, 'routes.failures.md'), md.join('\n') + '\n', 'utf8');

  console.log('');
  console.log(
    `合计 ${rows.length} 格：PASS ${rows.length - failures.length} / FAIL ${failures.length}，耗时 ${payload.meta.durationSec}s`
  );
  console.log(`产物：${path.join(OUT, 'routes.json')}、${path.join(OUT, 'routes.failures.md')}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((err) => {
  console.error('harness 出错：', err && err.stack ? err.stack : err);
  process.exit(2);
});
