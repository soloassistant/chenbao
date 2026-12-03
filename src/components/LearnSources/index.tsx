import { View, Text } from '@tarojs/components';
import Taro from '@tarojs/taro';
import { useT } from '@/store/language';
import { CLASSROOM_AVAILABLE, CLASSROOM_ENTRY_URL } from '@/config/partners';
import { resolveCourseMeta } from '@/utils/learnSources';
import styles from './index.module.scss';

/**
 * 学习页的「更多学习来源」区块：Plus 升级层（语桥）+ **晨报课堂**（自有）。
 *
 * 这里**只做入口，不读任何学习进度**：LX 的打卡/掌握数只有 pages/learn 上方那一份，
 * 把语桥或课堂的进度塞进同一个列表就会变成「两套进度」，verify-learn-sources 会判红。
 *
 * 2026-11-27：课堂从「外部产品的跳转」改成**本仓自有的同源子页**（/classroom/index.html）：
 * 它的代码已复制进 src/classroom/、去掉外部品牌、云环境改接晨报自己的
 * ⇒ 用的就是晨报账号与晨报云环境的 LLM。小程序端没有耐久地址 ⇒ 如实说不可用，不给失效链接。
 */
function LearnSources() {
  const t = useT();
  // 课堂是自有页面，但课程元数据接口还没接 ⇒ 先走兜底文案，失败也必须回落，不能留空卡
  const course = resolveCourseMeta(null, {
    title: t('partner.classroomTitle'),
    intro: t('learn.courseIntro'),
    duration: t('learn.courseDuration'),
    source: t('learn.courseSourceNote')
  });

  const openMembership = () => {
    Taro.navigateTo({ url: '/pages/membership/index' }).catch(() => {
      Taro.showToast({ title: t('learn.plusFail'), icon: 'none' });
    });
  };

  const openClassroom = () => {
    if (!CLASSROOM_AVAILABLE) {
      // 小程序端：不能内嵌网页、也没有可复制的耐久地址 ⇒ 如实说明
      Taro.showToast({ title: t('partner.classroomUnsupported'), icon: 'none', duration: 3000 });
      return;
    }
    // 同源子页：整页跳转（不是 SPA 路由），否则会被 Taro 路由接管
    if (typeof window !== 'undefined' && window.location) {
      window.location.assign(CLASSROOM_ENTRY_URL);
      return;
    }
    Taro.showToast({ title: t('partner.classroomOpenFail'), icon: 'none' });
  };

  return (
    <View className='learn-sources'>
      <View className={styles.head}>
        <Text className={styles.headTitle}>{t('learn.sourcesTitle')}</Text>
        <Text className={styles.headDesc}>{t('learn.sourcesDesc')}</Text>
      </View>

      {/* Plus 升级层：语桥代码尚未合并，只有入口与说明，不展示任何课程进度 */}
      <View className={`${styles.card} learn-plus-card`} onClick={openMembership}>
        <Text className={styles.icon}>✨</Text>
        <View className={styles.main}>
          <Text className={styles.title}>{t('learn.plusTitle')}</Text>
          <Text className={styles.desc}>{t('learn.plusDesc')}</Text>
        </View>
        <Text className={styles.badge}>{t('learn.plusBadge')}</Text>
      </View>

      {/* 晨报课堂：同源子页（H5）。不承诺「进度并入上方统计」——课堂的数据在自己的表里 */}
      <View className={`${styles.courseCard} learn-course-card`} onClick={openClassroom}>
        <View className={styles.courseTop}>
          <Text className={styles.icon}>🎓</Text>
          <View className={styles.main}>
            <Text className={styles.title}>{course.title}</Text>
            <Text className={styles.desc}>{course.intro}</Text>
          </View>
          <Text className={styles.badge}>{CLASSROOM_AVAILABLE ? t('partner.classroomOpen') : t('partner.classroomUnsupportedShort')}</Text>
        </View>
        <View className={styles.metaRow}>
          <Text className={`${styles.metaChip} learn-course-duration`}>{course.duration}</Text>
          <Text className={`${styles.metaChip} learn-course-source`}>{course.source}</Text>
        </View>
      </View>
    </View>
  );
}

export default LearnSources;
