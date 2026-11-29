import { useCallback, useEffect, useState } from 'react';
import { View, Text, Textarea, Input, Button, ScrollView } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { useT } from '@/store/language';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import { apiLedgerAdd, apiLedgerCategories, apiLedgerEntries, apiLedgerInit } from '@/services/api';
import { parseLedgerImport, type LedgerImportResult } from '@/utils/ledgerImport';
import { disabledAttr } from '@/utils/buttonDisabled';
import type { LedgerEntry } from '@/types';
import {
  grantLedgerSource,
  listLedgerSources,
  listSourcesWithoutProvider,
  revokeLedgerSource,
  type LedgerAuthSource
} from '@/utils/ledgerAuth';
import styles from './index.module.scss';

const isWeapp = process.env.TARO_ENV === 'weapp';

/**
 * ★ 2026-11-29 单条写入失败记录。
 * 改前行为：逐条 `await apiLedgerAdd`，失败**静默跳过**，done 阶段只显示成功数
 * ⇒ **部分失败被吞**，用户以为全部导入了。现在逐条记账，done 阶段报「成功 N / 失败 M」
 * 并列出失败行（还能只重试失败的那些）。
 */
interface LedgerImportFailure {
  /** 第几条（从 1 开始，与预览列表同序） */
  row: number;
  /** 失败原因（可读文案） */
  note: string;
  /** 原始条目（供「只重试失败的」用） */
  entry: LedgerEntry;
}

type Phase =
  | { kind: 'input' }
  | { kind: 'confirm'; result: LedgerImportResult; sourceName: string }
  | { kind: 'importing'; done: number; total: number }
  | { kind: 'done'; imported: number; failed: LedgerImportFailure[] };

/**
 * 记账导入 + 数据来源授权（2026-11-27）。
 *
 * 两条路（用户诉求：「记账可不可以导入或者由用户授权数据」）：
 *  · **导入**：本机导出的 JSON/CSV（换设备、备份恢复）或带常见表头的账单 CSV（支付宝/微信等）。
 *    判定在 utils/ledgerImport.ts（纯函数）⇒ 页面只负责「选文件 → 预览 → 确认」。
 *  · **授权**：用户授权某个数据来源后，本机记住（设备级、不上云、可撤回）；
 *    远程自动拉取需要第三方账单服务的资质与密钥 ⇒ 没有就**如实说不可用**（不假装已开通）。
 *
 * 数据流向：**文件只在本机解析**，不上传、不出网（导入记录与授权记录都不进云同步）。
 */
function LedgerImportPage() {
  const t = useT();
  const theme = useThemeStore((s) => s.theme);
  const { resolved } = useThemeMode();
  const [phase, setPhase] = useState<Phase>({ kind: 'input' });
  /** 粘贴的文本（走字符串解析） */
  const [pasteText, setPasteText] = useState('');
  /** 选中的文件字节（走 xlsx / GBK 判定） */
  const [fileBytes, setFileBytes] = useState<Uint8Array | null>(null);
  const [fileName, setFileName] = useState('');
  const [sources, setSources] = useState<LedgerAuthSource[]>([]);
  const [sourceName, setSourceName] = useState('');

  /** 读本机账目与分类（api 层返回 Promise ⇒ 必须 await） */
  const reload = useCallback(async () => {
    apiLedgerInit();
    // 分类与条目在预览时另行读取；这里只需要刷新"已授权来源"列表
    await Promise.all([apiLedgerCategories(), apiLedgerEntries()]);
    setSources(listLedgerSources());
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const readFail = useCallback(
    (err: unknown) => {
      console.error('[LedgerImport] read file failed:', err);
      Taro.showToast({ title: t('ledgerImport.fileReadFailed'), icon: 'none' });
    },
    [t]
  );

    const applyFile = useCallback((name: string, bytes: Uint8Array) => {
      setFileName(name);
      setFileBytes(bytes);
    }, []);

  /** 选文件：小程序走会话文件，H5 走真实 <input type="file">（照题库导入页的同一范式）
   *  读的是**字节**而不是字符串：微信账单是 .xlsx（zip），支付宝账单是 GBK 编码的 CSV
   *  ⇒ 只有拿到字节才能判断格式与编码（2026-11-27 的实测坑：按 UTF-8 硬读会整批拒收）。 */
  const pickFile = useCallback(() => {
    if (isWeapp) {
      Taro.chooseMessageFile({
        count: 1,
        type: 'file',
        extension: ['csv', 'json', 'xlsx'],
        fail: readFail,
        success: (res) => {
          const file = res.tempFiles && res.tempFiles[0];
          if (!file) return;
          try {
            // arrayBuffer：保留原始字节，交给导入管线自己判格式与编码
            const buf = Taro.getFileSystemManager().readFileSync(file.path, 'arrayBuffer' as unknown as 'utf8') as unknown as ArrayBuffer;
            applyFile(file.name, new Uint8Array(buf));
          } catch (err) {
            readFail(err);
          }
        }
      });
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.csv,.xlsx,application/json,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    input.onchange = () => {
      const file = input.files && input.files[0];
      if (file) {
        void file.arrayBuffer().then((buf) => applyFile(file.name, new Uint8Array(buf))).catch(readFail);
      }
    };
    input.click();
  }, [applyFile, readFail]);

  /** 预览：只解析不写入，用户看得懂统计再决定 */
  const preview = useCallback(async () => {
    try {
      const [cats, list] = await Promise.all([apiLedgerCategories(), apiLedgerEntries()]);
      const source: string | Uint8Array = fileBytes ?? pasteText;
      const result = parseLedgerImport(source, { categories: cats, existing: list });
      setPhase({ kind: 'confirm', result, sourceName: fileName || sourceName });
    } catch (err) {
      console.error('[LedgerImport] preview failed:', err);
      Taro.showToast({ title: t('ledgerImport.importFailed'), icon: 'none' });
    }
  }, [fileBytes, fileName, pasteText, sourceName, t]);

  /** 确认导入：逐条走既有写入通道（apiLedgerAdd）⇒ 同步钩子与统计口径都不需要额外照顾
   *
   *  ★ 2026-11-29 两处补齐：
   *   ① **「正在导入」阶段 + 进度**：改前没有这一步，页面像卡住了，用户不知道在做什么；
   *   ② **失败不再静默跳过**：改前 `if (ok) written += 1;` 之外什么都不做，
   *      部分失败被吞、done 阶段只报成功数。现在逐条记账并报「成功 N / 失败 M」。 */
  const confirmImport = useCallback(async () => {
    if (phase.kind !== 'confirm') return;
    const { result, sourceName: srcName } = phase;
    const entries = result.entries;
    const total = entries.length;
    // 先切到「正在导入」态，让进度先渲染出来（否则 await 期间页面毫无反馈）
    setPhase({ kind: 'importing', done: 0, total });
    let written = 0;
    const failed: LedgerImportFailure[] = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      try {
        const ok = await apiLedgerAdd({
          amount: e.amount,
          kind: e.kind,
          categoryId: e.categoryId,
          note: e.note,
          date: e.date
        });
        if (ok) written += 1;
        else failed.push({ row: i + 1, note: t('ledgerImport.writeRejected'), entry: e });
      } catch (err) {
        console.error('[LedgerImport] write row failed:', err);
        failed.push({ row: i + 1, note: t('ledgerImport.writeRejected'), entry: e });
      }
      setPhase({ kind: 'importing', done: i + 1, total });
    }
    // 授权：把这次来源记下来（设备级、不上云、可撤回）
    const name = (srcName || '').trim();
    if (name) grantLedgerSource(name, 'file', t('ledgerImport.sourceDesc'));
    await reload();
    setPhase({ kind: 'done', imported: written, failed });
    // 有失败时**不报成功**（否则「成功 N 条」在吞掉 M 条失败）
    Taro.showToast({
      title:
        failed.length > 0
          ? t('ledgerImport.importedPartial', { ok: String(written), fail: String(failed.length) })
          : t('ledgerImport.imported', { n: String(written) }),
      icon: failed.length > 0 ? 'none' : 'success'
    });
  }, [phase, reload, t]);

  /** 只重试上次没写进去的条目（成功的不要重复写） */
  const retryFailed = useCallback(async () => {
    if (phase.kind !== 'done' || phase.failed.length === 0) return;
    const pending = phase.failed;
    const total = pending.length;
    setPhase({ kind: 'importing', done: 0, total });
    const failed: LedgerImportFailure[] = [];
    let written = 0;
    for (let i = 0; i < pending.length; i++) {
      const f = pending[i];
      const e = f.entry;
      try {
        const ok = await apiLedgerAdd({
          amount: e.amount,
          kind: e.kind,
          categoryId: e.categoryId,
          note: e.note,
          date: e.date
        });
        if (ok) written += 1;
        else failed.push({ row: f.row, note: t('ledgerImport.writeRejected'), entry: e });
      } catch (err) {
        console.error('[LedgerImport] retry row failed:', err);
        failed.push({ row: f.row, note: t('ledgerImport.writeRejected'), entry: e });
      }
      setPhase({ kind: 'importing', done: i + 1, total });
    }
    await reload();
    setPhase({ kind: 'done', imported: phase.imported + written, failed });
  }, [phase, reload, t]);

  const handleGrant = useCallback(() => {
    const name = sourceName.trim();
    if (!name) return;
    grantLedgerSource(name, 'file', t('ledgerImport.sourceDesc'));
    setSources(listLedgerSources());
    setSourceName('');
    Taro.showToast({ title: t('ledgerImport.granted', { name }), icon: 'success' });
  }, [sourceName, t]);

  const handleRevoke = useCallback((id: string) => {
    revokeLedgerSource(id);
    setSources(listLedgerSources());
  }, []);

  const handleBack = useCallback(() => {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/ledger/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/ledger/index' });
  }, []);

  const pendingRemote = listSourcesWithoutProvider();
  const hasContent = fileBytes ? fileBytes.length > 0 : !!pasteText.trim();

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.backButton} onClick={handleBack}>
        <Text className={styles.backIcon}>‹</Text>
        <Text className={styles.backText}>{t('common.back')}</Text>
      </View>

      <Text className={styles.title}>{t('ledgerImport.title')}</Text>
      <Text className={styles.intro}>{t('ledgerImport.intro')}</Text>

      {phase.kind === 'input' ? (
        <View>
          <View className={styles.fileRow}>
            <Button className={styles.primaryBtn} onClick={pickFile}>
              {t('ledgerImport.chooseFile')}
            </Button>
            {fileName ? <Text className={styles.fileName}>{fileName}</Text> : null}
          </View>
            <Textarea
              className={styles.textarea}
              value={pasteText}
              maxlength={-1}
              placeholder={t('ledgerImport.pastePlaceholder')}
              onInput={(e) => setPasteText(e.detail.value)}
            />
            <Button className={styles.primaryBtn} disabled={disabledAttr(!hasContent)} onClick={() => void preview()}>
              {t('ledgerImport.preview')}
            </Button>
        </View>
      ) : null}

      {phase.kind === 'confirm' ? (
        <View>
          <Text className={styles.previewTitle}>{t('ledgerImport.previewTitle')}</Text>
          <Text className={styles.statLine}>
            {t('ledgerImport.willImport', { n: String(phase.result.entries.length) })}
          </Text>
          {phase.result.duplicates > 0 ? (
            <Text className={styles.statLine}>
              {t('ledgerImport.skippedDup', { n: String(phase.result.duplicates) })}
            </Text>
          ) : null}
          {phase.result.rejected.length > 0 ? (
            <Text className={styles.statLine}>
              {t('ledgerImport.rejectedCount', { n: String(phase.result.rejected.length) })}
            </Text>
          ) : null}
          {phase.result.unknownCategories.length > 0 ? (
            <Text className={styles.warnLine}>
              {t('ledgerImport.unknownCats', { names: phase.result.unknownCategories.join('、') })}
            </Text>
          ) : null}
          {phase.result.rejected.length > 0 ? (
            <ScrollView className={styles.rejectList} scrollY>
              {phase.result.rejected.slice(0, 20).map((r, i) => (
                <Text key={`${r.row}-${i}`} className={styles.rejectLine}>
                  {r.row} · {r.detail}
                </Text>
              ))}
            </ScrollView>
          ) : null}
          <View className={styles.actions}>
            <Button className={styles.primaryBtn} onClick={() => void confirmImport()}>
              {t('ledgerImport.confirm')}
            </Button>
            <Button className={styles.ghostBtn} onClick={() => setPhase({ kind: 'input' })}>
              {t('common.cancel')}
            </Button>
          </View>
        </View>
      ) : null}

      {/* ★ 2026-11-29：导入中（进度可见）。改前没有这一态，await 期间页面毫无反馈。 */}
      {phase.kind === 'importing' ? (
        <View>
          <Text className={styles.statLine}>{t('ledgerImport.importing')}</Text>
          <Text className={styles.statLine}>
            {t('ledgerImport.progress', { done: String(phase.done), total: String(phase.total) })}
          </Text>
        </View>
      ) : null}

      {phase.kind === 'done' ? (
        <View>
          <Text className={styles.statLine}>{t('ledgerImport.imported', { n: String(phase.imported) })}</Text>
          {/* ★ 2026-11-29：失败必须**说出来**。改前只报成功数 ⇒ 部分失败被吞。 */}
          {phase.failed.length > 0 ? (
            <View>
              <Text className={styles.warnLine}>
                {t('ledgerImport.importedPartial', {
                  ok: String(phase.imported),
                  fail: String(phase.failed.length)
                })}
              </Text>
              <Text className={styles.statLine}>
                {t('ledgerImport.failedTitle', { n: String(phase.failed.length) })}
              </Text>
              <ScrollView className={styles.rejectList} scrollY>
                {phase.failed.slice(0, 20).map((f, i) => (
                  <Text key={`${f.row}-${i}`} className={styles.rejectLine}>
                    {t('ledgerImport.failedLine', { row: String(f.row), note: f.note })}
                  </Text>
                ))}
              </ScrollView>
              <Button className={styles.ghostBtn} onClick={() => void retryFailed()}>
                {t('ledgerImport.retryFailed')}
              </Button>
            </View>
          ) : null}
          <Button className={styles.primaryBtn} onClick={() => setPhase({ kind: 'input' })}>
            {t('ledgerImport.preview')}
          </Button>
        </View>
      ) : null}

      {/* 数据来源授权 */}
      <View className={styles.sourceBlock}>
        <Text className={styles.previewTitle}>{t('ledgerImport.sourceTitle')}</Text>
        <Text className={styles.intro}>{t('ledgerImport.sourceDesc')}</Text>
        {sources.length === 0 ? <Text className={styles.statLine}>{t('ledgerImport.noSources')}</Text> : null}
        {sources.map((s) => (
          <View key={s.id} className={styles.sourceRow}>
            <View className={styles.sourceMain}>
              <Text className={styles.sourceName}>{s.name}</Text>
              {s.revokedAt ? (
                <Text className={styles.sourceMeta}>{t('ledgerImport.revoked')}</Text>
              ) : null}
            </View>
            {s.revokedAt ? null : (
              <Text className={styles.sourceAction} onClick={() => handleRevoke(s.id)}>
                {t('ledgerImport.revoke')}
              </Text>
            )}
          </View>
        ))}
        {pendingRemote.map((s) => (
          <Text key={`pending-${s.id}`} className={styles.warnLine}>
            {t('ledgerImport.remotePending', { name: s.name })}
          </Text>
        ))}
        <View className={styles.fileRow}>
          <Input
            className={styles.sourceInput}
            value={sourceName}
            placeholder={t('ledgerImport.sourceName')}
            onInput={(e) => setSourceName(e.detail.value)}
          />
          <Button className={styles.primaryBtn} disabled={disabledAttr(!sourceName.trim())} onClick={handleGrant}>
            {t('ledgerImport.grant')}
          </Button>
        </View>
      </View>
    </View>
  );
}

export default LedgerImportPage;
