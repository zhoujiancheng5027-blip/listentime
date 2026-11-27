/*
 * bench.js —— 解析速度基准（模拟真实导出：绝大多数记录与耳机无关）
 * 用法：node test/bench.js [MB]
 */
'use strict';

const P = require('../assets/health-parser.js');

const targetMB = Number(process.argv[2] || 40);
const TARGET = targetMB * 1024 * 1024;

const TYPES = [
  'HKQuantityTypeIdentifierStepCount',
  'HKQuantityTypeIdentifierHeartRate',
  'HKQuantityTypeIdentifierActiveEnergyBurned',
  'HKQuantityTypeIdentifierDistanceWalkingRunning',
  'HKCategoryTypeIdentifierSleepAnalysis'
];

const parts = ['<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="zh_CN">\n'];
let size = 0;
let i = 0;
let headphone = 0;

const base = Date.UTC(2025, 0, 1, 0, 0, 0);
function d(ms) {
  const x = new Date(ms + 8 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return `${x.getUTCFullYear()}-${p(x.getUTCMonth() + 1)}-${p(x.getUTCDate())} ` +
    `${p(x.getUTCHours())}:${p(x.getUTCMinutes())}:${p(x.getUTCSeconds())} +0800`;
}

while (size < TARGET) {
  const line = [];
  for (let k = 0; k < 2000; k++, i++) {
    const t = base + i * 60000;
    if (i % 40 === 0) {
      headphone++;
      line.push(` <Record type="HKQuantityTypeIdentifierHeadphoneAudioExposure" sourceName="iPhone" ` +
        `sourceVersion="17.4" device="&lt;&lt;HKDevice: 0x282abc1f0&gt; name:AirPods Pro, manufacturer:Apple Inc., ` +
        `model:A2084, hardware:1.0.0, software:6A321&gt;" unit="dBASPL" creationDate="${d(t)}" ` +
        `startDate="${d(t)}" endDate="${d(t + 60000)}" value="68"/>`);
    } else {
      const type = TYPES[i % TYPES.length];
      line.push(` <Record type="${type}" sourceName="Apple Watch" sourceVersion="10.4" ` +
        `device="&lt;&lt;HKDevice: 0x282998b30&gt; name:Apple Watch, manufacturer:Apple Inc., ` +
        `model:Watch6,18, hardware:Watch6,18, software:10.4&gt;" unit="count" ` +
        `creationDate="${d(t)}" startDate="${d(t)}" endDate="${d(t + 60000)}" value="${i % 900}"/>`);
    }
  }
  const chunk = line.join('\n') + '\n';
  parts.push(chunk);
  size += chunk.length;
}
parts.push('</HealthData>');

const xml = parts.join('');
console.log(`生成 XML: ${(xml.length / 1048576).toFixed(1)} MB, ${i} 条记录（其中耳机 ${headphone} 条）`);

// 预热
P.parseString(xml.slice(0, Math.min(xml.length, 2 * 1048576)));

const t0 = Date.now();
const res = P.parseString(xml);
const ms = Date.now() - t0;

console.log(`解析耗时: ${ms} ms`);
console.log(`吞吐: ${(xml.length / 1048576 / (ms / 1000)).toFixed(1)} MB/s`);
console.log(`命中: ${res.stats.matched} 条, 设备: ${res.devices.map(d => d.name + '=' + (d.totalSec / 3600).toFixed(1) + 'h').join(', ')}`);
console.log(`预计 1 GB 的 export.xml 需要: ${(1024 / (xml.length / 1048576 / (ms / 1000))).toFixed(0)} 秒`);
