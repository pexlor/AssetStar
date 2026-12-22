// ExportDataset 列出服务端支持的可选导出数据类别。
export type ExportDataset =
  | 'assets' | 'accounts' | 'prices' | 'returns' | 'snapshots' | 'rates'
  | 'account_list' | 'income' | 'retirement' | 'freedom' | 'salary_settings'
  | 'salary_days' | 'history' | 'account_daily_balances';
// ExportSelection 描述用户的导出范围；assetIds 未指定表示全部当前资产。
export type ExportSelection = {
  datasets: ExportDataset[];
  from?: string;
  to?: string;
  assetIds?: number[];
};

// buildExportURL 验证用户选择并构建只读下载地址，日期包含两端。
export function buildExportURL(selection: ExportSelection): string {
  if (!selection.datasets.length) throw new Error('至少选择一种导出数据');
  if (selection.assetIds && !selection.assetIds.length) throw new Error('至少选择一个资产');
  for (const date of [selection.from, selection.to]) {
    if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)) {
      throw new Error('请选择有效的日期');
    }
  }
  if (selection.from && selection.to && selection.from > selection.to) throw new Error('开始日期不能晚于结束日期');
  const query = new URLSearchParams({ datasets: selection.datasets.join(',') });
  if (selection.from) query.set('from', selection.from);
  if (selection.to) query.set('to', selection.to);
  if (selection.assetIds) query.set('assetIds', selection.assetIds.join(','));
  return `/api/export?${query.toString()}`;
}

// completeBackupURL 返回当前用户完整备份的只读下载地址。
export function completeBackupURL(): string {
  return '/api/backup';
}

// BackupFile 描述恢复前需要在浏览器侧做基础校验的备份文件。
export type BackupFile = { name: string; size: number };
// validBackupFile 校验备份扩展名和 64 MiB 接口上限，避免提交明显无效文件。
export function validBackupFile(file: BackupFile): boolean {
  return /\.zip$/i.test(file.name) && file.size > 0 && file.size <= 64 << 20;
}

// buildRestoreURL 构建备份恢复地址，dryRun 用于先预览且不改写账本。
export function buildRestoreURL(dryRun: boolean): string {
  return dryRun ? '/api/backup/restore?dryRun=true' : '/api/backup/restore';
}
