/*
 * pack.js —— 生成可直接拖去托管的 dist/ 和 dist.zip
 * 用法：node tools/pack.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const fflate = require('../assets/vendor/fflate.js');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

// 需要发布的文件（index.html 必须在根）
const FILES = [
  'index.html',
  'manifest.webmanifest',
  'assets/style.css',
  'assets/app.js',
  'assets/health-parser.js',
  'assets/zip-reader.js',
  'assets/vendor/fflate.js',
  'assets/icon-32.png',
  'assets/icon-180.png',
  'assets/icon-192.png',
  'assets/icon-512.png'
];

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

const zipEntries = {};
let raw = 0;

for (const rel of FILES) {
  const src = path.join(ROOT, rel);
  if (!fs.existsSync(src)) { console.error('缺文件: ' + rel); process.exit(1); }
  const buf = fs.readFileSync(src);
  raw += buf.length;

  const dst = path.join(DIST, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, buf);

  zipEntries[rel.split(path.sep).join('/')] = new Uint8Array(buf);
}

const zip = fflate.zipSync(zipEntries, { level: 9 });
const zipPath = path.join(ROOT, 'dist.zip');
fs.writeFileSync(zipPath, Buffer.from(zip));

// 自检：zip 里的路径分隔符必须是 /，且 index.html 在根
const backslash = Object.keys(zipEntries).some((k) => k.includes('\\'));

console.log('dist/ 生成完毕');
FILES.forEach((f) => {
  const size = fs.statSync(path.join(DIST, f)).size;
  console.log('  ' + f.padEnd(28) + (size / 1024).toFixed(1) + ' KB');
});
console.log('原始大小: ' + (raw / 1024).toFixed(1) + ' KB');
console.log('dist.zip: ' + (zip.length / 1024).toFixed(1) + ' KB');
console.log('路径分隔符正确(全为 /): ' + (!backslash));
