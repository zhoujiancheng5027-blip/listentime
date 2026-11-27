/*
 * zip-reader.js —— 只用「中央目录 + 原生解压流」读 ZIP
 * ------------------------------------------------------------
 * 为什么不用现成的流式解压器：不同工具（尤其是 iOS 自己）打出来的包，
 * 可能带 ZIP64、数据描述符、甚至前面还有一段其他数据，流式顺序扫描很容易翻车。
 * 这里改成标准的做法：
 *   1. 从文件尾部找 EOCD（中央目录结尾），必要时读 ZIP64 的 EOCD
 *   2. 按中央目录里的偏移把每个条目的名字/大小/压缩方式列出来
 *   3. 只解压需要的那一个条目，用 DecompressionStream 边读边解，不占内存
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZipReader = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var SIG_EOCD = 0x06054b50;
  var SIG_EOCD64 = 0x06064b50;
  var SIG_LOCATOR64 = 0x07064b50;
  var SIG_CENTRAL = 0x02014b50;
  var SIG_LOCAL = 0x04034b50;

  function u16(dv, o) { return dv.getUint16(o, true); }
  function u32(dv, o) { return dv.getUint32(o, true); }
  function u64(dv, o) { return dv.getUint32(o + 4, true) * 4294967296 + dv.getUint32(o, true); }

  function decodeName(bytes) {
    // 绝大多数健康导出包是 ASCII 文件名；UTF-8 解码失败就退回 latin1
    try {
      var s = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return s;
    } catch (e) {
      var out = '';
      for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
      return out;
    }
  }

  function normalize(name) {
    return String(name).replace(/\\/g, '/');
  }

  function baseName(name) {
    var n = normalize(name);
    var i = n.lastIndexOf('/');
    return i === -1 ? n : n.slice(i + 1);
  }

  /** 解析 ZIP64 扩展字段（0x0001），按需要取 未压缩大小 / 压缩大小 / 本地头偏移 */
  function parseZip64Extra(bytes, need) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var p = 0;
    var res = {};
    while (p + 4 <= bytes.byteLength) {
      var id = u16(dv, p);
      var size = u16(dv, p + 2);
      if (id === 0x0001) {
        var q = p + 4;
        if (need.uncompSize && q + 8 <= p + 4 + size) { res.uncompSize = u64(dv, q); q += 8; }
        if (need.compSize && q + 8 <= p + 4 + size) { res.compSize = u64(dv, q); q += 8; }
        if (need.localOffset && q + 8 <= p + 4 + size) { res.localOffset = u64(dv, q); q += 8; }
        break;
      }
      p += 4 + size;
    }
    return res;
  }

  function parseCentralDirectory(buf) {
    var dv = new DataView(buf);
    var entries = [];
    var pos = 0;
    while (pos + 46 <= buf.byteLength) {
      if (u32(dv, pos) !== SIG_CENTRAL) break;
      var flags = u16(dv, pos + 8);
      var method = u16(dv, pos + 10);
      var compSize = u32(dv, pos + 20);
      var uncompSize = u32(dv, pos + 24);
      var nameLen = u16(dv, pos + 28);
      var extraLen = u16(dv, pos + 30);
      var commentLen = u16(dv, pos + 32);
      var localOffset = u32(dv, pos + 42);

      if (pos + 46 + nameLen > buf.byteLength) break;
      var nameBytes = new Uint8Array(buf, pos + 46, nameLen);
      var name = decodeName(nameBytes);

      if (compSize === 0xFFFFFFFF || uncompSize === 0xFFFFFFFF || localOffset === 0xFFFFFFFF) {
        var extraBytes = new Uint8Array(buf, pos + 46 + nameLen, extraLen);
        var x = parseZip64Extra(extraBytes, {
          uncompSize: uncompSize === 0xFFFFFFFF,
          compSize: compSize === 0xFFFFFFFF,
          localOffset: localOffset === 0xFFFFFFFF
        });
        if (x.uncompSize != null) uncompSize = x.uncompSize;
        if (x.compSize != null) compSize = x.compSize;
        if (x.localOffset != null) localOffset = x.localOffset;
      }

      entries.push({
        name: name,
        norm: normalize(name),
        base: baseName(name).toLowerCase(),
        method: method,
        flags: flags,
        compSize: compSize,
        uncompSize: uncompSize,
        localOffset: localOffset
      });

      pos += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  /* ------------------------------------------------------------ 打开压缩包 */

  async function open(file) {
    if (!file || !file.size) throw new Error('ZIP_BAD:文件是空的');

    // 1) 读尾部，找 EOCD
    var tailLen = Math.min(file.size, 66000);
    var tailStart = file.size - tailLen;
    var tailBuf = await file.slice(tailStart, file.size).arrayBuffer();
    var tail = new DataView(tailBuf);

    var eocdPos = -1;
    for (var i = tailBuf.byteLength - 22; i >= 0; i--) {
      if (u32(tail, i) === SIG_EOCD) { eocdPos = i; break; }
    }
    if (eocdPos < 0) throw new Error('ZIP_BAD:这不是一个有效的 ZIP 文件（找不到目录结尾）');

    var count = u16(tail, eocdPos + 10);
    var cdSize = u32(tail, eocdPos + 12);
    var cdOffset = u32(tail, eocdPos + 16);
    var zip64 = false;

    // 2) ZIP64
    if (cdOffset === 0xFFFFFFFF || cdSize === 0xFFFFFFFF || count === 0xFFFF) {
      var locPos = eocdPos - 20;
      if (locPos >= 0 && u32(tail, locPos) === SIG_LOCATOR64) {
        var eocd64Abs = u64(tail, locPos + 8);
        var e64Buf = await file.slice(eocd64Abs, eocd64Abs + 56).arrayBuffer();
        var e64 = new DataView(e64Buf);
        if (u32(e64, 0) === SIG_EOCD64) {
          count = u64(e64, 32);
          cdSize = u64(e64, 40);
          cdOffset = u64(e64, 48);
          zip64 = true;
        }
      }
    }

    // 3) 读中央目录
    var entries = [];
    if (cdSize > 0 && cdOffset + cdSize <= file.size) {
      entries = parseCentralDirectory(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
    }

    // 4) 有些包在 zip 前面还拼了别的数据，偏移会整体后移，这里兜底修正
    if (!entries.length) {
      var altOffset = (tailStart + eocdPos) - cdSize;
      if (altOffset >= 0 && altOffset !== cdOffset && altOffset + cdSize <= file.size) {
        entries = parseCentralDirectory(await file.slice(altOffset, altOffset + cdSize).arrayBuffer());
        if (entries.length) {
          var delta = altOffset - cdOffset;
          entries.forEach(function (e) { e.localOffset += delta; });
        }
      }
    }

    if (!entries.length) throw new Error('ZIP_BAD:压缩包里没有任何文件（可能是空包或已损坏）');

    return {
      file: file,
      entries: entries,
      zip64: zip64,
      total: entries.length,

      /** 找 export.xml：先精确匹配，再退一步找名字像导出的 xml，最后取最大的 xml */
      findExportXml: function () {
        var bySize = function (a, b) { return b.uncompSize - a.uncompSize; };
        var exact = entries.filter(function (e) { return e.base === 'export.xml'; });
        if (exact.length) return { entry: exact.sort(bySize)[0], how: 'exact' };

        var loose = entries.filter(function (e) {
          return /^export[\s_\-().0-9]*\.xml$/i.test(e.base) && e.base.indexOf('cda') === -1;
        });
        if (loose.length) return { entry: loose.sort(bySize)[0], how: 'loose' };

        var anyXml = entries.filter(function (e) {
          return /\.xml$/i.test(e.base) && e.base.indexOf('cda') === -1;
        });
        if (anyXml.length) return { entry: anyXml.sort(bySize)[0], how: 'largest-xml' };

        return null;
      },

      /** 流式解压一个条目；onChunk(Uint8Array) / onEnd() / onProgress(0..1) */
      streamEntry: function (entry, handlers) {
        return streamEntry(file, entry, handlers);
      }
    };
  }

  /* -------------------------------------------------------------- 解压 */

  async function streamEntry(file, entry, h) {
    if (!h) h = {};
    var onChunk = h.onChunk || function () {};
    var onEnd = h.onEnd || function () {};
    var onProgress = h.onProgress || function () {};

    var headBuf = await file.slice(entry.localOffset, entry.localOffset + 30).arrayBuffer();
    if (headBuf.byteLength < 30) throw new Error('ZIP_BAD:条目头不完整：' + entry.name);
    var head = new DataView(headBuf);
    if (u32(head, 0) !== SIG_LOCAL) throw new Error('ZIP_BAD:条目头损坏：' + entry.name);

    var nameLen = u16(head, 26);
    var extraLen = u16(head, 28);
    var dataStart = entry.localOffset + 30 + nameLen + extraLen;
    var total = entry.compSize;

    if (total === 0 || entry.method === 0) {
      await passThrough(file, dataStart, total, onChunk, onProgress);
    } else if (entry.method === 8) {
      if (typeof DecompressionStream === 'function') {
        await inflateNative(file, dataStart, total, onChunk, onProgress);
      } else if (typeof fflate !== 'undefined') {
        await inflateFflate(file, dataStart, total, onChunk, onProgress);
      } else {
        throw new Error('ZIP_BAD:当前浏览器不支持解压，请换 Chrome / Edge / Safari 16.4 以上');
      }
    } else {
      throw new Error('ZIP_BAD:不支持的压缩方式 ' + entry.method + '（' + entry.name + '）');
    }

    onEnd();
  }

  async function passThrough(file, start, total, onChunk, onProgress) {
    var CH = 8 * 1024 * 1024;
    var off = 0;
    while (off < total) {
      var n = Math.min(CH, total - off);
      var buf = await file.slice(start + off, start + off + n).arrayBuffer();
      off += n;
      onChunk(new Uint8Array(buf));
      onProgress(total ? off / total : 1);
    }
  }

  async function inflateNative(file, start, total, onChunk, onProgress) {
    var ds = new DecompressionStream('deflate-raw');
    var writer = ds.writable.getWriter();
    var reader = ds.readable.getReader();
    var failure = null;

    var pump = (async function () {
      try {
        var CH = 8 * 1024 * 1024;
        var off = 0;
        while (off < total) {
          var n = Math.min(CH, total - off);
          var buf = await file.slice(start + off, start + off + n).arrayBuffer();
          off += n;
          await writer.write(new Uint8Array(buf));
          onProgress(off / total);
        }
        await writer.close();
      } catch (e) {
        failure = failure || e;
        try { await writer.abort(e); } catch (_) { /* ignore */ }
      }
    })();

    try {
      for (;;) {
        var r = await reader.read();
        if (r.done) break;
        if (r.value && r.value.byteLength) onChunk(r.value);
      }
    } catch (e) {
      failure = failure || e;
    }

    await pump;
    if (failure) throw new Error('ZIP_BAD:解压失败（' + (failure.message || failure) + '）');
  }

  async function inflateFflate(file, start, total, onChunk, onProgress) {
    var inf = new fflate.Inflate(function (chunk) {
      if (chunk && chunk.length) onChunk(chunk);
    });
    var CH = 512 * 1024;
    var off = 0;
    while (off < total) {
      var n = Math.min(CH, total - off);
      var buf = await file.slice(start + off, start + off + n).arrayBuffer();
      off += n;
      inf.push(new Uint8Array(buf), off >= total);
      onProgress(off / total);
    }
  }

  return { open: open };
});
