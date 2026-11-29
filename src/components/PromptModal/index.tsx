import { useEffect, useRef, useState } from 'react';
import { View, Text, Input } from '@tarojs/components';
import { useEscapeKey } from '@/hooks/useHotkeys';
import { lockBackgroundScroll } from '@/utils/scrollRestore';
import styles from './index.module.scss';

export interface PromptModalProps {
  visible: boolean;
  title: string;
  /** 补充说明（如注销警告）；可选 */
  description?: string;
  placeholder?: string;
  initialValue?: string;
  confirmText: string;
  cancelText: string;
  /** 次要操作（如「清除上限」）；为空则不渲染 */
  secondaryText?: string;
  /** 确认按钮用危险色（注销等不可逆操作） */
  danger?: boolean;
  onSecondary?: () => void;
  /** 允许异步：组件在 Promise 完成前会忽略重复点击 */
  onConfirm: (value: string) => void | Promise<void>;
  onCancel: () => void;
}

/**
 * 跨端输入弹窗（H5 / 微信小程序同一套实现）。
 *
 * 为什么不用 Taro.showModal：
 *   H5 端的 showModal 只透传 title / content / 按钮文案与颜色，
 *   **`editable` 与 `placeholderText` 从未被读取**，返回值也只有 `{ cancel, confirm }`，
 *   没有 `content` 字段。于是所有依赖 `res.content` 的输入在 H5 上恒为空串：
 *   预算被静默删除、比价永远记不上、注销确认形同虚设。
 *   这里用页内 overlay + Input 自己实现，两端行为一致。
 *
 * 尺寸一律写 rpx：本项目 pxtransform 的 baseFontSize=37.5，
 * 小写 px 会被换算成一半（详见 AGENTS.md 3.3「单位陷阱一」）。
 */
export default function PromptModal({
  visible,
  title,
  description,
  placeholder,
  initialValue,
  confirmText,
  cancelText,
  secondaryText,
  danger,
  onSecondary,
  onConfirm,
  onCancel
}: PromptModalProps) {
  const [value, setValue] = useState(initialValue ?? '');
  const [busy, setBusy] = useState(false);
  // 连点保护必须用 ref：setBusy 是异步的，同一 tick 内的第二次点击仍会读到旧值
  const busyRef = useRef(false);
  // 取消回调放进 ref：Esc 监听是挂一次管很久的，闭包里的 onCancel 会过期
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  // 每次打开都回到调用方给的初始值，避免上一次残留的输入串到下一次编辑
  useEffect(() => {
    if (visible) setValue(initialValue ?? '');
  }, [visible, initialValue]);

  /**
   * 取消（点遮罩 / 按 Esc 走同一条路径）。
   * 确认进行中不许取消 —— 否则「点确认 → 顺手点遮罩」会把正在跑的提交留在半路。
   */
  const requestCancel = () => {
    if (busyRef.current) return;
    onCancelRef.current();
  };

  /**
   * Esc 关弹层（2026-11-29 补）。
   *
   * 改前行为：本弹层**既不能点背景关闭、也不响应 Esc** —— 遮罩只有 className 没有
   * onClick（`dispatchEvent('Escape')` 后弹层纹丝不动）。对照 PermissionDialog、
   * HotkeyHelp、DialCodePicker、ledger、mine/membership/prefs 的 docMask 全都接了
   * 背景关闭，只有这里是漏写。
   *
   * 为什么走 useEscapeKey 而不是自己 addEventListener：它有层栈（`layers`），
   * 只让**最上层**那一层处理 Esc；弹层里再开弹层时，Esc 只关最上面那个。
   */
  useEscapeKey(requestCancel, visible);

  /**
   * 弹层打开时锁住背景滚动（2026-11-29 补）。
   *
   * 改前行为：弹层开着的时候，滚轮从遮罩上滑过去，**遮罩下的页面跟着滚**
   * （实测 `.taro_page` 的 scrollTop 由 0 → 200）—— 用户以为弹层"漏了"。
   */
  useEffect(() => {
    if (!visible) return;
    return lockBackgroundScroll();
  }, [visible]);

  /**
   * 软键盘避让（2026-11-29 补，**未在真机验证**）。
   *
   * 改前行为：弹层里的 Input 既没有 `adjustPosition` / `cursorSpacing`，
   *   也没有监听 `visualViewport` —— 手机上键盘弹起时，输入框会被键盘盖住。
   *
   * 两端各管各的：
   *   · 微信小程序端靠 Input 的 `adjustPosition`（页面整体上移）+ `cursorSpacing`
   *     （输入框离键盘多远）；
   *   · H5 端没有这两个能力（浏览器不认），只能自己算：键盘弹起后
   *     `visualViewport.height` 变小，用 `innerHeight - (height + offsetTop)`
   *     算出被键盘吃掉的高度，给遮罩加 `padding-bottom`，把卡片顶到键盘上方。
   *
   * 降级安全：`visualViewport` 不存在（老浏览器 / 非 H5）时**什么都不做**，
   * 不报错、不影响原有行为。
   */
  const [keyboardInset, setKeyboardInset] = useState(0);
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5' || typeof window === 'undefined') return;
    // 弹层没开时不监听：省掉常驻的 resize 回调，也避免上一次残留的内边距
    if (!visible) {
      setKeyboardInset(0);
      return;
    }
    interface ViewportLike {
      height: number;
      offsetTop: number;
      addEventListener?: (type: string, listener: () => void) => void;
      removeEventListener?: (type: string, listener: () => void) => void;
    }
    const vp = (window as unknown as { visualViewport?: ViewportLike | null }).visualViewport;
    if (!vp || typeof vp.addEventListener !== 'function') return;
    const sync = () => {
      const inset = Math.max(0, Math.round(window.innerHeight - (vp.height + vp.offsetTop)));
      setKeyboardInset(inset);
    };
    sync();
    vp.addEventListener('resize', sync);
    vp.addEventListener('scroll', sync);
    return () => {
      if (typeof vp.removeEventListener === 'function') {
        vp.removeEventListener('resize', sync);
        vp.removeEventListener('scroll', sync);
      }
    };
  }, [visible]);

  if (!visible) return null;

  const runConfirm = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await onConfirm(value);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const runSecondary = () => {
    if (busyRef.current || !onSecondary) return;
    onSecondary();
  };

  return (
    // 点背景 = 取消（与 PermissionDialog / HotkeyHelp / 各页 docMask 一致）。
    // 卡片内部 stopPropagation，避免点输入框/按钮时被当成"点背景"。
    <View
      className={styles.overlay}
      style={keyboardInset > 0 ? { paddingBottom: `${keyboardInset}PX` } : undefined}
      onClick={requestCancel}
    >
      <View className={styles.card} onClick={(e) => e.stopPropagation()}>
        <Text className={styles.title}>{title}</Text>
        {description ? <Text className={styles.description}>{description}</Text> : null}
        <Input
          className={styles.input}
          value={value}
          placeholder={placeholder}
          confirmType='done'
          // 软键盘（微信小程序端）：页面整体上移，别让输入框被键盘盖住
          adjustPosition
          // 输入框离键盘的距离（px）；键盘弹起时留 24px 的呼吸位
          cursorSpacing={24}
          onInput={(e) => setValue(String(e.detail.value ?? ''))}
          onConfirm={() => void runConfirm()}
        />
        <View className={styles.actions}>
          {secondaryText && onSecondary ? (
            <View
              className={`${styles.btn} ${styles.secondary} ${busy ? styles.btnDisabled : ''}`}
              onClick={runSecondary}
            >
              <Text className={styles.secondaryText}>{secondaryText}</Text>
            </View>
          ) : null}
          <View className={`${styles.btn} ${styles.cancel} ${busy ? styles.btnDisabled : ''}`} onClick={requestCancel}>
            <Text className={styles.cancelText}>{cancelText}</Text>
          </View>
          <View
            className={`${styles.btn} ${styles.confirm} ${danger ? styles.danger : ''} ${
              busy ? styles.btnDisabled : ''
            }`}
            onClick={() => void runConfirm()}
          >
            <Text className={styles.confirmText}>{busy ? '…' : confirmText}</Text>
          </View>
        </View>
      </View>
    </View>
  );
}
