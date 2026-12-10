/**
 * 保险箱导入的**写入前**内容检查（C01 旁路的收口）。
 *
 * 为什么不能只在表单上拦：
 *   一份手工编辑的 JSON 可以绕过 prefs/learnCommunity 的保存按钮，直接写
 *   `learnNickname` / `learnCommunityStore` / `user-settings`。这里在
 *   `planVaultImport` 之前把不通过的内容剔掉，非法内容不会进入合并计划，也就不会落库。
 *
 * 不静默：每剔除一处都返回一条 `dropped`，prefs 页面把它并入现有的逐键导入报告。
 * 不改用户本机已有数据：只过滤“备份里要导入的内容”，本机旧数据原样保留。
 */
import { screenUserText } from '../contentSafety';

export interface VaultDroppedItem {
  key: string;
  detail: string;
}

export interface VaultScreenResult {
  values: Record<string, unknown>;
  dropped: VaultDroppedItem[];
}

export function screenVaultContent(values: Record<string, unknown>): VaultScreenResult {
  const out: Record<string, unknown> = { ...values };
  const dropped: VaultDroppedItem[] = [];

  // A01 昵称也在 SYNC_KEYS 的 user-settings 里；导入同样要过检查。
  const settings = out['user-settings'];
  if (settings && typeof settings === 'object' && !Array.isArray(settings)) {
    const next = { ...(settings as Record<string, unknown>) };
    if (typeof next.nickname === 'string' && next.nickname.trim()) {
      if (screenUserText(next.nickname, 'nickname').action !== 'pass') {
        delete next.nickname;
        dropped.push({ key: 'user-settings', detail: '昵称含敏感词，已跳过该字段' });
      }
    }
    out['user-settings'] = next;
  }

  // A02 学习昵称
  if (typeof out.learnNickname === 'string' && out.learnNickname.trim()) {
    if (screenUserText(out.learnNickname, 'learnNickname').action !== 'pass') {
      delete out.learnNickname;
      dropped.push({ key: 'learnNickname', detail: '学习昵称含敏感词，未导入' });
    }
  }

  // A03 社区动态：逐条检查正文与作者名；只剔除不通过的那几条。
  const store = out.learnCommunityStore;
  if (store && typeof store === 'object' && Array.isArray((store as { posts?: unknown }).posts)) {
    const source = (store as { posts: unknown[] }).posts;
    const kept: unknown[] = [];
    let rejected = 0;
    for (const post of source) {
      if (!post || typeof post !== 'object') {
        kept.push(post);
        continue;
      }
      const p = post as { text?: unknown; name?: unknown };
      const textOk = typeof p.text !== 'string' || screenUserText(p.text, 'community').action === 'pass';
      const nameOk = typeof p.name !== 'string' || screenUserText(p.name, 'community').action === 'pass';
      if (textOk && nameOk) kept.push(post);
      else rejected += 1;
    }
    out.learnCommunityStore = { ...(store as Record<string, unknown>), posts: kept };
    if (rejected > 0) {
      dropped.push({ key: 'learnCommunityStore', detail: `${rejected} 条社区动态含敏感词，未导入` });
    }
  }

  return { values: out, dropped };
}
