import { useEffect, useMemo, useState } from 'react';
import { readSearchFocus, scrollToFocus } from '@/utils/searchFocus';

/** 搜索结果定位（P1）：URL query 的 focus 参数 → 滚动+短暂高亮；不存在时 missing=true。 */
export function useSearchFocusLocate(
  params: Record<string, string | undefined> | undefined,
  ready: boolean,
  exists: (id: string) => boolean
) {
  const focus = useMemo(() => readSearchFocus(params), [params]);
  const [missing, setMissing] = useState(false);
  const [highlightId, setHighlightId] = useState('');
  useEffect(() => {
    if (!focus.id || !ready) return;
    if (!exists(focus.id)) {
      setMissing(true);
      return;
    }
    setMissing(false);
    setHighlightId(focus.id);
    const scrollTimer = setTimeout(() => scrollToFocus(focus.id), 100);
    const clearTimer = setTimeout(() => setHighlightId(''), 2200);
    return () => {
      clearTimeout(scrollTimer);
      clearTimeout(clearTimer);
    };
  }, [focus.id, ready, exists]);
  return { focus, missing, highlightId };
}
