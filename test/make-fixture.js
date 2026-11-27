/*
 * make-fixture.js —— 生成一份「可验算」的假健康导出包，用于端到端测试
 *
 * 每副耳机的总时长、每天时长都是事先算好的常量，测试脚本再跟解析结果对一遍。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const fflate = require('../assets/vendor/fflate.js');
const P = require('../assets/health-parser.js');

const OFF = 480; // +0800
const TZ = '+0800';
const DAY = 86400000;

const records = [];
const expected = {}; // deviceKey -> { total, days: { 'YYYY-MM-DD': sec } }

function pad(n, w = 2) { return String(n).padStart(w, '0'); }

function appleDate(utcMs, off) {
  const d = new Date(utcMs + off * 60000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} ${TZ}`;
}

/** 某天当地 09:00 对应的 UTC 毫秒（以 2026-01-01 为第 0 天） */
function day9(offset) {
  return Date.UTC(2026, 0, 1, 9, 0, 0) - OFF * 60000 + offset * DAY;
}

function deviceAttr(name, model) {
  return `<<HKDevice: 0x282abc1f0> name:${name}, manufacturer:Apple Inc., model:${model}, ` +
    `hardware:1.0.0, software:6A321>`;
}

/** 把记录写进 XML 数组；记录本身不参与期望值计算 */
function record(deviceName, startUtc, durSec, opts = {}) {
  const raw = opts.deviceRaw !== undefined ? opts.deviceRaw : deviceAttr(deviceName, opts.model || 'A2084');
  records.push({
    type: opts.type || 'HKQuantityTypeIdentifierHeadphoneAudioExposure',
    sourceName: opts.sourceName || 'iPhone',
    device: raw,
    unit: 'dBASPL',
    startDate: opts.badDate ? 'not-a-date' : appleDate(startUtc, OFF),
    endDate: opts.badDate ? 'not-a-date' : appleDate(startUtc + durSec * 1000, OFF),
    value: opts.value != null ? opts.value : 68
  });
}

/** 手工声明期望值（逐天拆分，与解析器实现相互独立） */
function expectSec(deviceKey, startUtc, durSec) {
  const e = expected[deviceKey] || (expected[deviceKey] = { total: 0, days: {} });
  let s = startUtc + OFF * 60000;
  const end = startUtc + durSec * 1000 + OFF * 60000;
  while (s < end) {
    const dayStart = Math.floor(s / DAY) * DAY;
    const segEnd = Math.min(end, dayStart + DAY);
    const k = P.dayKey(s);
    e.days[k] = (e.days[k] || 0) + (segEnd - s) / 1000;
    e.total += (segEnd - s) / 1000;
    s = segEnd;
  }
}

/* ------------------------------------------------------------------ 场景 */

// 1) AirPods Pro：连续 10 天，每天当地 12:00 起听 30 分钟（每 60 秒一条样本）
for (let d = 0; d < 10; d++) {
  const start = day9(d) + 3 * 3600000;
  for (let m = 0; m < 30; m++) record('AirPods Pro', start + m * 60000, 60, { value: 70 });
  expectSec('airpods pro', start, 30 * 60);
}

// 2) EarPods：23:40 → 次日 00:20，验证跨零点切分（当天 20 分钟 + 次日 20 分钟）
{
  const start = day9(3) + 14 * 3600000 + 40 * 60000; // 当地 23:40
  record('EarPods', start, 40 * 60, {
    value: 62,
    deviceRaw: '<<HKDevice: 0x1> name:EarPods, manufacturer:Apple Inc.>'
  });
  expectSec('earpods', start, 40 * 60);
}

// 3) Beats Studio：两条样本互相重叠 50%，验证「并集」而不是简单相加
{
  const start = day9(12) + 3600000;
  record('Beats Studio', start, 600, { value: 75 });
  record('Beats Studio', start + 300000, 600, { value: 75 });
  expectSec('beats studio', start, 900); // 取并集：10 分钟 + 5 分钟
}

// 4) 设备名里带 & 和中文，验证 XML 实体解码
{
  const start = day9(1) + 7200000;
  record('王小明 & AirPods Max', start, 1800, { value: 66 });
  expectSec('王小明 & airpods max', start, 30 * 60);
}

// 5) 干扰项：别的类型、坏日期、超长时长（都应该被丢掉）
record('Step Device', day9(0), 60, { type: 'HKQuantityTypeIdentifierStepCount' });
record('Broken', day9(0), 60, { badDate: true });
record('Too Long', day9(0), 10 * 3600); // 超过 6 小时 → 丢弃

/* -------------------------------------------------------------- XML 组装 */

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const L = [];
L.push('<?xml version="1.0" encoding="UTF-8"?>');
L.push('<!DOCTYPE HealthData [ <!ELEMENT HealthData (ExportDate, Me, Record*, Workout*)> ]>');
L.push('<HealthData locale="zh_CN">');
L.push(' <ExportDate value="2026-11-26 21:00:00 +0800"/>');
L.push(' <Me HKCharacteristicTypeIdentifierDateOfBirth="1990-01-01" HKCharacteristicTypeIdentifierBiologicalSex="HKBiologicalSexMale"/>');
L.push(' <!-- 下面是记录 -->');
for (const r of records) {
  L.push(` <Record type="${r.type}" sourceName="${r.sourceName}" sourceVersion="17.4" ` +
    `device="${esc(r.device)}" unit="${r.unit}" creationDate="${r.startDate}" ` +
    `startDate="${r.startDate}" endDate="${r.endDate}" value="${r.value}"/>`);
}
L.push(' <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30" durationUnit="min" startDate="2026-01-02 08:00:00 +0800" endDate="2026-01-02 08:30:00 +0800">');
L.push('  <WorkoutEvent type="HKWorkoutEventTypeSegment" date="2026-01-02 08:10:00 +0800"/>');
L.push(' </Workout>');
L.push('</HealthData>');
const xml = L.join('\n');

/* ------------------------------------------------------------- 打包输出 */

const zipped = fflate.zipSync({
  'apple_health_export/export.xml': fflate.strToU8(xml),
  'apple_health_export/export_cda.xml': fflate.strToU8('<ClinicalDocument>干扰项</ClinicalDocument>'),
  'apple_health_export/workout-routes/route.gpx': fflate.strToU8('<gpx></gpx>')
}, { level: 6 });

const outDir = path.join(__dirname, 'fixtures');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'export.zip'), Buffer.from(zipped));
fs.writeFileSync(path.join(outDir, 'export.xml'), xml, 'utf8');
fs.writeFileSync(path.join(outDir, 'expected.json'), JSON.stringify(expected, null, 2), 'utf8');

console.log('记录条数:', records.length);
console.log('预期设备:');
for (const k of Object.keys(expected)) {
  console.log(`  ${k} = ${(expected[k].total / 60).toFixed(1)} 分钟 (${Object.keys(expected[k].days).length} 天)`);
}
console.log('export.xml:', (xml.length / 1024).toFixed(1), 'KB   export.zip:', (zipped.length / 1024).toFixed(1), 'KB');
