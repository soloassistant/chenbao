import { useCallback, useEffect, useState } from 'react';
import { View, Text, Textarea, Button, ScrollView } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { useT } from '@/store/language';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import { apiLedgerAdd, apiLedgerAddCategory, apiLedgerCategories, apiLedgerEntries, apiLedgerInit, type LedgerAddPayload } from '@/services/api';
import { parseLedgerImport, type LedgerImportResult } from '@/utils/ledgerImport';
import { currentMonthStr } from '@/utils/ledgerAggregate';
import { disabledAttr } from '@/utils/buttonDisabled';
import type { LedgerCategory, LedgerEntry } from '@/types';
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
  | { kind: 'confirm'; result: LedgerImportResult; sourceName: string; categories: LedgerCategory[] }
  | { kind: 'importing'; done: number; total: number }
  | { kind: 'done'; imported: number; failed: LedgerImportFailure[] };

/**
 * 导入写入用的载荷类型。
 * ⚠ `api.ts` 的 `LedgerAddPayload` 目前**没有** externalId 字段（api.ts 不在本次改动范围内），
 *   但 `apiLedgerAdd` 是**整体透传**（api.ts:626 → `ledgerAddEntry(payload)`）
 *   ⇒ 运行时 externalId 会原样传到 addEntry 并**落库**（P0-B 的关键：落库了重复导入才去得掉重）。
 *   这里用交叉类型把它声明出来；等 api.ts 补上 `externalId?: string` 后可以删掉这段。
 */
type LedgerAddPayloadWithExternalId = LedgerAddPayload & { externalId?: string };

/** 预览行（一行 = 一条将写入的账） */
export interface LedgerPreviewRow {
  /** React key */
  key: string;
  /** 记账日期 */
  date: string;
  /** 收支方向（2026-12-02：原先是中文「收入/支出」字面量 ⇒ 英文界面露中文；现在给数据，文案由页面 t() 渲染） */
  kind: 'income' | 'expense';
  /** 金额文案（¥x.xx） */
  amountText: string;
  /** 分类名（本机没有的用导出里带回来的名字） */
  categoryName: string;
  /** 方向是**推断**得出（账单没写「收/支」）⇒ 必须让用户看见 */
  inferred: boolean;
}

/** 预览最多列多少行（再多页面也读不完；但要如实告诉用户「共 N 条」） */
export const LEDGER_PREVIEW_LIMIT = 50;

/**
 * 生成确认页的预览行（**纯函数**）。
 *
 * ★ 2026-11-29（P1-5）：改前行为：确认页**只给一个总数**（willImport N 条），
 *   不列将写入的每一行 ⇒ P0 类错误（收入被记成支出、重复导入翻倍）**完全不可察觉** ——
 *   用户点「确认」就把错账写进去了，而且页面不报错。
 *   现在：列出前 50 条的日期/方向/金额/分类名，**方向靠推断得出的行单独标出来**。
 *
 * 抽成纯函数（而不是写在 JSX 里）是为了能**脱离页面**被门禁直接验：
 * 「真的列出了每一行」「推断行真的被标出来」都要能证伪，而不是靠人眼看代码。
 */
export function buildLedgerPreviewRows(
  result: LedgerImportResult,
  categories: LedgerCategory[]
): LedgerPreviewRow[] {
  const inferred = new Set(result.inferredEntryIds || []);
  return result.entries.slice(0, LEDGER_PREVIEW_LIMIT).map((e, i) => ({
    key: `${e.id}-${i}`,
    date: e.date,
    // 2026-12-02：原先这里塞的是中文「收入/支出」⇒ 英文界面直接露中文。
    // 现在只给**数据**（income/expense），文案由页面用 t() 渲染。
    kind: e.kind,
    amountText: `¥${e.amount.toFixed(2)}`,
    categoryName: categoryNameOf(e.categoryId, categories, result),
    inferred: inferred.has(e.id)
  }));
}

/**
 * 换设备/恢复备份：导出文件里**带回来的分类**本机可能还没有 ⇒ 先在本机建出来，
 * 否则这些分类下的条目会被整批拒收（P1-1；实测 jsonOnFreshDevice imported=1/rejected=1）。
 *
 * 建好后要把条目上的「导出 id」换成「本机 id」（本机新建分类的 id 是新生成的）。
 * 返回映射表（导出 id → 本机 id）。
 *
 * ⚠ `addCategory` 是**注入**的（不直接依赖 api 层）⇒ 门禁能在不接 Taro 的情况下
 *   真的跑一遍「建分类 + 回填 id」，而不是只能读源码猜它写没写。
 */
export async function ensureImportedCategories(
  missing: LedgerCategory[],
  known: LedgerCategory[],
  addCategory: (name: string, kind: LedgerCategory['kind'], icon?: string) => Promise<LedgerCategory | null>
): Promise<Record<string, string>> {
  const map: Record<string, string> = {};
  for (const c of missing) {
    // 本机已经有同名同向的分类 ⇒ 直接用它，别建出两个「餐饮」
    const same = known.find((x) => x.name === c.name && x.kind === c.kind);
    if (same) {
      map[c.id] = same.id;
      continue;
    }
    const created = await addCategory(c.name, c.kind, c.icon);
    if (created) map[c.id] = created.id;
  }
  return map;
}

/** 预览里显示的是**分类名**（不是 id）：本机没有的（导出带回来的）用导出里的名字 */
function categoryNameOf(id: string, cats: LedgerCategory[], result: LedgerImportResult): string {
  return cats.find((c) => c.id === id)?.name || result.missingCategories.find((c) => c.id === id)?.name || id;
}

/**
 * 记账导入页（2026-11-27；2026-12-10 重做「数据来源」这一段）。
 *
 * 只有**一条**真实可用的路：把账单文件交给本机解析。
 *   · 支付宝导出的 CSV（GBK + 前置说明行）→ utils/ledgerImport.ts 判编码、找表头；
 *   · 微信支付导出的 xlsx（前置十几行说明）→ utils/ledgerImport/xlsx.ts 只读第一张表；
 *   · 银行流水 CSV / Excel（收入、支出分两列）→ 同一套列识别。
 *   文件只在本机解析，不上传、不出网。
 *
 * ★ 2026-12-10 删掉了原来的「数据来源授权」区块。原因（诊断证据）：
 *   那个「授权」按钮**不连任何平台**（点击后实测 0 个网络请求），只是把用户手填的一行字
 *   存进设备本地存储 `mb_ledger_sources`，然后弹「已授权「支付宝账单」」。
 *   支付宝 / 微信支付 / 银行都没有对个人开发者开放的「账单授权拉取」接口
 *   （只有面向商户的账单接口，要商户资质与密钥），所以这个入口**永远走不通**，
 *   而它还会让用户以为自己已经授权成功。现在改成如实说明「文件从哪导出」。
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
  /** 「账单文件从哪导出」的步骤默认收起（三段步骤太长，且多数时候用户只需要选文件） */
  const [guideOpen, setGuideOpen] = useState(false);

  /** 读本机账目与分类（api 层返回 Promise ⇒ 必须 await） */
  const reload = useCallback(async () => {
    apiLedgerInit();
    await Promise.all([apiLedgerCategories(), apiLedgerEntries()]);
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
      setPhase({ kind: 'confirm', result, sourceName: fileName, categories: cats });
    } catch (err) {
      console.error('[LedgerImport] preview failed:', err);
      Taro.showToast({ title: t('ledgerImport.importFailed'), icon: 'none' });
    }
  }, [fileBytes, fileName, pasteText, t]);

  /**
   * 换设备/恢复备份：导出文件里**带回来的分类**本机可能还没有 ⇒ 先在本机建出来，
   * 否则这些分类下的条目会被整批拒收（P1-1；实测 jsonOnFreshDevice imported=1/rejected=1）。
   *
   * 实现见模块级的 ensureImportedCategories（纯逻辑，api 层由调用处注入）。
   */

  /** 确认导入：逐条走既有写入通道（apiLedgerAdd）⇒ 同步钩子与统计口径都不需要额外照顾
   *
   *  ★ 2026-11-29 两处补齐：
   *   ① **「正在导入」阶段 + 进度**：改前没有这一步，页面像卡住了，用户不知道在做什么；
   *   ② **失败不再静默跳过**：改前 `if (ok) written += 1;` 之外什么都不做，
   *      部分失败被吞、done 阶段只报成功数。现在逐条记账并报「成功 N / 失败 M」。
   */
  const confirmImport = useCallback(async () => {
    if (phase.kind !== 'confirm') return;
    const { result, categories: cats } = phase;
    // ★ 2026-11-29（P1-1）：先把导出里带回来、本机还没有的分类建出来，
    //   再把条目上的「导出 id」换成「本机 id」—— 否则这些条目写不进去（分类不存在会被 addEntry 拒）。
    const idMap = await ensureImportedCategories(result.missingCategories, cats, apiLedgerAddCategory);
    const entries = result.entries.map((e) =>
      idMap[e.categoryId] ? { ...e, categoryId: idMap[e.categoryId] } : e
    );
    const total = entries.length;
    // 先切到「正在导入」态，让进度先渲染出来（否则 await 期间页面毫无反馈）
    setPhase({ kind: 'importing', done: 0, total });
    let written = 0;
    const failed: LedgerImportFailure[] = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      try {
        // ★ 2026-11-29（P0-B）：**必须带上交易号**。
        //   改前行为：交易号只活在解析结果里，写盘时丢掉 ⇒ 本机条目只剩「同日同额」键，
        //   再导入同一份文件时键对不上 ⇒ 全部条目再写一遍（收入/支出翻倍，且没有撤销入口）。
        const payload: LedgerAddPayloadWithExternalId = {
          amount: e.amount,
          kind: e.kind,
          categoryId: e.categoryId,
          note: e.note,
          date: e.date,
          externalId: e.externalId
        };
        const ok = await apiLedgerAdd(payload);
        if (ok) written += 1;
        else failed.push({ row: i + 1, note: t('ledgerImport.writeRejected'), entry: e });
      } catch (err) {
        console.error('[LedgerImport] write row failed:', err);
        failed.push({ row: i + 1, note: t('ledgerImport.writeRejected'), entry: e });
      }
      setPhase({ kind: 'importing', done: i + 1, total });
    }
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
        // 重试也要带交易号（P0-B）：否则重试出来的条目没有稳定的去重键
        const payload: LedgerAddPayloadWithExternalId = {
          amount: e.amount,
          kind: e.kind,
          categoryId: e.categoryId,
          note: e.note,
          date: e.date,
          externalId: e.externalId
        };
        const ok = await apiLedgerAdd(payload);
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

  const handleBack = useCallback(() => {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/ledger/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/ledger/index' });
  }, []);

  const hasContent = fileBytes ? fileBytes.length > 0 : !!pasteText.trim();

  /**
   * 这批账目落在哪几个月（2026-12-10）。
   * 为什么要说：记账页**按自然月显示本月**，导入上个月的账单后本月列表不会多出条目 ——
   * 用户很容易以为「没导进来」。这里提前如实告诉他是哪个月、本月看不看得到。
   */
  const batchMonths =
    phase.kind === 'confirm'
      ? Array.from(new Set(phase.result.entries.map((e) => e.date.slice(0, 7)))).sort()
      : [];
  const batchOutsideThisMonth =
    batchMonths.length > 0 && !batchMonths.includes(currentMonthStr());

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.backButton} onClick={handleBack}>
        <Text className={styles.backIcon}>‹</Text>
        <Text className={styles.backText}>{t('common.back')}</Text>
      </View>

      <Text className={styles.title}>{t('ledgerImport.title')}</Text>
      <Text className={styles.intro}>{t('ledgerImport.intro')}</Text>

      {/* 账单文件从哪导出：默认收起（三步说明太长，首屏只放一行入口） */}
      <Text className={styles.guideToggle} onClick={() => setGuideOpen((v) => !v)}>
        {guideOpen ? t('ledgerImport.guideClose') : t('ledgerImport.guideOpen')}
      </Text>
      {guideOpen ? (
        <View className={styles.guideBlock}>
          <Text className={styles.guideLine}>{t('ledgerImport.guideAlipay')}</Text>
          <Text className={styles.guideLine}>{t('ledgerImport.guideWechat')}</Text>
          <Text className={styles.guideLine}>{t('ledgerImport.guideBank')}</Text>
          <Text className={styles.warnLine}>{t('ledgerImport.guideNoAuth')}</Text>
        </View>
      ) : null}
      <Text className={styles.intro}>{t('ledgerImport.formats')}</Text>
      <Text className={styles.intro}>{t('ledgerImport.categoryHint')}</Text>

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
          {batchMonths.length > 0 ? (
            <Text className={styles.statLine}>
              {t('ledgerImport.batchMonths', { months: batchMonths.join('、') })}
            </Text>
          ) : null}
          {batchOutsideThisMonth ? (
            <Text className={styles.warnLine}>{t('ledgerImport.batchOutsideMonth')}</Text>
          ) : null}
          {phase.result.duplicates > 0 ? (
            <Text className={styles.statLine}>
              {t('ledgerImport.skippedDup', { n: String(phase.result.duplicates) })}
            </Text>
          ) : null}
          {/* 「不计收支 / 转账 / 分隔汇总行」：跳过不是拒收 —— 但必须逐行让用户看见 */}
          {phase.result.skipped.length > 0 ? (
            <Text className={styles.statLine}>
              {t('ledgerImport.skippedTitle', { n: String(phase.result.skipped.length) })}
            </Text>
          ) : null}
          {phase.result.rejected.length > 0 ? (
            <Text className={styles.warnLine}>
              {t('ledgerImport.rejectedTitle', { n: String(phase.result.rejected.length) })}
            </Text>
          ) : null}
          {phase.result.unknownCategories.length > 0 ? (
            <Text className={styles.warnLine}>
              {t('ledgerImport.unknownCats', { names: phase.result.unknownCategories.join('、') })}
            </Text>
          ) : null}
          {/* 换设备/恢复备份：导出带回来的分类本机还没有 ⇒ 导入时会先建出来 */}
          {phase.result.missingCategories.length > 0 ? (
            <Text className={styles.warnLine}>
              {t('ledgerImport.missingCats', {
                n: String(phase.result.missingCategories.length),
                names: phase.result.missingCategories.map((c) => c.name).join('、')
              })}
            </Text>
          ) : null}
          {/*
            ★ 2026-11-29（P1-5）：确认页必须**列出将写入的每一行**。
            改前行为：只给一个总数（willImport N 条）⇒ P0 类错误（收入被记成支出、重复导入翻倍）
            完全不可察觉 —— 用户点「确认」就把错账写进去了。
            现在预览前 50 条（日期 / 方向 / 金额 / 分类名），
            **方向靠推断得出的行单独标出来**（账单没写「收/支」，是按金额符号推的）。
            行数据由纯函数 buildLedgerPreviewRows 生成（门禁能脱离页面直接验）。
          */}
          {phase.result.entries.length > 0 ? (
            <View>
              <Text className={styles.statLine}>
                {t('ledgerImport.previewRows', {
                  shown: String(Math.min(LEDGER_PREVIEW_LIMIT, phase.result.entries.length)),
                  n: String(phase.result.entries.length)
                })}
              </Text>
              <ScrollView className={styles.rejectList} scrollY>
                {buildLedgerPreviewRows(phase.result, phase.categories).map((row) => (
                  <Text key={row.key} className={styles.statLine}>
                    {`${row.date} · ${t(row.kind === 'income' ? 'ledger.kindIncome' : 'ledger.kindExpense')} · ${row.amountText} · ${row.categoryName}${
                      row.inferred ? ` · ${t('ledgerImport.inferredMark')}` : ''
                    }`}
                  </Text>
                ))}
              </ScrollView>
            </View>
          ) : null}
          {/*
            ★ 2026-12-10：**无法识别的行必须逐行说明原因**（旧版只给数量，用户不知道哪一行坏了）。
            行号 + 具体原因（含出错的值）都能对上原始文件，用户能自己回去改。
          */}
          {phase.result.rejected.length > 0 ? (
            <ScrollView className={styles.rejectList} scrollY>
              {phase.result.rejected.slice(0, 50).map((r, i) => (
                <Text key={`${r.row}-${i}`} className={styles.rejectLine}>
                  {t('ledgerImport.rejectLine', { row: String(r.row), detail: r.detail })}
                </Text>
              ))}
            </ScrollView>
          ) : null}
          {phase.result.skipped.length > 0 ? (
            <ScrollView className={styles.rejectList} scrollY>
              {phase.result.skipped.slice(0, 50).map((s, i) => (
                <Text key={`${s.row}-${i}`} className={styles.rejectLine}>
                  {t('ledgerImport.rejectLine', { row: String(s.row), detail: s.detail })}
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
                {phase.failed.slice(0, 50).map((f, i) => (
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
    </View>
  );
}

export default LedgerImportPage;
