/*
 * health-parser.js —— Apple 健康导出包解析核心
 * ------------------------------------------------------------
 * 只做三件事：
 *   1. 扫 export.xml，挑出「耳机音频暴露」记录
 *   2. 每条记录当成一个时间区间 [start, end]，按设备做并集（避免重叠重复计数）
 *   3. 在本地零点把区间切开，累加成「日期 → 秒数」
 *
 * 性能要点：整体不是逐字符解析 XML，而是用 indexOf 直接跳到下一个 "<Record "，
 * 再在标签文本里找 "HeadphoneAudioExposure"。健康导出里 99% 的记录和耳机无关，
 * 跳过一次就不用解析属性、不建对象，这是快慢的关键。
 *
 * 无依赖，浏览器和 Node 都能跑（Node 用来做测试）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HealthParser = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var HEADPHONE_HINT = 'HeadphoneAudioExposure';
  var AUDIO_HINT = 'AudioExposure';
  var DAY_MS = 86400000;
  var RECORD_OPEN = '<Record ';
  var TYPE_RE = /type="([^"]*)"/;

  /* ---------------------------------------------------------------- 工具 */

  var ENTITY_MAP = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

  function decodeEntities(s) {
    if (s.indexOf('&') === -1) return s;
    return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, function (m, body) {
      if (body.charCodeAt(0) === 35) {
        var code;
        if (body.charCodeAt(1) === 120 || body.charCodeAt(1) === 88) code = parseInt(body.slice(2), 16);
        else code = parseInt(body.slice(1), 10);
        if (!isFinite(code) || code < 0 || code > 0x10ffff) return m;
        try { return String.fromCodePoint(code); } catch (e) { return m; }
      }
      var v = ENTITY_MAP[body];
      return v === undefined ? m : v;
    });
  }

  var ATTR_RE = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)')/g;

  /** 解析标签内的属性；值会做实体解码 */
  function parseAttrs(text) {
    var out = {};
    ATTR_RE.lastIndex = 0;
    var m;
    while ((m = ATTR_RE.exec(text)) !== null) {
      var v = m[3] !== undefined ? m[3] : m[4];
      out[m[1]] = v.indexOf('&') === -1 ? v : decodeEntities(v);
    }
    return out;
  }

  /* ------------------------------------------------------ 流式标签扫描器 */

  /**
   * 把任意大小的文本分块喂进来，只回调「耳机音频暴露」那类 <Record> 的属性。
   * 不会把整个 XML 读进内存（只保留一个还没读完的标签片段）。
   */
  function Scanner(onRecord) {
    this.buf = '';
    this.onRecord = onRecord;
    this.tags = 0;          // 一共扫到多少条 <Record>
    this.audioTypes = {};   // 没命中的音频类记录，按 type 计数（出错时用来诊断）
  }

  Scanner.prototype.push = function (chunk) {
    if (!chunk) return;
    this.buf = this.buf ? this.buf + chunk : chunk;
    this._scan(false);
  };

  Scanner.prototype.end = function () {
    this._scan(true);
    this.buf = '';
  };

  Scanner.prototype._scan = function (final) {
    var buf = this.buf;
    var pos = 0;
    var lt, gt;

    while (true) {
      lt = buf.indexOf(RECORD_OPEN, pos);
      if (lt === -1) {
        // 没有完整标签了。末尾可能是半个 "<Record"（块刚好切在中间），要留下来
        pos = final ? buf.length : Math.max(pos, buf.length - (RECORD_OPEN.length - 1));
        break;
      }

      gt = buf.indexOf('>', lt);
      if (gt === -1) {
        // 标签跨块，留到下一次再处理
        if (!final) { this.buf = buf.slice(lt); return; }
        pos = buf.length;
        break;
      }

      var tagText = buf.slice(lt + RECORD_OPEN.length, gt);
      this.tags++;

      if (tagText.indexOf(HEADPHONE_HINT) !== -1) {
        this.onRecord(parseAttrs(tagText));
      } else if (tagText.indexOf(AUDIO_HINT) !== -1) {
        // 记录一下别的音频类型，0 命中时能告诉用户到底有什么
        var m = TYPE_RE.exec(tagText);
        if (m) this.audioTypes[m[1]] = (this.audioTypes[m[1]] || 0) + 1;
      }

      pos = gt + 1;
    }

    this.buf = pos < buf.length ? buf.slice(pos) : '';
  };

  /* ------------------------------------------------------------- 时间解析 */

  var DATE_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?\s*(?:([+-])(\d{2}):?(\d{2}))?$/;

  /**
   * 解析 Apple 的日期串，例如 "2024-03-02 21:13:00 +0800"。
   * 返回 { utc: 毫秒时间戳, off: 时区偏移（分钟，东区为正） }，解析失败返回 null。
   */
  function parseAppleDate(s) {
    if (!s) return null;
    var m = DATE_RE.exec(s.trim());
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3], h = +m[4], mi = +m[5], se = +m[6];
    var off = 0;
    if (m[7]) {
      off = (+m[8]) * 60 + (+m[9]);
      if (m[7] === '-') off = -off;
    }
    // 先把「墙上时间」当成 UTC 算，再减去偏移得到真正的时间戳
    var wall = Date.UTC(y, mo - 1, d, h, mi, se);
    return { utc: wall - off * 60000, off: off };
  }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  /** 把「当地毫秒」格式化成 YYYY-MM-DD */
  function dayKey(localMs) {
    var d = new Date(localMs);
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
  }

  /* --------------------------------------------------------- 设备名提取 */

  /**
   * export.xml 里的 device 属性长这样（实体解码后）：
   *   <<HKDevice: 0x282abc> name:AirPods Pro, manufacturer:Apple Inc., model:A2084, ...>
   * 优先截到 ", manufacturer:"，否则截到结尾的 '>'。
   */
  function deviceName(raw, sourceName) {
    if (raw) {
      var i = raw.indexOf('name:');
      if (i !== -1) {
        var rest = raw.slice(i + 5);
        var stop = rest.indexOf(', manufacturer:');
        if (stop === -1) stop = rest.indexOf(', model:');
        if (stop === -1) stop = rest.lastIndexOf('>');
        if (stop > 0) rest = rest.slice(0, stop);
        rest = rest.trim().replace(/^["']|["']$/g, '');
        if (rest) return rest;
      }
      var m = /^<+HKDevice[^>]*>?\s*([^,<>]+)/.exec(raw);
      if (m && m[1].trim()) return m[1].trim();
    }
    return (sourceName || '未知设备').trim();
  }

  /** 明显是手机/手表本体的记录（外放），单独标记 */
  function looksLikePhone(name) {
    return /^(iphone|ipad|ipod|apple watch)/i.test(name);
  }

  /* ------------------------------------------------------------- 聚合器 */

  function createAggregator() {
    var devices = Object.create(null);
    var order = [];
    var stats = { matched: 0, invalid: 0 };

    function ensure(key, name) {
      var d = devices[key];
      if (!d) {
        d = devices[key] = {
          key: key,
          name: name,
          intervals: [],   // [startUtc, endUtc, offsetMin]
          dbSum: 0,
          dbCount: 0,
          count: 0,
          isPhone: looksLikePhone(name)
        };
        order.push(key);
      }
      return d;
    }

    function add(attrs) {
      var s = parseAppleDate(attrs.startDate);
      var e = parseAppleDate(attrs.endDate);
      if (!s || !e) { stats.invalid++; return; }
      var dur = e.utc - s.utc;
      if (!(dur > 0) || dur > 6 * 3600 * 1000) { stats.invalid++; return; }

      var name = deviceName(attrs.device, attrs.sourceName);
      var key = name.toLowerCase();
      var d = ensure(key, name);
      d.intervals.push([s.utc, e.utc, s.off]);
      d.count++;
      stats.matched++;

      var v = parseFloat(attrs.value);
      if (isFinite(v)) { d.dbSum += v; d.dbCount++; }
      if (v && attrs.unit) d.unit = attrs.unit;
    }

    function finish() {
      var out = [];
      for (var i = 0; i < order.length; i++) {
        var d = devices[order[i]];
        var merged = unionIntervals(d.intervals);
        var days = Object.create(null);
        var total = 0;
        for (var j = 0; j < merged.length; j++) {
          var it = merged[j];
          total += (it[1] - it[0]) / 1000;
          splitToDays(it[0], it[1], it[2], days);
        }
        var keys = Object.keys(days).sort();
        out.push({
          key: d.key,
          name: d.name,
          isPhone: d.isPhone,
          totalSec: total,
          days: days,
          intervals: merged,
          count: d.count,
          avgDb: d.dbCount ? d.dbSum / d.dbCount : null,
          unit: d.unit || 'dBASPL',
          firstDay: keys.length ? keys[0] : null,
          lastDay: keys.length ? keys[keys.length - 1] : null
        });
      }
      out.sort(function (a, b) { return b.totalSec - a.totalSec; });
      return { devices: out, stats: stats };
    }

    return { add: add, finish: finish };
  }

  /** 区间并集：排序后合并重叠/相接的区间；每个区间带时区偏移 */
  function unionIntervals(list) {
    if (!list.length) return [];
    list.sort(function (a, b) { return a[0] - b[0]; });
    var out = [list[0].slice()];
    for (var i = 1; i < list.length; i++) {
      var cur = out[out.length - 1];
      var nxt = list[i];
      // 间隙 < 1.5 秒视为连续（样本之间常有零点几秒空档）
      if (nxt[0] <= cur[1] + 1500) {
        if (nxt[1] > cur[1]) cur[1] = nxt[1];
      } else {
        out.push(nxt.slice());
      }
    }
    return out;
  }

  /** 把一个区间按当地零点切成若干段，累加进 days */
  function splitToDays(startUtc, endUtc, off, days) {
    var s = startUtc + off * 60000;
    var e = endUtc + off * 60000;
    var guard = 0;
    while (s < e && guard++ < 4000) {
      var dayStart = Math.floor(s / DAY_MS) * DAY_MS;
      var segEnd = Math.min(e, dayStart + DAY_MS);
      var k = dayKey(s);
      days[k] = (days[k] || 0) + (segEnd - s) / 1000;
      s = segEnd;
    }
  }

  /** 把多个设备的区间合成一份「日期 → 秒」 */
  function mergeDaysFor(selected) {
    var all = [];
    for (var i = 0; i < selected.length; i++) {
      var iv = selected[i].intervals;
      for (var j = 0; j < iv.length; j++) all.push(iv[j]);
    }
    var merged = unionIntervals(all);
    var days = Object.create(null);
    for (var k = 0; k < merged.length; k++) splitToDays(merged[k][0], merged[k][1], merged[k][2], days);
    return days;
  }

  /* ---------------------------------------------------------- 对外接口 */

  function createSession() {
    var agg = createAggregator();
    var scanner = new Scanner(function (attrs) { agg.add(attrs); });
    return {
      push: function (text) { scanner.push(text); },
      end: function () {
        scanner.end();
        var res = agg.finish();
        res.stats.records = scanner.tags;
        res.stats.audioTypes = scanner.audioTypes;
        return res;
      }
    };
  }

  /** 一次性解析一段完整 XML（测试和小文件用） */
  function parseString(xml) {
    var s = createSession();
    var step = 65536;
    for (var i = 0; i < xml.length; i += step) s.push(xml.slice(i, i + step));
    return s.end();
  }

  return {
    createSession: createSession,
    parseString: parseString,
    mergeDaysFor: mergeDaysFor,
    parseAppleDate: parseAppleDate,
    deviceName: deviceName,
    unionIntervals: unionIntervals,
    dayKey: dayKey
  };
});
