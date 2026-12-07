import { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Textarea } from '@tarojs/components';
import { useEscapeKey } from '@/hooks/useHotkeys';
import { lockBackgroundScroll } from '@/utils/scrollRestore';
import { readVaultText, utf8Bytes, VAULT_MAX_BYTES, type VaultPayload } from '@/utils/dataVault';
import { useT } from '@/store/language';
import styles from './index.module.scss';

export interface VaultImportModalProps {
  visible: boolean;
  onCancel: () => void;
  /** 校验通过后才调用；返回 ok:false 时弹层保持打开并显示 message（如写盘失败） */
  onConfirm: (payload: VaultPayload) => Promise<{ ok: boolean; message?: string }>;
}

/** 3,412 → "3,412"；只用于展示，不参与计算 */
function fmtBytes(n: number): string {
  return Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—';
}

function fmtExportedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 数据保险箱导入弹层（2026-12-07，P0-2）。
 *
 * 为什么不用 PromptModal：它是单行 Taro Input，未传 maxlength 时默认 140 字符；
 * 而真实备份是 45 键 / ~3.4KB。一粘贴就截断，随后 JSON.parse 失败，
 * 用户看到的却是「不是有效的晨报备份」—— 唯一的恢复通道等于坏的。
 *
 * 这里：
 *   · 多行 Textarea（maxlength=-1），H5 另给 <input type=file> 读 .json；
 *   · 读取后即时显示「N 字节 / N 个键 / 导出时间」；
 *   · 失败按 空 / JSON 语法 / 版本 / 结构 分开说，不再一句「无效备份」。
 */
export default function VaultImportModal({ visible, onCancel, onConfirm }: VaultImportModalProps) {
  const t = useT();
  const [raw, setRaw] = useState('');
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const busyRef = useRef(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  const read = useMemo(() => (raw.trim() ? readVaultText(raw) : null), [raw]);

  // 每次打开都清空上一次的内容/错误，避免「上次的文件还在」被误导入
  useEffect(() => {
    if (!visible) return;
    setRaw('');
    setFileName('');
    setSubmitError('');
    setBusy(false);
    busyRef.current = false;
  }, [visible]);

  // 卸载时移除临时 file input（它是 document.createElement 出来的，不在 React 树里）
  useEffect(
    () => () => {
      const el = fileRef.current;
      if (el && el.parentNode) el.parentNode.removeChild(el);
      fileRef.current = null;
    },
    []
  );

  useEscapeKey(() => {
    if (busyRef.current) return;
    onCancelRef.current();
  }, visible);

  useEffect(() => {
    if (!visible) return;
    return lockBackgroundScroll();
  }, [visible]);

  // 软键盘避让（与 PromptModal 同款）：H5 用 visualViewport 把卡片顶到键盘上方
  const [keyboardInset, setKeyboardInset] = useState(0);
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5' || typeof window === 'undefined') return;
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
      setKeyboardInset(Math.max(0, Math.round(window.innerHeight - (vp.height + vp.offsetTop))));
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

  const requestCancel = () => {
    if (busyRef.current) return;
    onCancelRef.current();
  };

  const pickFile = () => {
    if (process.env.TARO_ENV !== 'h5' || typeof document === 'undefined') return;
    let input = fileRef.current;
    if (!input) {
      input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.style.display = 'none';
      document.body.appendChild(input);
      fileRef.current = input;
    }
    input.value = '';
    input.onchange = () => {
      const file = input?.files && input.files[0];
      if (!file) return;
      if (file.size > VAULT_MAX_BYTES) {
        setFileName(file.name);
        setRaw('');
        setSubmitError(
          t('vault.tooLarge', {
            mb: (file.size / 1024 / 1024).toFixed(1),
            maxMb: String(Math.round(VAULT_MAX_BYTES / 1024 / 1024))
          })
        );
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        setFileName(file.name);
        setSubmitError('');
        setRaw(String(reader.result || ''));
      };
      reader.onerror = () => {
        setFileName(file.name);
        setSubmitError(t('vault.fileReadFailed'));
      };
      reader.readAsText(file, 'utf-8');
    };
    input.click();
  };

  const status = (() => {
    if (!read) return null;
    if (read.kind === 'empty') return { tone: 'muted', text: t('vault.empty') };
    const readBytes = read.kind === 'ok' || read.kind === 'too-large' ? read.bytes : utf8Bytes(raw);
    const bytes = t('vault.readBytes', { bytes: fmtBytes(readBytes) });
    if (read.kind === 'too-large') {
      return {
        tone: 'error',
        text: t('vault.tooLarge', {
          mb: (read.bytes / 1024 / 1024).toFixed(1),
          maxMb: String(Math.round(read.maxBytes / 1024 / 1024))
        })
      };
    }
    if (read.kind === 'json-error') {
      return { tone: 'error', text: `${bytes} · ${t('vault.jsonError', { detail: read.detail })}` };
    }
    if (read.kind === 'schema-error') {
      let reason = t('vault.badStructure', { detail: read.error });
      if (read.error === 'not-our-app') reason = t('vault.notOurApp', { app: read.detail || '—' });
      else if (read.error === 'version-unsupported') reason = t('vault.versionUnsupported', { v: read.detail || '?' });
      else if (read.error === 'bad-exportedAt') reason = t('vault.badExportedAt');
      else if (read.error === 'bad-keys') reason = t('vault.badKeys');
      else if (read.error === 'not-object') reason = t('vault.notObject');
      else if (read.error.startsWith('bad-value:')) reason = t('vault.badField', { key: read.error.slice('bad-value:'.length) });
      return { tone: 'error', text: `${bytes} · ${reason}` };
    }
    return {
      tone: 'ok',
      text: t('vault.readOk', {
        bytes: fmtBytes(read.bytes),
        keys: String(read.keyCount),
        time: fmtExportedAt(read.payload.exportedAt)
      })
    };
  })();

  const canSubmit = read?.kind === 'ok' && !busy;

  const runConfirm = async () => {
    if (!read || read.kind !== 'ok' || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setSubmitError('');
    try {
      const res = await onConfirm(read.payload);
      if (!res.ok) setSubmitError(res.message || t('vault.writeFailed'));
    } catch (err) {
      setSubmitError(t('vault.writeFailedDetail', { detail: err instanceof Error ? err.message : String(err) }));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <View
      className={styles.overlay}
      style={keyboardInset > 0 ? { paddingBottom: `${keyboardInset}PX` } : undefined}
      onClick={requestCancel}
    >
      <View className={styles.card} onClick={(e) => e.stopPropagation()}>
        <Text className={styles.title}>{t('prefs.vaultImport')}</Text>
        <Text className={styles.description}>{t('vault.desc')}</Text>
        {process.env.TARO_ENV === 'h5' ? (
          <View className={styles.fileRow}>
            <View className={styles.fileBtn} onClick={pickFile}>
              <Text className={styles.fileBtnText}>{t('vault.pickFile')}</Text>
            </View>
            {fileName ? <Text className={styles.fileName}>{t('vault.fileLabel', { name: fileName })}</Text> : null}
          </View>
        ) : null}
        <Textarea
          className={styles.textarea}
          value={raw}
          placeholder={t('vault.placeholder')}
          // Taro Textarea 默认 maxlength=140；-1 = 不限制。3.4KB 备份必须能完整粘进来。
          maxlength={-1}
          onInput={(e) => {
            setRaw(String(e.detail.value ?? ''));
            setFileName('');
            setSubmitError('');
          }}
        />
        {status ? <Text className={`${styles.status} ${styles[status.tone]}`}>{status.text}</Text> : null}
        {submitError ? <Text className={`${styles.status} ${styles.error}`}>{submitError}</Text> : null}
        <View className={styles.actions}>
          <View className={`${styles.btn} ${styles.cancel} ${busy ? styles.btnDisabled : ''}`} onClick={requestCancel}>
            <Text className={styles.cancelText}>{t('cancel')}</Text>
          </View>
          <View
            className={`${styles.btn} ${styles.confirm} ${!canSubmit ? styles.btnDisabled : ''}`}
            onClick={() => void runConfirm()}
          >
            <Text className={styles.confirmText}>{busy ? t('vault.busy') : t('vault.confirm')}</Text>
          </View>
        </View>
      </View>
    </View>
  );
}
