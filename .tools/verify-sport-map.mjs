/**
 * verify-sport-map.mjs —— 运动「地图 / 多类型 / AI 意见」的行为级门禁（2026-12-10）。
 *
 * 守的是这次新增的四件事，全部**真跑纯逻辑**（esbuild 打包 + vm 执行），不是扫字符串：
 *
 *   SM-1  分类型统计与合计：同一份数据，三类之和 == 合计（次数与公里都相等），
 *         单类型过滤只含该类 —— 「分与合都要真的对」。
 *   SM-2  指标按类型：跑步/健走看配速，骑行看速度；步数只在真有数据时出现，
 *         没有步数**不许**按距离反推步频。
 *   SM-3  补录：步数越界/起终点不成对/0,0 坐标都有明确原因；两点轨迹标成 manual。
 *   SM-4  GPX/TCX 解析：真算距离与时长、无点/单点/超大/非目标格式分别报错、抽稀上限。
 *   SM-5  capability：未查过=checking、服务端不可用=unknown（fail-closed）、
 *         确认未订阅=denied、确认订阅=allowed —— 未知态绝不放行。
 *   SM-6  AI 提示词：只用这条记录的真实数字、**不含任何经纬度**、无分段时明说不要编。
 *   SM-7  地图几何：轨迹落在画布内、比例尺条长在范围内、瓦片数 ≤12 且 key 唯一。
 *   SM-8  静态边界：页面只走 useCapability（不写散判断）、AI 服务无任何 key、
 *         新增文件无硬编码色值。
 *
 * 运行：node .tools/verify-sport-map.mjs
 * 退出码 0 = 全 PASS；1 = 有 FAIL。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'src');

let pass = 0;
let fail = 0;
const failures = [];

function t(name, ok, detail) {
  if (ok) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    failures.push(`${name}${detail ? ` :: ${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? ` :: ${detail}` : ''}`);
  }
}

/** 只把“纯逻辑”打进沙箱：Taro / 云服务 / 权益服务全部用桩替掉 */
const ENTRY = `
export * from '@/data/sport';
export * from '@/utils/trackImport';
export * from '@/utils/sportReviewPrompt';
export * from '@/components/SportMap/geo';
export { resolveCapability, CAPABILITY_TABLE } from '@/services/capabilities';
`;

const STUB_TARO = `
module.exports = {
  default: {
    getStorageSync: () => '',
    setStorageSync: () => undefined,
    showToast: () => Promise.resolve(),
    showModal: () => Promise.resolve({ confirm: true })
  }
};
`;
const STUB_ENTITLEMENT = `
let current = { active: false, expiredAt: null, source: 'none' };
module.exports = {
  readEntitlement: () => current,
  refreshEntitlement: () => Promise.resolve(current),
  __set: (v) => { current = v; }
};
`;

function stubPlugin() {
  return {
    name: 'stub',
    setup(build) {
      build.onResolve({ filter: /^@tarojs\/taro$/ }, () => ({ path: 'taro', namespace: 'stub' }));
      build.onResolve({ filter: /^@\/services\/entitlement$/ }, () => ({ path: 'ent', namespace: 'stub' }));
      build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
        if (args.path === 'taro') return { contents: STUB_TARO, loader: 'js' };
        if (args.path === 'ent') return { contents: STUB_ENTITLEMENT, loader: 'js' };
        return { contents: 'module.exports = {}', loader: 'js' };
      });
    }
  };
}

async function buildSandbox() {
  const built = await esbuild.build({
    stdin: { contents: ENTRY, resolveDir: SRC, sourcefile: 'gate-entry.ts', loader: 'ts' },
    bundle: true,
    format: 'iife',
    globalName: '__M__',
    write: false,
    alias: { '@': SRC },
    plugins: [stubPlugin()],
    nodePaths: [path.join(ROOT, 'node_modules')],
    logLevel: 'silent',
    target: 'es2020'
  });
  const sandbox = { console, process, Date, Math, JSON, Number, String, Array, Object };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'gate.iife.js' });
  return sandbox.__M__;
}

const NOW = new Date('2026-12-10T18:00:00+08:00').getTime();
const HOUR = 3600 * 1000;

function rec(M, over = {}) {
  return {
    id: over.id || 'r1',
    startedAt: over.startedAt !== undefined ? over.startedAt : NOW - 2 * HOUR,
    durationSec: over.durationSec !== undefined ? over.durationSec : 1800,
    distanceM: over.distanceM !== undefined ? over.distanceM : 5000,
    distanceKnown: over.distanceKnown !== undefined ? over.distanceKnown : true,
    samples: over.samples || [],
    source: over.source || 'gps',
    type: over.type || 'run',
    ...(over.steps !== undefined ? { steps: over.steps, stepsSource: 'manual' } : {}),
    ...(over.trackSource ? { trackSource: over.trackSource } : {})
  };
}

/** 匀速 5 km / 25 min 的采样（每 500 m 一个点） */
function straightSamples() {
  const out = [];
  for (let i = 0; i <= 10; i++) {
    out.push({ t: i * 150, d: i * 500, lat: 39.9 + i * 0.002, lng: 116.4 + i * 0.002 });
  }
  return out;
}

async function main() {
  const M = await buildSandbox();
  const S = M;
  console.log('\n── SM-1 分类型统计与合计 ──');
  {
    const runs = [
      rec(S, { id: 'a', type: 'run', distanceM: 5000, startedAt: NOW - 2 * HOUR }),
      rec(S, { id: 'b', type: 'ride', distanceM: 20000, startedAt: NOW - 26 * HOUR }),
      rec(S, { id: 'c', type: 'walk', distanceM: 3000, startedAt: NOW - 50 * HOUR }),
      rec(S, { id: 'd', type: 'run', distanceM: 2000, distanceKnown: false, startedAt: NOW - 74 * HOUR })
    ];
    const w = S.weeklyByType(runs, NOW);
    t('SM-1a 三类各计 1 次（跑步另有 1 次距离未知）', w.byType.run.count === 2 && w.byType.ride.count === 1 && w.byType.walk.count === 1, JSON.stringify(w.byType));
    t('SM-1b 跑步只累计距离已知的 5 km', Math.abs(w.byType.run.km - 5) < 1e-9, String(w.byType.run.km));
    t('SM-1c 合计次数 = 三类次数之和', w.total.count === 4, String(w.total.count));
    t('SM-1d 合计公里 = 三类公里之和（同一份数据）', Math.abs(w.total.km - (w.byType.run.km + w.byType.ride.km + w.byType.walk.km)) < 1e-9, `${w.total.km}`);
    t('SM-1e 单类型过滤只含该类', S.weeklyStat(runs, NOW, 'ride').count === 1 && Math.abs(S.weeklyStat(runs, NOW, 'ride').km - 20) < 1e-9);
    const buckets = S.weekBuckets(runs, NOW, 8, 'run');
    t('SM-1f 周桶按类型过滤后只剩跑步', buckets.reduce((s, b) => s + b.count, 0) === 2, JSON.stringify(buckets.map((b) => b.count)));
    t('SM-1g 周桶合计与周统计一致', Math.abs(buckets.reduce((s, b) => s + b.km, 0) - w.byType.run.km) < 1e-9);
  }

  console.log('\n── SM-1h 连续天数 ──');
  {
    const runs = [
      rec(S, { id: 'x', startedAt: NOW - 2 * HOUR }),
      rec(S, { id: 'y', startedAt: NOW - 26 * HOUR }),
      rec(S, { id: 'z', startedAt: NOW - 50 * HOUR })
    ];
    t('SM-1h 今天+昨天+前天 ⇒ 3 天', S.streakDays(runs, NOW) === 3, String(S.streakDays(runs, NOW)));
    t('SM-1i 隔一天就断（不倒着跳空）', S.streakDays([runs[0], runs[2]], NOW) === 1, String(S.streakDays([runs[0], runs[2]], NOW)));
    t('SM-1j 没有记录 ⇒ 0', S.streakDays([], NOW) === 0);
    t('SM-1k 只看该类型', S.streakDays([rec(S, { id: 'w', type: 'walk', startedAt: NOW - 2 * HOUR })], NOW, 'run') === 0);
  }

  console.log('\n── SM-2 指标按类型 ──');
  {
    const run = rec(S, { type: 'run' });
    const ride = rec(S, { type: 'ride', distanceM: 20000, durationSec: 3600 });
    const walk = rec(S, { type: 'walk', distanceM: 3000, durationSec: 1800 });
    const walkSteps = rec(S, { type: 'walk', distanceM: 3000, durationSec: 1800, steps: 3600 });
    t('SM-2a 跑步主指标是配速', S.metricOf(run).kind === 'pace' && S.metricOf(run).value === 360);
    t('SM-2b 骑行主指标是速度（20 km/1h）', S.metricOf(ride).kind === 'speed' && Math.abs(S.metricOf(ride).value - 20) < 1e-9);
    t('SM-2c 健走主指标是配速', S.metricOf(walk).kind === 'pace' && S.metricOf(walk).value === 600);
    t('SM-2d 没有步数 ⇒ steps/cadence 都是 null（不估）', S.metricOf(walk).steps === null && S.metricOf(walk).cadence === null);
    t('SM-2e 有步数 ⇒ 步频 120 步/分', S.metricOf(walkSteps).steps === 3600 && S.metricOf(walkSteps).cadence === 120);
    t('SM-2f 离谱速度判为 null（不展示假数据）', S.speedKmh(100, 3600) === null);
    t('SM-2g 速度格式一位小数', S.formatSpeed(12.345) === '12.3');
  }

  console.log('\n── SM-3 补录 ──');
  {
    const base = { dateIso: '2026-12-09', minutes: 30, km: 4.2, type: 'walk' };
    const ok = S.buildManualRun('m1', base, NOW);
    t('SM-3a 合法补录带 type', 'record' in ok && ok.record.type === 'walk');
    const badSteps = S.buildManualRun('m2', { ...base, steps: 999999 }, NOW);
    t('SM-3b 步数越界 ⇒ badSteps', 'error' in badSteps && badSteps.error === 'badSteps');
    const onePoint = S.buildManualRun('m3', { ...base, start: { lat: 39.9, lng: 116.4 } }, NOW);
    t('SM-3c 只填一个点 ⇒ badPoint', 'error' in onePoint && onePoint.error === 'badPoint');
    const pair = S.buildManualRun('m4', {
      ...base,
      start: { lat: 39.9, lng: 116.4 },
      end: { lat: 39.91, lng: 116.4 }
    }, NOW);
    t('SM-3d 两点 ⇒ 2 个采样且标 manual', 'record' in pair && pair.record.samples.length === 2 && pair.record.trackSource === 'manual');
    const zero = S.buildManualRun('m5', { ...base, start: { lat: 0, lng: 0 }, end: { lat: 0, lng: 0 } }, NOW);
    t('SM-3e 0,0 视为没填（不生成几内亚湾轨迹）', 'record' in zero && zero.record.samples.length === 0);
    t('SM-3f 补录距离仍是用户自报值（不被两点距离覆盖）', 'record' in pair && pair.record.distanceM === 4200);
  }

  console.log('\n── SM-4 GPX/TCX 导入 ──');
  {
    const gpx = `<?xml version="1.0"?><gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>
      <trkpt lat="39.9000" lon="116.4000"><time>2026-12-09T10:00:00Z</time></trkpt>
      <trkpt lat="39.9000" lon="116.4010"><time>2026-12-09T10:00:30Z</time></trkpt>
      <trkpt lat="39.9010" lon="116.4010"><time>2026-12-09T10:01:30Z</time></trkpt>
    </trkseg></trk></gpx>`;
    const p = S.parseTrackFile(gpx, 'a.gpx');
    t('SM-4a GPX 解析成功且 3 个点', p.ok && p.track.samples.length === 3);
    t('SM-4b 距离由点真算（≈ 85 m + 111 m）', p.ok && p.track.distanceM > 150 && p.track.distanceM < 250, p.ok ? String(p.track.distanceM) : 'fail');
    t('SM-4c 时长取首尾时间（90 秒）', p.ok && p.track.durationSec === 90, p.ok ? String(p.track.durationSec) : 'fail');
    t('SM-4d t 单调且首点 t=0', p.ok && p.track.samples[0].t === 0 && p.track.samples[2].t === 90);

    const tcx = `<?xml version="1.0"?><TrainingCenterDatabase><Activities><Activity Sport="Biking"><Lap><Track>
      <Trackpoint><Time>2026-12-09T10:00:00Z</Time><Position><LatitudeDegrees>39.9</LatitudeDegrees><LongitudeDegrees>116.4</LongitudeDegrees></Position></Trackpoint>
      <Trackpoint><Time>2026-12-09T10:02:00Z</Time><Position><LatitudeDegrees>39.91</LatitudeDegrees><LongitudeDegrees>116.4</LongitudeDegrees></Position></Trackpoint>
      </Track></Lap><TotalSteps>300</TotalSteps></Activity></Activities></TrainingCenterDatabase>`;
    const c = S.parseTrackFile(tcx, 'a.tcx');
    t('SM-4e TCX 解析成功且识别 Sport=Biking', c.ok && c.track.type === 'ride');
    t('SM-4f TCX 的 TotalSteps 被当成步数', c.ok && c.track.steps === 300);

    const noPoints = S.parseTrackFile('<gpx><trk><trkseg></trkseg></trk></gpx>', 'b.gpx');
    t('SM-4g 没有轨迹点 ⇒ no-points', !noPoints.ok && noPoints.reason === 'no-points');
    const one = S.parseTrackFile('<gpx><trkpt lat="39.9" lon="116.4"/></gpx>', 'c.gpx');
    t('SM-4h 只有一个点 ⇒ too-few-points', !one.ok && one.reason === 'too-few-points');
    const bad = S.parseTrackFile('hello world', 'd.txt');
    t('SM-4i 非 GPX/TCX ⇒ unknown-format', !bad.ok && bad.reason === 'unknown-format');
    const big = S.parseTrackFile('x'.repeat(8 * 1024 * 1024 + 10), 'e.gpx');
    t('SM-4j 超大文件 ⇒ too-big', !big.ok && big.reason === 'too-big');

    // 抽稀：1300 个点 → ≤1200，且首尾保留
    const pts = [];
    for (let i = 0; i < 1300; i++) pts.push(`<trkpt lat="${39.9 + i * 1e-5}" lon="116.4"><time>2026-12-09T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z</time></trkpt>`);
    const many = S.parseTrackFile(`<gpx>${pts.join('')}</gpx>`, 'f.gpx');
    t('SM-4k 1300 点抽稀到 ≤1200', many.ok && many.track.samples.length <= 1200 && many.track.samples.length >= 1000, many.ok ? String(many.track.samples.length) : 'fail');
    t('SM-4l 抽稀后首点仍在起点', many.ok && Math.abs(many.track.samples[0].lat - 39.9) < 1e-9);
  }

  console.log('\n── SM-5 capability（fail-closed） ──');
  {
    const inactive = { active: false, expiredAt: null, source: 'server-orders' };
    const active = { active: true, expiredAt: '2027-01-01', source: 'server-orders' };
    const unavailable = { active: false, expiredAt: null, source: 'unavailable' };
    t('SM-5a 没查过 ⇒ checking（不是 allowed）', S.resolveCapability('sport.aiReview', inactive, false).state === 'checking');
    t('SM-5b 服务端不可用 ⇒ unknown', S.resolveCapability('sport.aiReview', unavailable, true).state === 'unknown');
    t('SM-5c 确认未订阅 ⇒ denied', S.resolveCapability('sport.aiReview', inactive, true).state === 'denied');
    t('SM-5d 确认订阅 ⇒ allowed', S.resolveCapability('sport.aiReview', active, true).state === 'allowed');
    t('SM-5e 能力表登记了运动 AI 且要求会员', S.CAPABILITY_TABLE['sport.aiReview'] && S.CAPABILITY_TABLE['sport.aiReview'].requiresPro === true);
  }

  console.log('\n── SM-6 AI 提示词（只用真实数据、不含坐标） ──');
  {
    const r = rec(S, {
      id: 'p1',
      type: 'run',
      distanceM: 5000,
      durationSec: 1500,
      samples: straightSamples(),
      trackSource: 'gps'
    });
    const prompt = S.buildReviewPrompt(r, [r], NOW);
    const body = prompt.userContent;
    t('SM-6a 含真实距离 5.00 公里', body.includes('5.00 公里'));
    t('SM-6b 含真实时长 25:00', body.includes('25:00'));
    t('SM-6c 含真实配速 5\'00"', body.includes(`5'00"`));
    t('SM-6d 含分段（10 个整公里段）', body.includes('第 1 公里'));
    t('SM-6e 不含任何经纬度', !/39\.9/.test(body) && !/116\.4/.test(body), body.slice(0, 80));
    t('SM-6f system 明确禁止套话与编造', prompt.system.includes('不要写') && prompt.system.includes('不许推测'));
    const noTrack = S.buildReviewPrompt(rec(S, { id: 'p2', samples: [] }), [], NOW).userContent;
    t('SM-6g 没有采样时明说不要编分段', noTrack.includes('不要编分段'));
    const noSteps = S.buildReviewPrompt(rec(S, { id: 'p3', type: 'walk' }), [], NOW).userContent;
    t('SM-6h 没有步数时写「未记录」', noSteps.includes('步数：未记录'));
    t('SM-6i 无距离 ⇒ 不值得生成', S.hasAnalyzableData(rec(S, { id: 'p4', distanceKnown: false, distanceM: 0 })) === false);
  }

  console.log('\n── SM-7 地图几何 ──');
  {
    const coords = straightSamples().map((s) => ({ lat: s.lat, lng: s.lng }));
    const layout = S.layoutTrack(coords);
    t('SM-7a 有条轨迹就有布局', !!layout);
    const inBox = layout.pts.every((p) => p.x >= 0 && p.x <= S.MAP_W && p.y >= 0 && p.y <= S.MAP_H);
    t('SM-7b 所有点落在画布内（不会被裁掉）', inBox);
    t('SM-7c 比例尺条长在 48–168 设计单位', layout.scale.units >= 48 && layout.scale.units <= 168, String(layout.scale.units));
    t('SM-7d 比例尺米数是整数档位', [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].includes(layout.scale.meters));
    const tiles = S.tilesFor(layout);
    t('SM-7e 瓦片 ≤12 张', tiles.length > 0 && tiles.length <= 12, String(tiles.length));
    t('SM-7f 瓦片 key 唯一', new Set(tiles.map((x) => x.key)).size === tiles.length);
    t('SM-7g 单点/零点 ⇒ 不画假线（null）', S.layoutTrack([coords[0]]) === null && S.layoutTrack([]) === null);
    const layout2 = S.layoutTrack(coords);
    t('SM-7h 同样的输入得到同样的布局（无随机）', JSON.stringify(layout) === JSON.stringify(layout2));

    /* 比例尺的单位词（2026-12-10 单位口径统一）：几何模块不判断语言，单位由调用方
     * 从 i18n 传进来。用户点出来的缺陷是「中文界面比例尺写 km」—— 那正是这里硬编码的。 */
    const colors = { line: '#123456', start: '#123456', end: '#123456', halo: '#eeeeee' };
    const labelOf = (svg) => {
      const m = /<text[^>]*>([^<]*)<\/text>/.exec(svg);
      return m ? m[1] : '';
    };
    const mBar = layout.scale.meters;
    const num = mBar >= 1000 ? (mBar / 1000).toFixed(mBar % 1000 ? 1 : 0) : String(mBar);
    const zhBar = labelOf(
      S.trackOverlaySvg(layout, [], coords, colors, { band: 'good', kmUnit: '公里', mUnit: '米' })
    );
    t(
      'SM-7i 比例尺用调用方给的单位词（中文 公里 / 米，数字一位不多一位不少）',
      zhBar === `${num} ${mBar >= 1000 ? '公里' : '米'}` && !/(?<![A-Za-z])km(?![A-Za-z])/.test(zhBar),
      `label="${zhBar}" 期望="${num} ${mBar >= 1000 ? '公里' : '米'}"`
    );
    const enBar = labelOf(
      S.trackOverlaySvg(layout, [], coords, colors, { band: 'good', kmUnit: 'km', mUnit: 'm' })
    );
    t(
      'SM-7j 英文界面比例尺写 km / m，且与中文同一套取整口径',
      enBar === `${num} ${mBar >= 1000 ? 'km' : 'm'}`,
      `label="${enBar}"`
    );
    t(
      'SM-7k 不传单位时退回 km / m（既有调用与夹具不炸）',
      labelOf(S.trackOverlaySvg(layout, [], coords, colors, { band: 'good' })) ===
        `${num} ${mBar >= 1000 ? 'km' : 'm'}`
    );
    const b64Of = (s) => S.svgDataUrl(s).split(',').slice(1).join(',');
    t(
      'SM-7l SVG data URL 按 UTF-8 编码（中文单位经 base64 后仍可原样解回，不变乱码）',
      Buffer.from(b64Of('<svg><text>0.5 公里</text></svg>'), 'base64').toString('utf8') ===
        '<svg><text>0.5 公里</text></svg>' &&
        Buffer.from(b64Of('<svg/>'), 'base64').toString('utf8') === '<svg/>',
      Buffer.from(b64Of('<svg><text>0.5 公里</text></svg>'), 'base64').toString('utf8')
    );
  }

  console.log('\n── SM-8 静态边界 ──');
  {
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const page = read('src/pages/sport/index.tsx');
    t('SM-8a 页面用 useCapability 判定会员能力', page.includes("useCapability('sport.aiReview')"));
    t('SM-8b 页面没有散落的会员判断', !/hasProEntitlement|readEntitlement|entitlement\.active/.test(page));
    const ai = read('src/services/sportAi.ts');
    t('SM-8c AI 服务无 key / endpoint', !/(sk-[A-Za-z0-9]{8,}|api[_-]?key|Bearer\s+[A-Za-z0-9])/i.test(ai));
    const newFiles = [
      'src/components/SportMap/index.tsx',
      'src/components/SportMap/index.module.scss',
      'src/components/SportMap/geo.ts',
      'src/utils/trackImport.ts',
      'src/utils/sportReviewPrompt.ts',
      'src/services/capabilities.ts',
      'src/services/sportAi.ts',
      'src/services/sportLocation.ts'
    ];
    const offenders = newFiles.filter((f) => {
      const text = read(f);
      // 允许 1rpx 这类单位里的数字；只抓 #RGB / #RRGGBB / rgb()/hsl() 字面量
      return /#[0-9a-fA-F]{3,8}\b/.test(text) || /\brgba?\(/.test(text);
    });
    t('SM-8d 新增文件没有硬编码色值', offenders.length === 0, offenders.join(','));
    t('SM-8e 地图组件不在首页渲染（只在详情/记录中）', page.includes('<SportMap samples={detail.samples}') && !page.includes('sport.mapPreview'));
  }

  console.log('\n──────────────────────────────────────────────────────────');
  console.log(`${fail === 0 ? 'PASS' : 'FAIL'} ${pass} / ${fail === 0 ? 'FAIL 0' : `FAIL ${fail}`}（共 ${pass + fail} 条断言）`);
  console.log('──────────────────────────────────────────────────────────');
  if (fail > 0) {
    for (const f of failures) console.log(`  ✗ ${f}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('门禁自身失败：', err);
  process.exit(1);
});
