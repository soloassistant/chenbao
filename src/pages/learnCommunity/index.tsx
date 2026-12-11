import { useEffect, useState } from 'react';
import { View, Text, Textarea, Input, Button } from '@tarojs/components';
import Taro from '@tarojs/taro';
import dayjs from 'dayjs';
import classnames from 'classnames';
import { getAchievements, getLearnerName, setLearnerName, Achievement } from '@/utils/achievements';
import { readLearnStore, getStreak } from '@/utils/learn';
import { LEARN_LANGS } from '@/data/learn';
import SubPageHeader from '@/components/SubPageHeader';
import FlowNextSteps from '@/components/FlowNextSteps';
import { useT, useLanguageStore } from '@/store/language';
import { pressableProps } from '@/utils/a11y';
import { guardUserText } from '@/utils/userTextGuard';
import { fromNow } from '@/utils/date';
import { avatarInitial } from '@/utils/avatarInitial';
import { themeModeClass, useThemeMode } from '@/store/theme';
import styles from './index.module.scss';

/** H5：learnCommunityStore 在 SYNC_KEYS 里，会同步到用户自己的云端账号（RLS 隔离）；
 *  小程序端只写本机 storage。文案按端如实区分，不要再说「云同步未开放/暂存本机」。 */
const isH5 = process.env.TARO_ENV === 'h5';

/** 社区动态（本地持久化 + 种子示例） */
interface Post {
  id: string;
  name: string;
  langName: string;
  text: string;
  at: string;
  likes: number;
  liked: boolean;
  mine: boolean;
  /** 内置示例内容：必须在条目级渲染「示例」徽章，不能和真实用户动态混在一起不标注 */
  sample?: boolean;
}

const COMMUNITY_STORE_KEY = 'learnCommunityStore';

/** 种子示例动态：展示社区氛围，真实发帖后排在前面 */
function seedPosts(lang: 'zh' | 'en'): Post[] {
  const en = lang === 'en';
  const now = Date.now();
  return [
    {
      id: 'seed-1',
      name: en ? 'Yuzu' : '柚子同学',
      langName: en ? 'Japanese' : '日语',
      text: en
        ? 'N5 greetings checked in ✅ Used こんにちは at a convenience store and the clerk actually replied!'
        : 'N5 寒暄课打卡 ✅ こんにちは已经在便利店用上了，店员真的会回你！',
      at: dayjs(now - 3 * 3600 * 1000).toISOString(),
      likes: 12,
      liked: false,
      mine: false,
      sample: true
    },
    {
      id: 'seed-2',
      name: 'Kevin',
      langName: en ? 'English' : '英语',
      text: en
        ? 'Finished the A2 ordering course and recommended dishes to a foreign colleague yesterday 🥳'
        : 'A2 餐厅点餐课学完，昨天给外国同事推荐了菜单，成就感和实用性双达标 🥳',
      at: dayjs(now - 26 * 3600 * 1000).toISOString(),
      likes: 8,
      liked: false,
      mine: false,
      sample: true
    },
    {
      id: 'seed-3',
      name: 'momo',
      langName: en ? 'Korean' : '韩语',
      text: en
        ? '5-day streak! Remembered 티켓 and 환승 — testing them on the Seoul metro next week 🚇'
        : '连续打卡 5 天！티켓和환승记住了，下周去首尔地铁实测 🚇',
      at: dayjs(now - 2 * 24 * 3600 * 1000).toISOString(),
      likes: 21,
      liked: false,
      mine: false,
      sample: true
    }
  ];
}

/** 示例帖归一化：上一版会把种子帖随用户发帖一起写进 storage，那批老数据没有 sample 字段，
 *  按 id 前缀补标，避免老用户看到「没有徽章的假动态」。 */
function markSamples(list: Post[]): Post[] {
  return list.map((p) =>
    p && (p.sample === true || String(p.id).startsWith('seed-')) ? { ...p, sample: true } : p
  );
}

interface CommunityStore {
  posts: Post[];
}

function readCommunity(): CommunityStore {
  try {
    const raw = Taro.getStorageSync(COMMUNITY_STORE_KEY);
    if (raw && Array.isArray(raw.posts)) {
      return { posts: markSamples(raw.posts) };
    }
  } catch (err) {
    console.warn('[learnCommunity] read failed:', err);
  }
  return { posts: seedPosts(useLanguageStore.getState().lang) };
}

function writeCommunity(store: CommunityStore) {
  try {
    Taro.setStorageSync(COMMUNITY_STORE_KEY, store);
  } catch (err) {
    console.warn('[learnCommunity] write failed:', err);
  }
}

/** 深色下把数据里的深色 accent 提亮（原值是按白底挑的） */
function tagAccent(hex: string, dark: boolean): string {
  if (!dark) return hex;
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const mix = (c: number) => Math.round(c + (255 - c) * 0.55);
  return `#${[mix((n >> 16) & 255), mix((n >> 8) & 255), mix(n & 255)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function LearnCommunityPage() {
  const { resolved } = useThemeMode();
  const t = useT();
  const { lang: uiLang } = useLanguageStore();
  const [achievements, setAchievements] = useState<Achievement[]>([]);
  const [posts, setPosts] = useState<Post[]>([]);
  const [draft, setDraft] = useState('');
  const [name, setName] = useState('我');
  const [editingName, setEditingName] = useState(false);
  const [streak, setStreak] = useState(0);
  const activeLang = readLearnStore().activeLang || 'en';
  const lang = LEARN_LANGS.find((l) => l.id === activeLang) || LEARN_LANGS[0];

  const refresh = () => {
    setAchievements(getAchievements());
    setPosts(readCommunity().posts);
    setStreak(getStreak());
    setName(getLearnerName());
  };

  useEffect(refresh, []);

  const unlocked = achievements.filter((a) => a.unlockedAt).length;

  const submitPost = async () => {
    const text = draft.trim();
    if (!text) {
      Taro.showToast({ title: t('community.empty'), icon: 'none' });
      return;
    }
    const body = text.slice(0, 200);
    // A03：社区正文是公开面；block 不落库、保留草稿，warn 可确认后发布。
    const ok = await guardUserText(body, 'community', uiLang, {
      keepLabel: uiLang === 'zh' ? '仍然发布' : 'Post anyway'
    });
    if (!ok) return;
    const post: Post = {
      id: `p-${Date.now()}`,
      name: getLearnerName(),
      langName: lang.name,
      text: body,
      at: new Date().toISOString(),
      likes: 0,
      liked: false,
      mine: true
    };
    const next = [post, ...posts].slice(0, 50);
    setPosts(next);
    writeCommunity({ posts: next });
    setDraft('');
    Taro.showToast({
      title: t(isH5 ? 'community.postedH5' : 'community.postedWeapp'),
      icon: 'success'
    });
  };

  const toggleLike = (id: string) => {
    const next = posts.map((p) =>
      p.id === id ? { ...p, liked: !p.liked, likes: p.likes + (p.liked ? -1 : 1) } : p
    );
    setPosts(next);
    writeCommunity({ posts: next });
  };

  const saveName = async () => {
    const next = (name || '我').trim().slice(0, 12) || '我';
    // A02：学习昵称会出现在社区头部/帖子作者；block 时留在编辑态让用户改。
    const ok = await guardUserText(next, 'learnNickname', uiLang, {
      keepLabel: uiLang === 'zh' ? '仍然使用' : 'Use anyway'
    });
    if (!ok) {
      setEditingName(true);
      return;
    }
    setEditingName(false);
    setLearnerName(next);
    setName(getLearnerName());
  };

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))}>
        <SubPageHeader fallbackUrl='/pages/learn/index' />
        {/* 页内回路（2026-11-28 独立复核发现）：
            SubPageHeader 只在 H5 渲染（weapp 端 return null）⇒ 小程序端这页没有任何回到学习的入口，
            只能靠系统导航栏返回。挂上「接下来」后两端都有回路，且回路由流程图统一驱动。
            2026-12-10（全站走查）：降级为一行 chip —— 只有「学习」一个目标，且它是返回而非下一步；
            原来的带标题卡片挂在页首（实测 top=69，位于身份卡之前），比内容还抢眼。 */}
        <FlowNextSteps from='learnCommunity' compact />
      {/* 头部：学习身份 + 成就进度 */}
      <View className={styles.headCard} style={{ background: lang.accent }}>
        <View className={styles.headRow}>
          {editingName ? (
            <Input
              className={styles.nameInput}
              value={name}
              maxlength={12}
              focus
              onInput={(e) => setName(e.detail.value)}
              onBlur={saveName}
            />
          ) : (
            <Text className={styles.headName} onClick={() => setEditingName(true)}>
              {name} ✎
            </Text>
          )}
          <Text className={styles.headStreak}>
            🔥 {streak} {t('community.streakUnit')}
          </Text>
        </View>
        <Text className={styles.headSub}>
          {t('community.unlockedTip', { unlocked, total: achievements.length })}
        </Text>
      </View>

      {/* 成就徽章墙 */}
      <View className={styles.sectionCard}>
        <Text className={styles.sectionTitle}>🏅 {t('community.badgeTitle')}</Text>
        <View className={styles.badgeGrid}>
          {achievements.map((a) => (
            <View
              key={a.id}
              className={classnames(styles.badge, a.unlockedAt && styles.badgeOn)}
            >
              <Text className={styles.badgeIcon}>{a.icon}</Text>
              <Text className={styles.badgeName}>{a.name}</Text>
              <Text className={styles.badgeDesc}>{a.unlockedAt ? a.desc : `${a.progress}%`}</Text>
            </View>
          ))}
        </View>
      </View>

      {/* 打卡墙：发帖 + 动态流 */}
      <View className={styles.sectionCard}>
        <Text className={styles.sectionTitle}>📣 {t('community.wallTitle')}</Text>
        {/* 条目级标注的页内说明：仅标记不够，要告诉用户「示例」是什么意思 */}
        <Text className={styles.sampleNote}>{t('community.sampleNote')}</Text>
        <Textarea
          className={styles.postInput}
          value={draft}
          maxlength={200}
          placeholder={t('community.postPlaceholder')}
          onInput={(e) => setDraft(e.detail.value)}
        />
        <View className={styles.postActions}>
          <Text className={styles.postLangTag} style={{ color: tagAccent(lang.accent, resolved === 'dark'), borderColor: tagAccent(lang.accent, resolved === 'dark') }}>
            {lang.name}
          </Text>
          <Button className={styles.postButton} onClick={submitPost}>
            {t('community.postButton')}
          </Button>
        </View>
        {posts.map((p) => (
          <View
            key={p.id}
            className={classnames(styles.postItem, p.sample && styles.postItemSample)}
          >
            <View className={styles.postAvatar}>
              <Text>{avatarInitial(p.name)}</Text>
            </View>
            <View className={styles.postBody}>
              <View className={styles.postMeta}>
                <Text className={styles.postName}>{p.name}</Text>
                <Text className={styles.postLang}>· {p.langName}</Text>
                <Text className={styles.postTime}>{fromNow(p.at)}</Text>
                {p.sample && (
                  <Text className={styles.sampleBadge}>{t('community.sampleBadge')}</Text>
                )}
              </View>
              <Text className={styles.postText}>{p.text}</Text>
              <View
                className={classnames(styles.likeRow, p.liked && styles.likeOn)}
                onClick={() => toggleLike(p.id)}
                {...pressableProps(t('community.likeAction'))}
              >
                <Text>{p.liked ? '❤️' : '🤍'}</Text>
                <Text className={styles.likeCount}>{p.likes}</Text>
              </View>
            </View>
          </View>
        ))}
      </View>

      <View className={styles.footer}>
        <Text className={styles.footerText}>
          {t(isH5 ? 'community.cloudNoteH5' : 'community.cloudNoteWeapp')}
        </Text>
      </View>
    </View>
  );
}

export default LearnCommunityPage;
