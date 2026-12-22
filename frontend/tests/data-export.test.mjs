import test from 'node:test';
import assert from 'node:assert/strict';
import {buildExportURL} from '../src/data-export.ts';

test('export choices and asset scope reach the API without losing date boundaries', /* 验证选择、资产范围和日期边界正确编码。 */ ()=>{
 const u=new URL(buildExportURL({datasets:['assets','prices'],from:'2026-01-01',to:'2026-10-05',assetIds:[3,8]}),'http://localhost');
 assert.equal(u.pathname,'/api/export');assert.equal(u.searchParams.get('datasets'),'assets,prices');
 assert.equal(u.searchParams.get('assetIds'),'3,8');assert.equal(u.searchParams.get('from'),'2026-01-01');assert.equal(u.searchParams.get('to'),'2026-10-05');
});
test('empty selection and invalid dates cannot start a download', /* 验证无效选择和日期不能下载。 */ ()=>{
 assert.throws(()=>buildExportURL({datasets:[]}),/至少/);
 assert.throws(()=>buildExportURL({datasets:['assets'],assetIds:[]}),/资产/);
 assert.throws(()=>buildExportURL({datasets:['prices'],from:'2026-02-30'}),/日期/);
 assert.throws(()=>buildExportURL({datasets:['prices'],from:'2026-10-05',to:'2026-10-01'}),/开始/);
});
test('all-assets export omits the asset filter and accepts an open date range', /* 验证全部资产与开放日期范围。 */ ()=>{
 const u=new URL(buildExportURL({datasets:['assets'],to:'2026-10-05'}),'http://localhost');
 assert.equal(u.searchParams.has('assetIds'),false);assert.equal(u.searchParams.has('from'),false);
});
import { buildRestoreURL, completeBackupURL, validBackupFile } from '../src/data-export.ts';

test('extended export datasets are accepted by the URL builder', /* 验证新增设置与历史类别会原样传给接口。 */ ()=>{
 const u=new URL(buildExportURL({datasets:['income','salary_settings','history','account_daily_balances']}),'http://localhost');
 assert.equal(u.searchParams.get('datasets'),'income,salary_settings,history,account_daily_balances');
});
test('backup and restore URLs and file checks are stable', /* 验证完整备份与恢复地址、文件类型和大小限制。 */ ()=>{
 assert.equal(completeBackupURL(),'/api/backup');
 assert.equal(buildRestoreURL(true),'/api/backup/restore?dryRun=true');
 assert.equal(buildRestoreURL(false),'/api/backup/restore');
 assert.equal(validBackupFile({name:'assetstar-backup.zip',size:1024}),true);
 assert.equal(validBackupFile({name:'backup.ZIP',size:1}),true);
 assert.equal(validBackupFile({name:'backup.csv',size:1024}),false);
 assert.equal(validBackupFile({name:'backup.zip',size:0}),false);
 assert.equal(validBackupFile({name:'backup.zip',size:(64<<20)+1}),false);
});
