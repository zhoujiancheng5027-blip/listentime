/*
 * diag.js —— 体检任意一个导出包：列出条目、看 XML 头、统计记录类型
 * 用法：node test/diag.js "C:\path\to\export.zip"
 */
'use strict';

const fs = require('fs');
const ZipReader = require('../assets/zip-reader.js');
const fflate = require('../assets/vendor/fflate.js');
if (typeof global.fflate === 'undefined') global.fflate = fflate;

function fileLikeFromPath(p) {
  const fd = fs.openSync(p, 'r');
  const size = fs.fstatSync(fd).size;
  return {
    size,
    slice(start, end) {
      const s = Math.max(0, start | 0);
      const e = end === undefined ? size : Math.min(end, size);
      const len = Math.max(0, e - s);
      return {
        arrayBuffer: async () => {
          const buf = Buffer.allocUnsafe(len);
          let off = 0;
          while (off < len) {
            const n = fs.readSync(fd, buf, off, len - off, s + off);
            if (!n) break;
            off += n;
          }
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + off);
        }
      };
    }
  };
}

(async function () {
  const p = process.argv[2];
  if (!p) { console.error('用法: node test/diag.js <export.zip>'); process.exit(1); }
  console.log('文件:', p, '(' + (fs.statSync(p).size / 1048576).toFixed(2) + ' MB)');

  const file = fileLikeFromPath(p);
  const arc = await ZipReader.open(file);
  console.log('\n=== 压缩包条目 (' + arc.total + ' 个) ===');
  arc.entries.slice(0, 30).forEach((e) => {
    console.log('  ' + e.name + '  压缩后 ' + e.compSize + ' B, 原始 ' + e.uncompSize + ' B, method=' + e.method);
  });
  if (arc.total > 30) console.log('  …还有 ' + (arc.total - 30) + ' 个');

  const found = arc.findExportXml();
  if (!found) { console.log('\n没有找到 export.xml'); return; }
  console.log('\n=== 选中 ===');
  console.log('  ' + found.entry.name + ' (' + found.how + ') 原始 ' + found.entry.uncompSize + ' B');

  const dec = new TextDecoder('utf-8');
  const counts = {};
  let total = 0, headphoneTags = 0, bytes = 0;
  let head = '';
  const samples = [];

  const TAG_RE = /type="([^"]*)"/;
  const DEV_RE = /device="([^"]*)"/;

  await arc.streamEntry(found.entry, {
    onChunk(u8) {
      bytes += u8.byteLength;
      const text = dec.decode(u8, { stream: true });
      if (head.length < 1200) head += text.slice(0, 1200 - head.length);

      let pos = 0;
      while (true) {
        const lt = text.indexOf('<Record ', pos);
        if (lt === -1) break;
        const gt = text.indexOf('>', lt);
        if (gt === -1) break;
        const tag = text.slice(lt + 8, gt);
        total++;
        const m = TAG_RE.exec(tag);
        const type = m ? m[1] : '(无type)';
        counts[type] = (counts[type] || 0) + 1;
        if (tag.indexOf('HeadphoneAudioExposure') !== -1) {
          headphoneTags++;
          if (samples.length < 3) samples.push(tag);
        }
        pos = gt + 1;
      }
    },
    onEnd() { dec.decode(); }
  });

  console.log('\n=== 内容 ===');
  console.log('  解出字节: ' + (bytes / 1048576).toFixed(2) + ' MB');
  console.log('  <Record> 总数: ' + total);
  console.log('  HeadphoneAudioExposure 标签: ' + headphoneTags);

  console.log('\n=== XML 开头 ===');
  console.log(head.split('\n').slice(0, 8).join('\n'));

  const audio = Object.keys(counts).filter((t) => /Audio|Hearing|Headphone/i.test(t));
  console.log('\n=== 音频相关记录类型 ===');
  if (!audio.length) console.log('  （没有）');
  audio.forEach((t) => console.log('  ' + t + ' : ' + counts[t]));

  console.log('\n=== 记录类型 Top 20 ===');
  Object.keys(counts).sort((a, b) => counts[b] - counts[a]).slice(0, 20)
    .forEach((t) => console.log('  ' + String(counts[t]).padStart(8) + '  ' + t));

  if (samples.length) {
    console.log('\n=== 耳机记录样例 ===');
    samples.forEach((s) => console.log('  ' + s.slice(0, 400)));
  }
})().catch((e) => { console.error('出错:', e); process.exit(1); });
