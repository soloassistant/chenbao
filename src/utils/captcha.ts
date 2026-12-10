/**
 * 腾讯云验证码（天御）接线层（2026-11-01 建，2026-12-10 改配置化 + 失败即拦）。
 *
 * 为什么存在：发码接口在平台侧且未登录可调（2026-10-31 探针实测：未登录 POST
 * /v1/verification → 200 发码）——短信轰炸烧的是真金白银的短信余额。
 * 本层是**前端门槛**：发码前先过一次人机验证。
 *
 * ⚠️ 诚实边界（三条，别拿它当硬防线）：
 *   ① 它挡不住绕过页面直接打接口的脚本——硬防线必须平台在 /v1/verification
 *      服务端按 IP 限流 + 校验票据（本仓库改不了，对接说明见
 *      docs/平台侧-发码接口-限流与票据校验-对接说明-2026-12-10.md）；
 *   ② 本应用没有自有后端，票据无法做服务端二次校验（平台 verification 接口
 *      也不收票据），所以 ticket 只在本端消费（发码前必须先持有），**不等于票据已验证**；
 *   ③ 小程序端不生效（那里没有短信通道，身份由微信提供）。
 *
 * 配置位：环境变量 `TARO_APP_CAPTCHA_APPID`（构建期由 config/index.ts 的 defineConstants
 * 注入）。为空 = 功能**完全关闭**，登录页行为与未接线时逐字节一致。
 * 申请：https://console.cloud.tencent.com/captcha（免费额度每月 1 万次），AppId 是数字串。
 *
 * 降级策略（2026-12-10 重新判断，**与 2026-11-01 版相反**）：
 * 脚本下载失败 / 控件异常 ⇒ **不发码**（fail-closed），并给用户一句能看懂的话 + 可重试的机会。
 * 理由见 ensureCaptchaPassed 的注释；一句话：旧版「静默放行」等于把
 * 「装个广告拦截插件」变成「无限发码」，而且违反本项目「降级必须留痕、不许静默成功」的纪律。
 */

const CAPTCHA_APPID = (process.env.TARO_APP_CAPTCHA_APPID || '').trim();
const SCRIPT_SRC = 'https://turing.captcha.qcloud.com/TCaptcha.js';
const isH5 = process.env.TARO_ENV === 'h5';

/** 脚本下载超时。**没有它，网络黑洞会让 Promise 永不 settle** ⇒ 按钮点了没反应、
 *  没有报错、也没有机会重试（与本项目 2026-12-01 排查的「会话检查永不 settle」同一类缺口）。 */
const SCRIPT_TIMEOUT_MS = 8000;
/** 滑块停留超时：用户放着不解时自愈，不把一次发码请求永远挂在一个未 settle 的 Promise 上。 */
const CHALLENGE_TIMEOUT_MS = 150_000;

export function captchaEnabled(): boolean {
  return isH5 && CAPTCHA_APPID !== '';
}

/**
 * 闸门结果。**必须区分两种失败**：
 *   · cancelled   —— 用户自己关掉滑块 / 超时没解，静默返回（用户知道自己在干什么）；
 *   · unavailable —— 脚本没下载下来 / 控件构造失败，调用方**必须说话**，
 *                    否则用户看到的是「点了没反应」，会以为号码错了或网络没连。
 */
export type CaptchaOutcome = { ok: true } | { ok: false; reason: 'cancelled' | 'unavailable' };

let scriptPromise: Promise<void> | null = null;
/** 同一时刻只允许一个挑战。连点两次「获取验证码」会开两个滑块 —— 60s 倒计时是**发码成功后**
 *  才起的，两次点击都会通过前置判断，最坏各发一条短信。第二次调用直接按「用户没验」处理：
 *  静默返回，不另开控件。（超时兜底保证这个标记一定会被清掉，不会永久锁死。） */
let challengeOpen = false;

function loadTcaptchaScript(): Promise<void> {
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise<void>((resolve, reject) => {
    const w = window as unknown as { TencentCaptcha?: unknown };
    if (w.TencentCaptcha) {
      resolve();
      return;
    }
    let settled = false;
    const s = document.createElement('script');
    const fail = (why: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      scriptPromise = null; // 允许下次点击重试（不缓存一次失败）
      reject(new Error(why));
    };
    const timer = setTimeout(() => fail('tcaptcha-script-timeout'), SCRIPT_TIMEOUT_MS);
    s.src = SCRIPT_SRC;
    s.async = true;
    s.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    s.onerror = () => fail('tcaptcha-script-failed');
    document.head.appendChild(s);
  });
  return scriptPromise;
}

interface TencentCaptchaResult {
  /** 0 = 验证通过；非 0 = 用户关闭/验证失败 */
  ret: number;
  ticket: string;
  randstr: string;
}
type TencentCaptchaCtor = new (
  appid: string,
  callback: (r: TencentCaptchaResult) => void
) => { show: () => void; destroy: () => void };

/**
 * 发码前的人机验证闸。`ok: true` = 放行（配置位关闭；或用户真的验过了）。
 *
 * **失败一律不放行**（2026-12-10 决策）。依据：
 *  1. 它是「发码前必须持有 ticket」的唯一执行点。放行 = 没有任何人机步骤也能发短信，
 *     那么「装广告拦截 / 屏蔽 turing.captcha.qcloud.com」就是一条稳定的绕过路径 ——
 *     攻击者本来就不需要走页面，但浏览器自动化是低成本的那一类，不该白送。
 *  2. 静默放行违反本项目既定纪律：「降级必须 markDegraded 并在页面挂提示，不许静默成功」
 *     （MEMORY.md 技术事实）。旧版只在 console.error 留一行，用户与运营都看不见。
 *  3. 放行省的只是「少数网络不好的人多点一次」，代价是「保护默认失效且无人知晓」——
 *     后者要运营主动翻日志才发现，前者有明确的重试路径。
 *  代价必须写清：Tencent 域名在个别网络（代理/广告拦截）下不可达时，**短信通道会被堵**；
 *  密码登录不受影响（不发码）。这是刻意取舍：宁可让少量用户重试或换密码登录，
 *  也不让发码门槛在无人知晓的情况下变成摆设。
 */
export async function ensureCaptchaPassed(): Promise<CaptchaOutcome> {
  if (!captchaEnabled()) return { ok: true };
  if (challengeOpen) return { ok: false, reason: 'cancelled' };
  challengeOpen = true;
  try {
    await loadTcaptchaScript();
  } catch (err) {
    // 不打印 AppId / ticket；只留失败类型，便于排查「是超时还是 404/被拦」
    console.error('[captcha] TCaptcha.js 加载失败，本次不发码（fail-closed）:', err);
    challengeOpen = false;
    return { ok: false, reason: 'unavailable' };
  }
  const w = window as unknown as { TencentCaptcha?: TencentCaptchaCtor };
  const Ctor = w.TencentCaptcha;
  if (typeof Ctor !== 'function') {
    console.error('[captcha] TCaptcha.js 已加载但没有 TencentCaptcha 构造器，本次不发码');
    challengeOpen = false;
    return { ok: false, reason: 'unavailable' };
  }
  return new Promise<CaptchaOutcome>((resolve) => {
    let done = false;
    let captcha: { show: () => void; destroy: () => void } | null = null;
    const finish = (out: CaptchaOutcome) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      challengeOpen = false;
      resolve(out);
    };
    // 先挂超时再 show()：mock 或极快回调在 show() 内同步触发时也不会留下悬挂的定时器
    const timer = setTimeout(() => {
      try {
        captcha?.destroy();
      } catch {
        /* 控件可能已自行销毁，不影响结果 */
      }
      finish({ ok: false, reason: 'cancelled' });
    }, CHALLENGE_TIMEOUT_MS);
    try {
      captcha = new Ctor(CAPTCHA_APPID, (r) => {
        // 官方契约：ret === 0 且带 ticket 才算通过。缺 ticket 的「0」不放行。
        finish(r && r.ret === 0 && !!r.ticket ? { ok: true } : { ok: false, reason: 'cancelled' });
      });
      captcha.show(); // 官方契约：构造后必须显式 show() 才弹出滑块
    } catch (err) {
      console.error('[captcha] 控件异常，本次不发码（fail-closed）:', err);
      finish({ ok: false, reason: 'unavailable' });
    }
  });
}
