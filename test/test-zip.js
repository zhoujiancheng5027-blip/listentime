/*
 * test-zip.js —— 新的 ZIP 读取器测试（中央目录 + 流式解压）
 * 用法：node test/test-zip.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const fflate = require('../assets/vendor/fflate.js');
const ZipReader = require('../assets/zip-reader.js');
const P = require('../assets/health-parser.js');

// zip-reader 在浏览器里用全局 fflate 兜底；Node 里补一个
if (typeof global.fflate === 'undefined') global.fflate = fflate;

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
}

/** 把 Buffer 包成浏览器 File 的样子 */
function fileLike(buf) {
  return {
    size: buf.length,
    slice(start, end) {
      const s = Math.max(0, start | 0);
      const e = end === undefined ? buf.length : Math.min(end, buf.length);
      const part = buf.subarray(s, e);
      return {
        arrayBuffer: async () => part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength)
      };
    }
  };
}

async function parseWithZip(buf, label) {
  const arc = await ZipReader.open(fileLike(buf));
  const found = arc.findExportXml();
  if (!found) throw new Error(label + ': 没找到 export.xml');
  const dec = new TextDecoder('utf-8');
  const session = P.createSession();
  let bytes = 0;
  await arc.streamEntry(found.entry, {
    onChunk(u8) { bytes += u8.byteLength; session.push(dec.decode(u8, { stream: true })); },
    onEnd() { session.push(dec.decode()); }
  });
  return { res: session.end(), entry: found.entry, bytes, count: arc.total };
}

const expectations = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'expected.json'), 'utf8'));

function checkTotals(res, label) {
  const got = {};
  for (const d of res.devices) got[d.key] = d.totalSec;
  const exp = Object.keys(expectations).sort();
  const act = Object.keys(got).sort();
  ok(label + ' · 设备一致', JSON.stringify(exp) === JSON.stringify(act),
    '预期 [' + exp.join(', ') + '] 实际 [' + act.join(', ') + ']');
  let allOk = true, detail = '';
  for (const k of exp) {
    const diff = Math.abs((got[k] || 0) - expectations[k].total);
    if (diff > 0.01) { allOk = false; detail = k + ' 差 ' + diff.toFixed(2) + 's'; break; }
  }
  ok(label + ' · 每台设备总时长正确', allOk, detail);
}

(async function () {
  const xmlBuf = fs.readFileSync(path.join(__dirname, 'fixtures', 'export.xml'));
  const zipBuf = fs.readFileSync(path.join(__dirname, 'fixtures', 'export.zip'));

  console.log('\n[1] 标准 deflate 压缩包');
  {
    const { res, entry, bytes, count } = await parseWithZip(zipBuf, 'deflate');
    ok('读到 3 个条目', count === 3, '实际 ' + count);
    ok('选中的是 apple_health_export/export.xml', entry.norm === 'apple_health_export/export.xml', entry.norm);
    ok('解压出的字节数与原始 XML 一致', bytes === xmlBuf.length, bytes + ' vs ' + xmlBuf.length);
    checkTotals(res, 'deflate');
  }

  console.log('\n[2] 不压缩（stored，method=0）的包');
  {
    const stored = Buffer.from(fflate.zipSync({
      'apple_health_export/export.xml': fflate.strToU8(xmlBuf.toString('utf8')),
      'apple_health_export/export_cda.xml': fflate.strToU8('<ClinicalDocument/>')
    }, { level: 0 }));
    const { res, count } = await parseWithZip(stored, 'stored');
    ok('读到 2 个条目', count === 2, '实际 ' + count);
    checkTotals(res, 'stored');
  }

  console.log('\n[3] 压缩包前面被拼了 1024 字节垃圾数据（偏移要修正）');
  {
    const junk = Buffer.alloc(1024, 0x41);
    const prefixed = Buffer.concat([junk, zipBuf]);
    const { res, entry } = await parseWithZip(prefixed, 'prefixed');
    ok('仍然选中 export.xml', /export\.xml$/.test(entry.norm), entry.norm);
    checkTotals(res, 'prefixed');
  }

  console.log('\n[4] 只有 export_cda.xml（不该被当成导出文件）');
  {
    const onlyCda = Buffer.from(fflate.zipSync({
      'apple_health_export/export_cda.xml': fflate.strToU8('<ClinicalDocument/>')
    }, { level: 6 }));
    const arc = await ZipReader.open(fileLike(onlyCda));
    ok('findExportXml 返回 null', arc.findExportXml() === null);
  }

  console.log('\n[5] 顶层直接放 export.xml（有些工具会这样打包）');
  {
    const flat = Buffer.from(fflate.zipSync({
      'export.xml': fflate.strToU8(xmlBuf.toString('utf8'))
    }, { level: 6 }));
    const { res } = await parseWithZip(flat, 'flat');
    checkTotals(res, 'flat');
  }

  console.log('\n[6] 坏文件');
  {
    let threw = '';
    try { await ZipReader.open(fileLike(Buffer.from('这不是压缩包，只是一段文字'))); }
    catch (e) { threw = e.message; }
    ok('非 ZIP 文件报错明确', threw.indexOf('ZIP_BAD') === 0, threw);

    let threw2 = '';
    try { await ZipReader.open(fileLike(Buffer.alloc(0))); }
    catch (e) { threw2 = e.message; }
    ok('空文件报错明确', threw2.indexOf('ZIP_BAD') === 0, threw2);
  }

  console.log('\n----------------------------------------');
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('测试异常:', e);
  process.exit(1);
});
