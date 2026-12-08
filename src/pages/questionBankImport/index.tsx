/**
 * pages/questionBankImport —— 题库批量导入（v4 起是题库页的页内「导入」段 + 兼容转发壳）。
 *
 * 输入 → 确认（dryRun 预演，不写盘）→ 写入中 / 完成，三态不许合并。
 * 写入复用 `importQuestionBank` 的 batchSize / onProgress，不另写一套分批循环。
 * 失败批次显式列出，成功批次已保留不回滚；被拒与重复都按行展开
 * （row / field / code / message），不只给总数。
 *
 * v4 IA（M-4）：默认导出降为 redirectTo /pages/questionBank/index?view=import 的壳；
 * 真正实现在命名导出 QuestionBankImportView，由题库页内渲染，不再分叉。
 */
import { useEffect, useState } from 'react';
import { View, Text, Textarea, Button } from '@tarojs/components';
import Taro from '@tarojs/taro';
import { appStorage } from '@/utils/appStorage';
import { useT, type LangKey } from '@/store/language';
import { disabledAttr } from '@/utils/buttonDisabled';
import { createQuestionBankRepo } from '@/data/questionBankRepo';
import { importQuestionBank, type ImportDuplicate, type ImportProgress, type ImportResult } from '@/data/questionBankImport';
import { openShellTarget } from '@/utils/shellRedirect';
import ShellOpening from '@/components/ShellOpening';
import styles from '../questionBank/shared.module.scss';

const isWeapp = process.env.TARO_ENV === 'weapp';
const BATCH_SIZE = 50;

type Phase = { kind: 'input' } | { kind: 'confirm'; text: string; preview: ImportResult }
  | { kind: 'importing'; progress: ImportProgress | null } | { kind: 'done'; result: ImportResult };

export function QuestionBankImportView({ onImported }: { onImported?: () => void }) {
  const t = useT();
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'input' });
  const [expanded, setExpanded] = useState(false);
  /**
   * ★ 2026-11-29 常驻错误行。
   *
   * 改前行为：读文件失败 / 写入失败**只 toast**（1.5s 后消失），
   * 页面随即回到输入态 ⇒ 用户既看不到失败原因、也没有重试入口。
   * 现在保留一条常驻错误行（带「重试」），失败不再是一次性的。
   */
  const [stickyError, setStickyError] = useState<string | null>(null);

  const readFail = (err: unknown) => {
    console.warn('[QuestionBankImport] read file failed:', err);
    setStickyError(t('qbImport.fileReadFailed'));
    Taro.showToast({ title: t('qbImport.fileReadFailed'), icon: 'none' });
  };

  const applyFile = (name: string, content: string) => { setFileName(name); setText(content); };

  const pickFile = () => {
    if (isWeapp) {
      Taro.chooseMessageFile({
        count: 1, type: 'file', fail: readFail,
        success: (res) => {
          const file = res.tempFiles && res.tempFiles[0];
          if (!file) return;
          try { applyFile(file.name, String(Taro.getFileSystemManager().readFileSync(file.path, 'utf8'))); }
          catch (err) { readFail(err); }
        }
      });
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.csv,application/json,text/csv';
    input.onchange = () => {
      const file = input.files && input.files[0];
      if (file) void file.text().then((content) => applyFile(file.name, content)).catch(readFail);
    };
    input.click();
  };

  const preview = () => {
    try {
      const result = importQuestionBank(createQuestionBankRepo(appStorage()), text, { dryRun: true });
      setExpanded(false);
      setStickyError(null);
      setPhase({ kind: 'confirm', text, preview: result });
    } catch (err) {
      console.error('[QuestionBankImport] preview failed:', err);
      setStickyError(t('qbImport.readFailed'));
      Taro.showToast({ title: t('qbImport.readFailed'), icon: 'none' });
    }
  };

  const runImport = (source: string) => {
    setPhase({ kind: 'importing', progress: null });
    // 导入本身是同步的：先让「正在写入」渲染出来，再执行分批写入
    setTimeout(() => {
      try {
        const result = importQuestionBank(createQuestionBankRepo(appStorage()), source, {
          batchSize: BATCH_SIZE,
          onProgress: (progress) => setPhase({ kind: 'importing', progress })
        });
        setStickyError(null);
        setPhase({ kind: 'done', result });
        onImported?.();
      } catch (err) {
        console.error('[QuestionBankImport] write failed:', err);
        setStickyError(t('qbImport.readFailed'));
        Taro.showToast({ title: t('qbImport.readFailed'), icon: 'none' });
        setPhase({ kind: 'input' });
      }
    }, 0);
  };

  /**
   * ★ 2026-11-29 重试入口：常驻错误行上点「重试」时，
   * 能重新预览就重新预览、已经在确认态就重新写入、什么都没有就重新选文件。
   */
  const handleRetry = () => {
    setStickyError(null);
    if (phase.kind === 'confirm') {
      runImport(phase.text);
      return;
    }
    if (text.trim()) {
      preview();
      return;
    }
    pickFile();
  };

  const renderInput = () => (
    <View>
      <View className={styles.fileRow}>
        <Button className={styles.importPrimary} onClick={pickFile}>{t('qbImport.chooseFile')}</Button>
        {fileName ? <Text className={styles.fileName}>{fileName}</Text> : null}
      </View>
      <Textarea
        className={styles.importTextarea}
        value={text}
        maxlength={-1}
        placeholder={t('qbImport.placeholder')}
        onInput={(e) => setText(e.detail.value)}
      />
      <View className={styles.actions}>
        <Button className={styles.importPrimary} disabled={disabledAttr(!text.trim())} onClick={preview}>{t('qbImport.preview')}</Button>
      </View>
    </View>
  );

  const renderConfirm = (source: string, p: ImportResult) => {
    const write = p.candidates.length;
    /**
     * 2026-12-08（P2-5）：改前这里只显示「另有 K 条未通过校验」，**不给字段名、不给行号、
     * 没有展开入口**（逐行原因只在导入完成页才出现）。全量被拒时用户等于看到
     * 「0 条可写 + 1 条没通过」，完全不知道该补什么。
     * 现在：确认页常驻逐行原因（行号 · 字段 · 错误码 · 说明），全量被拒时再加一句结论。
     */
    const allRejected = write === 0 && p.rejected.length > 0;
    return (
      <View className={styles.result}>
        <Text className={styles.resultGood}>{t('qbImport.confirm')}</Text>
        <Text className={styles.explanation}>{t('qbImport.confirmSummary', { n: write, m: p.duplicates.length })}</Text>
        {p.rejected.length > 0 ? (
          <Text className={styles.explanation}>
            {allRejected
              ? t('qbImport.confirmAllRejected', { k: p.rejected.length })
              : t('qbImport.confirmRejected', { k: p.rejected.length })}
          </Text>
        ) : null}
        {p.rejected.length > 0 ? (
          <View className={styles.detailList}>
            {p.rejected.slice(0, 20).map((r, i) => (
              <Text key={`pr${i}`} className={styles.detailRow}>
                {t('qbImport.rejectedLine', {
                  row: String(r.row),
                  field: r.field,
                  code: r.code,
                  message: r.message
                })}
              </Text>
            ))}
            {p.rejected.length > 20 ? (
              <Text className={styles.detailRow}>{t('qbImport.rejectedMore', { k: p.rejected.length - 20 })}</Text>
            ) : null}
          </View>
        ) : null}
        {allRejected ? <Text className={styles.explanation}>{t('qbImport.confirmRejectedHint')}</Text> : null}
        <View className={styles.actions}>
          <View className={styles.secondaryBtn} onClick={() => setPhase({ kind: 'input' })}><Text>{t('common.cancel')}</Text></View>
          <Button className={styles.importPrimary} disabled={disabledAttr(write === 0)} onClick={() => runImport(source)}>
            {t('qbImport.confirm')}
          </Button>
        </View>
      </View>
    );
  };

  const renderImporting = (progress: ImportProgress | null) => (
    <View className={styles.result}>
      <Text className={styles.resultGood}>{t('qbImport.importing')}</Text>
      {progress ? (
        <View>
          <View className={styles.progressTrack}>
            <View className={styles.progressBar} style={{ width: `${Math.round((progress.processed / Math.max(1, progress.total)) * 100)}%` }} />
          </View>
          <Text className={styles.explanation}>
            {t('qbImport.progress', {
              batch: progress.batch, processed: progress.processed, total: progress.total,
              imported: progress.imported, rejected: progress.rejected, duplicates: progress.duplicates
            })}
          </Text>
        </View>
      ) : null}
    </View>
  );

  const countItem = (label: LangKey, value: number) => (
    <View className={styles.countItem}><Text className={styles.countValue}>{value}</Text><Text className={styles.countLabel}>{t(label)}</Text></View>
  );
  const reasonLabel = (reason: ImportDuplicate['reason']) =>
    reason === 'existing' ? t('qbImport.dupReason.existing') : reason === 'within-batch' ? t('qbImport.dupReason.within-batch') : t('qbImport.dupReason.id');

  const renderDone = (result: ImportResult) => (
    <View>
      <Text className={styles.resultGood}>{t('qbImport.doneTitle')}</Text>
      <View className={styles.counts}>
        {countItem('qbImport.imported', result.imported)}
        {countItem('qbImport.rejected', result.rejected.length)}
        {countItem('qbImport.duplicates', result.duplicates.length)}
      </View>
      {result.failedBatches > 0 ? <Text className={styles.resultBad}>{t('qbImport.failedBatches', { batches: result.failedBatchIndexes.join(', ') })}</Text> : null}
      <View className={styles.detailToggle} onClick={() => setExpanded((v) => !v)}>
        <Text>{expanded ? '▲' : '▼'} {t('qbImport.details')}</Text>
      </View>
      {expanded ? (
        <View className={styles.detailList}>
          {result.rejected.length > 0 ? (
            <View>
              <Text className={styles.badge}>{t('qbImport.rejected')} · {result.rejected.length}</Text>
              {result.rejected.map((r, i) => (
                <Text key={`r${i}`} className={styles.detailRow}>{r.row} · {r.field} · {r.code} · {r.message}</Text>
              ))}
            </View>
          ) : null}
          {result.duplicates.length > 0 ? (
            <View>
              <Text className={styles.badge}>{t('qbImport.duplicates')} · {result.duplicates.length}</Text>
              {result.duplicates.map((d, i) => (
                <Text key={`d${i}`} className={styles.detailRow}>{d.row} · {reasonLabel(d.reason)} · {d.matchedId}</Text>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );

  return (
    <>
      {/* ★ 2026-11-29 常驻错误行：失败不再只是一次性的 toast。 */}
      {stickyError ? (
        <View className={styles.result}>
          <Text className={styles.resultBad}>{t('qbImport.stickyError', { reason: stickyError })}</Text>
          <View className={styles.actions}>
            <View className={styles.secondaryBtn} onClick={() => setStickyError(null)}>
              <Text>{t('common.cancel')}</Text>
            </View>
            <Button className={styles.importPrimary} onClick={handleRetry}>
              {t('common.retry')}
            </Button>
          </View>
        </View>
      ) : null}
      {phase.kind === 'input' ? renderInput() : null}
      {phase.kind === 'confirm' ? renderConfirm(phase.text, phase.preview) : null}
      {phase.kind === 'importing' ? renderImporting(phase.progress) : null}
      {phase.kind === 'done' ? renderDone(phase.result) : null}
    </>
  );
}

/** 兼容壳：旧路由 → questionBank?view=import（v4 IA M-4）
 *  2026-12-07 C1：直链进入用 reLaunch，站内进入仍 redirectTo；先给占位，不闪空白。 */
export default function QuestionBankImportPage() {
  useEffect(() => {
    openShellTarget('/pages/questionBank/index?view=import');
  }, []);

  return <ShellOpening />;
}
