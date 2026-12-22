import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { buildExportURL, buildRestoreURL, completeBackupURL, validBackupFile } from './data-export';
import type { ExportDataset } from './data-export';

// ExportAsset 描述选择器所需的本人资产标识与名称。
type ExportAsset = { id: number; name: string; code: string | null };
// DataExportProps 提供已登录资产列表、关闭弹窗与恢复成功回调。
type DataExportProps = { assets: ExportAsset[]; onClose: () => void; onRestored?: () => void };
// RestorePreview 描述恢复预览接口返回的备份基本信息与行数。
type RestorePreview = {
  ok: boolean; dryRun: boolean; restored: boolean;
  backup: { format: string; version: number; createdAt: string; rows: Record<string, number> };
  current: Record<string, number>;
  excluded: string[];
};
const choices: { key: ExportDataset; title: string; description: string }[] = [
  { key: 'assets', title: '资产清单', description: '当前金额、份额、币种和备注' },
  { key: 'accounts', title: '账户归属', description: '资产、负债与账户编号、名称、类型和机构' },
  { key: 'prices', title: '股票 / 基金历史行情', description: '每日价格、复权价格或累计净值、货币基金收益' },
  { key: 'returns', title: '历史年化结果', description: '各计算日的 1 / 3 / 5 / 10 年测试结果' },
  { key: 'snapshots', title: '资产每日快照', description: '各资产每天记录的金额、份额和年化' },
  { key: 'rates', title: '汇率历史', description: '所选资产币种的历史人民币汇率' },
  { key: 'account_list', title: '账户清单', description: '全部账户、类型、机构与归档状态' },
  { key: 'income', title: '收入与薪酬设置', description: '月薪、月储蓄、年终奖、奖金和期权设置 JSON' },
  { key: 'retirement', title: '退休目标明细', description: '各项退休目标的金额、币种与版本' },
  { key: 'freedom', title: '财务自由设置', description: '目标金额和情景设置的原始 JSON' },
  { key: 'salary_settings', title: '薪资日历设置', description: '上下班、休息日、发薪日与税后估算 JSON' },
  { key: 'salary_days', title: '每日出勤记录', description: '手工出勤状态、请假时段与版本' },
  { key: 'history', title: '净资产历史', description: '每日净资产、触发方式和汇率日期' },
  { key: 'account_daily_balances', title: '账户每日余额', description: '各账户每天的币种净额及折合人民币' },
];
const tableLabels: Record<string, string> = Object.fromEntries(choices.map(/* 提取表格显示名称。 */ item => [item.key, item.title]));

// DataExport 渲染导出、完整备份和恢复窗口，通过接口下载表格或事务恢复账本。
export function DataExport({ assets, onClose, onRestored }: DataExportProps) {
  const [tab, setTab] = useState<'export' | 'backup'>('export');
  const [datasets, setDatasets] = useState<ExportDataset[]>(['assets']);
  const [allAssets, setAllAssets] = useState(true);
  const [ids, setIds] = useState<number[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [backupError, setBackupError] = useState('');
  const [backupFile, setBackupFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(/* 弹窗打开后聚焦关闭按钮，卸载时取消尚未完成的下载。 */ () => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => { controller.current?.abort(); previous?.focus(); };
  }, []);

  // download 校验选择、处理接口错误，并释放浏览器下载对象。
  async function download(event: FormEvent) {
    event.preventDefault(); setError('');
    try {
      const url = buildExportURL({ datasets, from, to, assetIds: allAssets ? undefined : ids });
      setBusy(true); controller.current = new AbortController();
      const response = await fetch(url, { signal: controller.current.signal });
      if (!response.ok) {
        const result = await response.json().catch(/* 非 JSON 错误仍显示统一的下载失败提示。 */ () => ({}));
        throw new Error(result.error || '导出失败，请重试');
      }
      const blob = await response.blob();
      const filename = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] || `asset-data.${datasets.length > 1 ? 'zip' : 'csv'}`;
      const objectURL = URL.createObjectURL(blob);
      const link = document.createElement('a'); link.href = objectURL; link.download = filename;
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(/* 下载触发后释放对象地址，避免反复导出积累内存。 */ () => URL.revokeObjectURL(objectURL), 1000);
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === 'AbortError')) setError(failure instanceof Error ? failure.message : '导出失败');
    } finally { setBusy(false); }
  }

  // downloadBackup 请求并保存当前用户的完整业务备份 ZIP。
  async function downloadBackup() {
    setBackupError(''); setBusy(true); controller.current = new AbortController();
    try {
      const response = await fetch(completeBackupURL(), { signal: controller.current.signal });
      if (!response.ok) {
        const result = await response.json().catch(/* 非 JSON 错误仍显示统一的下载失败提示。 */ () => ({}));
        throw new Error(result.error || '完整备份失败，请重试');
      }
      const blob = await response.blob();
      const filename = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] || 'assetstar-backup.zip';
      const objectURL = URL.createObjectURL(blob);
      const link = document.createElement('a'); link.href = objectURL; link.download = filename;
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(/* 下载触发后释放对象地址。 */ () => URL.revokeObjectURL(objectURL), 1000);
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === 'AbortError')) setBackupError(failure instanceof Error ? failure.message : '完整备份失败');
    } finally { setBusy(false); }
  }

  // chooseBackup 校验选择的文件并重置之前的恢复预览与确认状态。
  function chooseBackup(file: File | null) {
    setPreview(null); setConfirmed(false); setBackupError('');
    if (file && !validBackupFile(file)) {
      setBackupFile(null);
      setBackupError('请选择不超过 64 MiB 的 .zip 完整备份文件');
      return;
    }
    setBackupFile(file);
  }

  // restore 先调用 dryRun 预览，确认后再使用幂等键提交恢复。
  async function restore(dryRun: boolean) {
    if (!backupFile) return;
    setBackupError(''); setRestoreBusy(true); controller.current = new AbortController();
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/zip' };
      if (!dryRun) headers['Idempotency-Key'] = `restore-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const response = await fetch(buildRestoreURL(dryRun), { method: 'POST', headers, body: backupFile, signal: controller.current.signal });
      const result = await response.json().catch(/* 非 JSON 错误仍显示统一的恢复失败提示。 */ () => ({}));
      if (!response.ok) throw new Error(result.error || '恢复失败，请检查备份文件');
      const data = result as RestorePreview;
      setPreview(data);
      if (!dryRun) {
        setConfirmed(false);
        onRestored?.();
      }
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === 'AbortError')) setBackupError(failure instanceof Error ? failure.message : '恢复失败');
    } finally { setRestoreBusy(false); }
  }

  // handleKeys 支持 Escape 关闭并将键盘焦点限制在导出窗口内。
  function handleKeys(event: React.KeyboardEvent) {
    if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    if (event.key !== 'Tab') return;
    const elements = dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)');
    if (!elements?.length) return;
    const first = elements[0], last = elements[elements.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  const previewRows = preview ? Object.entries(preview.backup.rows).filter(/* 只展示有数据的业务表。 */ ([, count]) => count > 0) : [];
  return <div className="modal-backdrop" onClick={/* 仅点击遮罩空白处关闭弹窗。 */ (event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="modal export-modal" role="dialog" aria-modal="true" aria-labelledby="export-title" ref={dialog} onKeyDown={handleKeys}>
      <button className="modal-close" type="button" aria-label="关闭数据导出" onClick={onClose}>×</button>
      <h2 id="export-title">数据导出与备份</h2>
      <p>导出表格用于查看分析；完整备份 zip 用于在同一账号内整库恢复，不包含账号、令牌、审计日志、行情与汇率缓存。</p>
      <div className="export-tabs" role="tablist" aria-label="导出或备份">
        <button type="button" role="tab" aria-selected={tab === 'export'} className={tab === 'export' ? 'active' : ''} onClick={/* 切换到表格导出。 */ () => { setTab('export'); setError(''); }}>导出表格</button>
        <button type="button" role="tab" aria-selected={tab === 'backup'} className={tab === 'backup' ? 'active' : ''} onClick={/* 切换到完整备份与恢复。 */ () => { setTab('backup'); setBackupError(''); }}>完整备份 / 恢复</button>
      </div>

      {tab === 'export' && <form className="export-form" onSubmit={download}>
        <fieldset disabled={busy}><legend>导出内容</legend>
          {choices.map(/* 为每个数据类别渲染可选项和内容说明。 */ choice => <label className="export-choice" key={choice.key}>
            <input type="checkbox" checked={datasets.includes(choice.key)} onChange={/* 切换当前数据类别。 */ event => setDatasets(event.target.checked ? [...datasets, choice.key] : datasets.filter(/* 排除取消选择的类别。 */ key => key !== choice.key))} />
            <span><strong>{choice.title}</strong><small>{choice.description}</small></span>
          </label>)}
        </fieldset>
        <fieldset disabled={busy}><legend>资产范围</legend>
          <label className="export-choice"><input type="checkbox" checked={allAssets} onChange={/* 切换全部资产与指定资产范围。 */ event => setAllAssets(event.target.checked)} /><span>全部当前资产与负债（{assets.length} 个）</span></label>
          {!allAssets && <div className="export-assets">{assets.map(/* 展示当前账号的可选持仓。 */ asset => <label className="export-choice" key={asset.id}>
            <input type="checkbox" checked={ids.includes(asset.id)} onChange={/* 切换该持仓的导出选择。 */ event => setIds(event.target.checked ? [...ids, asset.id] : ids.filter(/* 排除取消选择的资产编号。 */ id => id !== asset.id))} />
            <span>{asset.name}{asset.code ? ` · ${asset.code}` : ''}</span>
          </label>)}</div>}
        </fieldset>
        <div className="form-two export-dates">
          <label>开始日期<input type="date" value={from} max={to || undefined} disabled={busy} onChange={/* 更新开始日期。 */ event => setFrom(event.target.value)} /></label>
          <label>结束日期<input type="date" value={to} min={from || undefined} disabled={busy} onChange={/* 更新结束日期。 */ event => setTo(event.target.value)} /></label>
        </div>
        <p className="export-hint">日期留空表示全部已缓存历史，范围包含起止日期；资产清单始终导出当前状态。行情不足时仅导出现有记录，空结果保留表头；设置类 JSON 完整保留原值。</p>
        {error && <p className="export-error" role="alert">{error}</p>}
        <button className="primary-button" type="submit" disabled={busy || !datasets.length || (!allAssets && !ids.length)}>{busy ? '正在生成文件…' : '下载所选数据'}</button>
      </form>}

      {tab === 'backup' && <div className="export-form">
        <fieldset disabled={busy || restoreBusy}><legend>下载完整备份</legend>
          <p className="backup-copy">下载当前账号全部资产、负债、账户、历史、收入、退休、财务自由、薪资日历和变更记录。恢复时旧业务数据会被替换，且不会改动作业审计或公共行情缓存。</p>
          <button className="secondary-button" type="button" onClick={downloadBackup} disabled={busy || restoreBusy}>{busy ? '正在生成备份…' : '下载完整备份 ZIP'}</button>
        </fieldset>
        <fieldset disabled={restoreBusy}><legend>从备份恢复</legend>
          <label className="backup-file">选择备份文件（.zip，最大 64 MiB）
            <input type="file" accept=".zip,application/zip" disabled={restoreBusy} onChange={/* 读取所选备份文件并清除旧预览。 */ event => chooseBackup(event.target.files?.[0] || null)} />
          </label>
          <div className="backup-actions">
            <button className="secondary-button" type="button" onClick={/* 先预览备份内容，不修改当前账本。 */ () => restore(true)} disabled={!backupFile || restoreBusy}>{restoreBusy ? '正在校验…' : '预览备份'}</button>
          </div>
          {preview && <div className="backup-preview">
            <p className="backup-meta">{preview.restored ? '恢复已完成' : '预览通过'} · v{preview.backup.version} · {new Date(preview.backup.createdAt).toLocaleString('zh-CN')}</p>
            <div className="backup-table-wrap"><table className="backup-table">
              <thead><tr><th>数据表</th><th>备份</th><th>当前</th></tr></thead>
              <tbody>{previewRows.map(/* 展示每张表在备份与当前账本中的行数差异。 */ ([name, count]) => <tr key={name}><td>{tableLabels[name] || name}</td><td>{count}</td><td>{preview.current[name] ?? 0}</td></tr>)}</tbody>
            </table></div>
            <p className="export-hint">不包含：{preview.excluded.slice(0, 6).join('、')} 等账号、审计与公共缓存表。</p>
            {!preview.restored && <>
              <label className="backup-confirm"><input type="checkbox" checked={confirmed} onChange={/* 让用户明确确认覆盖当前业务数据。 */ event => setConfirmed(event.target.checked)} /><span>我已确认将当前账号的业务数据替换为此备份</span></label>
              <button className="danger-button" type="button" onClick={/* 使用幂等键提交恢复，成功后刷新页面数据。 */ () => restore(false)} disabled={!confirmed || restoreBusy}>{restoreBusy ? '正在恢复…' : '确认覆盖并恢复'}</button>
            </>}
            {preview.restored && <p className="backup-success" role="status">数据已恢复，刷新页面即可查看最新账本。</p>}
          </div>}
        </fieldset>
        {backupError && <p className="export-error" role="alert">{backupError}</p>}
        <p className="export-hint">恢复前建议先下载当前完整备份。恢复在单个数据库事务中执行，失败会完整回滚；恢复成功后当前会话保持登录。</p>
      </div>}
    </div>
  </div>;
}
