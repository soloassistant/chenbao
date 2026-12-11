import { View, Text } from '@tarojs/components';
import { useT } from '@/store/language';
import { backToSearch, type SearchFocus } from '@/utils/searchFocus';

const barStyle = {
  padding: '10px 16px',
  background: 'var(--brand-soft, #FFF0E8)',
  color: 'var(--brand-strong, #C7371A)',
  fontSize: '14px',
  cursor: 'pointer'
};
const missingStyle = { padding: '10px 16px', color: 'var(--dm-text-secondary, #4e5969)', fontSize: '13px' };
/** 从搜索结果跳来时的顶部条：返回搜索结果 + 定位失败空态；正常进入本页不渲染。 */
export default function SearchJumpBar({ focus, missing = false }: { focus: SearchFocus; missing?: boolean }) {
  const t = useT();
  if (!focus.fromSearch && !missing) return null;
  return (
    <View>
      {focus.fromSearch ? (
        <View style={barStyle} onClick={() => backToSearch(focus)}>
          <Text>{`‹ ${t('search.backToResults')}`}</Text>
        </View>
      ) : null}
      {missing ? <View style={missingStyle}><Text>{`🫙 ${t('search.focusMissing')}`}</Text></View> : null}
    </View>
  );
}
