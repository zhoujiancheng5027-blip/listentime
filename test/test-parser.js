/*
 * test-parser.js —— 端到端测试：直接跑真实的解析代码
 * 用法：node test/test-parser.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const fflate = require('../assets/vendor/fflate.js');
const P = require('../assets/health-parser.js');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
}
function near(a, b, tol = 0.01) { return Math.abs(a - b) <= tol; }

const FIX = path.join(__dirname, 'fixtures');
const xml = fs.readFileSync(path.join(FIX, 'export.xml'), 'utf8');
const expected = JSON.parse(fs.readFileSync(path.join(FIX, 'expected.json'), 'utf8'));

/* --------------------------------------------------- 结果与预期值对比 */

function compare(label, res) {
  const got = {};
  for (const d of res.devices) {
    got[d.key] = { total: d.totalSec, days: d.days, count: d.count };
  }
  const expKeys = Object.keys(expected).sort();
  const gotKeys = Object.keys(got).sort();

  ok(label + ' · 设备集合一致', JSON.stringify(expKeys) === JSON.stringify(gotKeys),
    '预期 [' + expKeys.join(', ') + ']，实际 [' + gotKeys.join(', ') + ']');

  for (const k of expKeys) {
    if (!got[k]) continue;
    const e = expected[k], g = got[k];
    ok(label + ' · ' + k + ' 总时长 ' + (e.total / 60).toFixed(1) + ' 分钟',
      near(g.total, e.total), '实际 ' + (g.total / 60).toFixed(2) + ' 分钟');

    const eDays = Object.keys(e.days).sort();
    const gDays = Object.keys(g.days).sort();
    ok(label + ' · ' + k + ' 天数一致', JSON.stringify(eDays) === JSON.stringify(gDays),
      '预期 ' + eDays.length + ' 天，实际 ' + gDays.length + ' 天');

    let dayOk = true, bad = '';
    for (const day of eDays) {
      if (!near(g.days[day] || 0, e.days[day])) {
        dayOk = false;
        bad = day + ' 预期 ' + e.days[day].toFixed(0) + 's 实际 ' + (g.days[day] || 0).toFixed(0) + 's';
        break;
      }
    }
    ok(label + ' · ' + k + ' 每天时长正确', dayOk, bad);
  }
}

/* ------------------------------------------------------------ 用例 1 */

console.log('\n[1] 解析 export.xml（一次性喂入）');
{
  const res = P.parseString(xml);
  console.log('    记录: 扫描 %d 条, 命中 %d, 丢弃 %d', res.stats.records, res.stats.matched, res.stats.invalid);
  ok('命中的都是耳机音频记录', res.stats.matched === 10 * 30 + 1 + 2 + 1, '实际 ' + res.stats.matched);
  ok('坏日期/超长记录被丢弃', res.stats.invalid === 2, '实际 ' + res.stats.invalid);
  ok('未知设备没有出现', !res.devices.some(d => /too long|broken|step device/i.test(d.name)),
    res.devices.map(d => d.name).join(', '));
  compare('xml', res);
}

/* ------------------------------------------------------------ 用例 2 */

console.log('\n[2] 分块边界（每 997 字符一块，标签会被切开）');
{
  const session = P.createSession();
  for (let i = 0; i < xml.length; i += 997) session.push(xml.slice(i, i + 997));
  const res = session.end();
  compare('997', res);
}

/* ------------------------------------------------------------ 用例 3 */

console.log('\n[3] 极端分块（每 1 个字符一块）');
{
  const session = P.createSession();
  for (let i = 0; i < xml.length; i++) session.push(xml[i]);
  const res = session.end();
  compare('1byte', res);
}

/* ------------------------------------------------------------ 用例 4 */

console.log('\n[4] 直接读 export.zip（fflate 流式解压，跟网页里同一套逻辑）');
(async function () {
  const buf = fs.readFileSync(path.join(FIX, 'export.zip'));
  const decoder = new TextDecoder('utf-8');
  const session = P.createSession();

  await new Promise((resolve, reject) => {
    let settled = false, found = false;
    const unzip = new fflate.Unzip((entry) => {
      if (!/(^|\/)export\.xml$/i.test(entry.name)) {
        entry.ondata = () => {};
        entry.start();
        return;
      }
      found = true;
      entry.ondata = (err, chunk, final) => {
        if (err) { if (!settled) { settled = true; reject(err); } return; }
        if (chunk && chunk.length) session.push(decoder.decode(chunk, { stream: !final }));
        if (final && !settled) { settled = true; resolve(); }
      };
      entry.start();
    });
    unzip.register(fflate.UnzipInflate);
    const CHUNK = 4096;
    for (let off = 0; off < buf.length; off += CHUNK) {
      const slice = new Uint8Array(buf.subarray(off, Math.min(off + CHUNK, buf.length)));
      unzip.push(slice, off + CHUNK >= buf.length);
    }
    setTimeout(() => { if (!settled) { settled = true; reject(new Error('解压超时')); } }, 8000);
  });

  const res = session.end();
  ok('zip · 只取 export.xml（忽略 export_cda.xml）', res.stats.matched > 0, '命中 ' + res.stats.matched);
  compare('zip', res);

  /* ------------------------------------------------------------ 用例 5 */
  console.log('\n[5] 单元测试');
  {
    const d = P.parseAppleDate('2026-01-01 09:00:00 +0800');
    ok('日期解析 · +0800', d && d.off === 480 && new Date(d.utc).toISOString() === '2026-01-01T01:00:00.000Z',
      d && new Date(d.utc).toISOString());

    const z = P.parseAppleDate('2026-01-01 09:00:00 +0000');
    ok('日期解析 · +0000', z && new Date(z.utc).toISOString() === '2026-01-01T09:00:00.000Z');

    const neg = P.parseAppleDate('2026-01-01 09:00:00 -0500');
    ok('日期解析 · -0500', neg && new Date(neg.utc).toISOString() === '2026-01-01T14:00:00.000Z',
      neg && new Date(neg.utc).toISOString());

    ok('日期解析 · 非法值返回 null', P.parseAppleDate('not-a-date') === null);
    ok('日期解析 · 无时区也能解析', !!P.parseAppleDate('2026-01-01 09:00:00'));

    ok('设备名 · 带 manufacturer',
      P.deviceName('<<HKDevice: 0x1> name:AirPods Pro, manufacturer:Apple Inc., model:A2084>') === 'AirPods Pro');
    ok('设备名 · 只有 name',
      P.deviceName('<<HKDevice: 0x1> name:EarPods, manufacturer:Apple Inc.>') === 'EarPods');
    ok('设备名 · 缺 device 时回退 sourceName',
      P.deviceName(undefined, 'iPhone') === 'iPhone');
    ok('设备名 · 名字里有逗号',
      P.deviceName('<<HKDevice: 0x1> name:小明的 AirPods, 2号, manufacturer:Apple Inc.>') === '小明的 AirPods, 2号');

    ok('区间并集 · 重叠只算一次',
      P.unionIntervals([[0, 1000, 0], [500, 1500, 0]]).reduce((a, i) => a + i[1] - i[0], 0) === 1500);
    ok('区间并集 · 相隔较远不合并',
      P.unionIntervals([[0, 1000, 0], [5000, 6000, 0]]).length === 2);
  }

  console.log('\n----------------------------------------');
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('测试异常:', e);
  process.exit(1);
});
