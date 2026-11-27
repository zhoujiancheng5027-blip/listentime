/*
 * app.js —— ListenTime 前端（无依赖，除 fflate 与 health-parser）
 */
(function () {
  'use strict';

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  var DAY_MS = 86400000;
  var RESULT = null;
  var sel = [];                  // 选中的设备 key
  var range = '30';
  var dayCache = Object.create(null);
  var lastRender = null;         // {W,H,labels}

  /* ------------------------------------------------------------ 工具函数 */

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function fmtDur(sec) {
    sec = Math.round(sec);
    if (sec <= 0) return '0 分钟';
    var h = Math.floor(sec / 3600);
    var m = Math.round((sec % 3600) / 60);
    if (h && m) return h + ' 小时 ' + m + ' 分';
    if (h) return h + ' 小时';
    return m + ' 分钟';
  }

  function fmtDurShort(sec) {
    sec = Math.round(sec);
    if (sec <= 0) return '0';
    var h = sec / 3600;
    if (h >= 1) return (Math.round(h * 10) / 10) + 'h';
    return Math.round(sec / 60) + 'm';
  }

  function fmtBytes(b) {
    if (b > 1024 * 1024 * 1024) return (b / 1073741824).toFixed(2) + ' GB';
    if (b > 1024 * 1024) return (b / 1048576).toFixed(0) + ' MB';
    return (b / 1024).toFixed(0) + ' KB';
  }

  function dayToDate(k) {
    var p = k.split('-');
    return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
  }

  function dateToDay(d) {
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
  }

  function axisLabel(sec) {
    if (!sec) return '0';
    var h = Math.floor(sec / 3600);
    var m = Math.round((sec % 3600) / 60);
    if (h && m) return h + 'h' + (m < 10 ? '0' + m : m);
    if (h) return h + 'h';
    return m + 'm';
  }

  function niceMax(v) {
    if (v <= 0) return 3600;
    var steps = [60, 120, 300, 600, 900, 1800, 3600, 5400, 7200, 10800, 14400, 21600, 28800, 43200, 86400];
    for (var i = 0; i < steps.length; i++) if (steps[i] >= v) return steps[i];
    return Math.ceil(v / 3600) * 3600;
  }

  function yieldUI() {
    return new Promise(function (r) { setTimeout(r, 0); });
  }

  /* -------------------------------------------------------------- 解析 */

  function setProgress(pct, label, note) {
    var box = $('#progressBox');
    if (box) box.hidden = false;
    var bar = $('#progressBar');
    if (bar) bar.style.width = Math.max(0, Math.min(100, pct * 100)).toFixed(1) + '%';
    var pctEl = $('#progressPct');
    if (pctEl) pctEl.textContent = Math.floor(pct * 100) + '%';
    var labEl = $('#progressLabel');
    if (labEl && label) labEl.textContent = label;
    var noteEl = $('#progressNote');
    if (noteEl && note) noteEl.textContent = note;
  }

  function showError(msg, detail) {
    var box = $('#errorBox');
    box.hidden = false;
    box.textContent = msg + (detail ? '\n' + detail : '');
    $('#progressBox').hidden = true;
    $('#drop').classList.remove('is-busy');
  }

  async function feedXml(file, decoder, session, onProgress) {
    var CHUNK = 8 * 1024 * 1024;
    var off = 0;
    while (off < file.size) {
      var buf = await file.slice(off, off + CHUNK).arrayBuffer();
      var u8 = new Uint8Array(buf);
      var last = off + u8.length >= file.size;
      session.push(decoder.decode(u8, { stream: !last }));
      off += u8.length;
      onProgress(off / file.size, off);
      await yieldUI();
    }
  }

  async function feedZip(file, decoder, session, onProgress) {
    var archive = await ZipReader.open(file);
    var found = archive.findExportXml();

    if (!found) {
      var err = new Error('NO_EXPORT_XML');
      err.entries = archive.entries.map(function (e) { return e.name; });
      err.count = archive.entries.length;
      throw err;
    }

    await archive.streamEntry(found.entry, {
      onChunk: function (u8) { session.push(decoder.decode(u8, { stream: true })); },
      onEnd: function () { session.push(decoder.decode()); },
      onProgress: function (frac) { onProgress(frac, frac * file.size); }
    });
  }

  async function analyzeFile(file) {
    var decoder = new TextDecoder('utf-8');
    var session = HealthParser.createSession();

    setProgress(0, '正在读取 ' + file.name, '文件大小 ' + fmtBytes(file.size));
    var head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    var isZip = head[0] === 0x50 && head[1] === 0x4B;

    var lastPaint = 0;
    var onProgress = function (frac, bytes) {
      var now = Date.now();
      // 进度条最多每 120ms 刷一次，避免频繁改 DOM 拖慢解析
      if (now - lastPaint < 120 && frac < 0.999) return;
      lastPaint = now;
      setProgress(frac * 0.97, (isZip ? '正在解压并解析' : '正在解析') + ' export.xml',
        '已读取 ' + fmtBytes(bytes || 0) + ' / ' + fmtBytes(file.size));
    };

    if (isZip) await feedZip(file, decoder, session, onProgress);
    else await feedXml(file, decoder, session, onProgress);

    setProgress(0.99, '正在汇总统计…');
    await yieldUI();
    var res = session.end();
    setProgress(1, '完成');
    return res;
  }

  /* ------------------------------------------------------------ 结果渲染 */

  function deviceColor(i) {
    var palette = ['#7c8cff', '#c77dff', '#3ddc84', '#ffb340', '#4dd0e1', '#ff8a80', '#b388ff', '#ffd54f'];
    return palette[i % palette.length];
  }

  function largestNonPhoneDevices(res) {
    var arr = res.devices.filter(function (d) { return !d.isPhone; });
    if (!arr.length) arr = res.devices;
    return arr;
  }

  function buildDeviceChips(res) {
    var wrap = $('#devices');
    wrap.innerHTML = '';
    res.devices.forEach(function (d, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'dev-chip' + (sel.indexOf(d.key) !== -1 ? ' is-on' : '');
      b.dataset.key = d.key;
      b.title = d.name + ' · 共 ' + fmtDur(d.totalSec);
      b.innerHTML =
        '<span class="dot" style="background:' + deviceColor(i) + '"></span>' +
        '<span class="nm"></span>' +
        '<span class="num">' + fmtDurShort(d.totalSec) + '</span>';
      b.querySelector('.nm').textContent = d.name + (d.isPhone ? '（手机/外放）' : '');
      b.addEventListener('click', function () {
        var idx = sel.indexOf(d.key);
        if (idx === -1) sel.push(d.key);
        else sel.splice(idx, 1);
        b.classList.toggle('is-on', sel.indexOf(d.key) !== -1);
        renderChart();
        renderStats();
        renderRecent();
        renderAdvice();
      });
      wrap.appendChild(b);
    });
  }

  function dayMapForSelected() {
    var key = sel.slice().sort().join('|');
    if (!key) return {};
    if (dayCache[key]) return dayCache[key];
    var devs = RESULT.devices.filter(function (d) { return sel.indexOf(d.key) !== -1; });
    var map;
    if (devs.length === 1) map = devs[0].days;
    else map = HealthParser.mergeDaysFor(devs);
    dayCache[key] = map;
    return map;
  }

  function rangeWindow(map) {
    var keys = Object.keys(map).sort();
    if (!keys.length) return { list: [], from: null, to: null };
    var to = keys[keys.length - 1];
    if (range === 'all') return { list: keys, from: keys[0], to: to };

    var n = parseInt(range, 10);
    var end = dayToDate(to).getTime();
    var start = end - (n - 1) * DAY_MS;
    var list = [];
    for (var t = start; t <= end; t += DAY_MS) list.push(dateToDay(new Date(t)));
    return { list: list, from: list[0], to: to };
  }

  function renderStats() {
    var map = dayMapForSelected();
    var keys = Object.keys(map);
    var total = 0, maxDay = 0, maxKey = '';
    for (var i = 0; i < keys.length; i++) {
      var v = map[keys[i]];
      total += v;
      if (v > maxDay) { maxDay = v; maxKey = keys[i]; }
    }
    var devs = RESULT.devices.filter(function (d) { return sel.indexOf(d.key) !== -1; });
    var dbSum = 0, dbCount = 0;
    devs.forEach(function (d) { if (d.avgDb != null) { dbSum += d.avgDb * d.count; dbCount += d.count; } });
    var avgDb = dbCount ? dbSum / dbCount : null;

    var cards = [
      { k: '累计时长', v: fmtDur(total), x: keys.length + ' 天有记录' },
      { k: '日均', v: keys.length ? fmtDur(total / keys.length) : '—', x: '按有记录的天数算' },
      { k: '单日最高', v: maxDay ? fmtDur(maxDay) : '—', x: maxKey || '' },
      { k: '平均音量', v: avgDb != null ? Math.round(avgDb) + ' dB' : '—', x: avgDb != null ? '系统估算值' : '无音量数据' }
    ];

    var box = $('#stats');
    box.innerHTML = '';
    cards.forEach(function (c) {
      var el = document.createElement('div');
      el.className = 'stat';
      el.innerHTML = '<div class="k"></div><div class="v"></div><div class="x"></div>';
      el.querySelector('.k').textContent = c.k;
      el.querySelector('.v').textContent = c.v;
      el.querySelector('.x').textContent = c.x;
      box.appendChild(el);
    });
  }

  /* -------------------------------------------------------------- 图表 */

  function renderChart() {
    var map = dayMapForSelected();
    var win = rangeWindow(map);
    var svg = $('#chart');
    var wrap = $('#chartWrap');
    var W = Math.max(320, wrap.clientWidth || 900);
    var H = W < 620 ? 260 : 340;
    var PL = 48, PR = 10, PT = 14, PB = 30;
    var plotW = W - PL - PR;
    var plotH = H - PT - PB;

    var list = win.list;
    var vals = list.map(function (k) { return Map_get(map, k) || 0; });
    var maxV = Math.max.apply(null, vals.concat([1]));
    var top = niceMax(maxV);

    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.style.height = H + 'px';

    var parts = [];
    parts.push('<defs><linearGradient id="barGrad" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#a6b6ff"/><stop offset="1" stop-color="#6f7cf5"/></linearGradient></defs>');

    // 横向网格：挑一个能让刻度落在整分钟的份数
    var ticks = 4;
    [4, 5, 3].some(function (t) {
      if (top % t === 0 && (top / t) % 60 === 0) { ticks = t; return true; }
      return false;
    });
    for (var t = 0; t <= ticks; t++) {
      var val = top * t / ticks;
      var y = PT + plotH - (val / top) * plotH;
      parts.push('<line x1="' + PL + '" y1="' + y.toFixed(1) + '" x2="' + (PL + plotW) +
        '" y2="' + y.toFixed(1) + '" stroke="rgba(255,255,255,' + (t === 0 ? 0.18 : 0.07) + ')" stroke-width="1"/>');
      var lab = axisLabel(val);
      parts.push('<text x="' + (PL - 9) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end" ' +
        'font-size="11" font-family="-apple-system,PingFang SC,Microsoft YaHei,sans-serif" ' +
        'fill="rgba(233,238,250,0.42)">' + lab + '</text>');
    }

    if (!list.length) {
      parts.push('<text x="' + (W / 2) + '" y="' + (PT + plotH / 2) + '" text-anchor="middle" ' +
        'font-size="14" fill="rgba(233,238,250,0.45)">这个范围内没有记录</text>');
    } else {
      var n = list.length;
      var slot = plotW / n;
      var gap = slot > 8 ? 3 : slot > 4 ? 1.5 : 0;
      var bw = Math.max(1.2, slot - gap);
      var labels = [];

      for (var i = 0; i < n; i++) {
        var v = vals[i];
        var x = PL + i * slot + gap / 2;
        if (v > 0) {
          var bh = Math.max(2, (v / top) * plotH);
          var y2 = PT + plotH - bh;
          parts.push('<rect class="bar" data-i="' + i + '" x="' + x.toFixed(2) + '" y="' + y2.toFixed(2) +
            '" width="' + bw.toFixed(2) + '" height="' + bh.toFixed(2) + '" rx="' + Math.min(2, bw / 2).toFixed(2) +
            '" fill="url(#barGrad)"/>');
        } else {
          parts.push('<rect x="' + x.toFixed(2) + '" y="' + (PT + plotH - 2) + '" width="' + bw.toFixed(2) +
            '" height="2" rx="1" fill="rgba(255,255,255,0.12)"/>');
        }
        // X 轴标签：天数少就逐日，多就按周/按月
        var d = dayToDate(list[i]);
        if (n <= 10) {
          labels.push({ i: i, text: (d.getUTCMonth() + 1) + '/' + d.getUTCDate() });
        } else if (n <= 45) {
          if (i % 5 === 0) labels.push({ i: i, text: (d.getUTCMonth() + 1) + '/' + d.getUTCDate() });
        } else if (d.getUTCDate() === 1 || i === 0) {
          labels.push({ i: i, text: (d.getUTCMonth() + 1) + '月' });
        }
      }

      var placed = [];
      labels.forEach(function (lb) {
        var cx = PL + lb.i * slot + slot / 2;
        if (placed.length && cx - placed[placed.length - 1] < 34) return;
        placed.push(cx);
        parts.push('<text x="' + cx.toFixed(1) + '" y="' + (H - 10) + '" text-anchor="middle" ' +
          'font-size="10.5" font-family="-apple-system,PingFang SC,Microsoft YaHei,sans-serif" ' +
          'fill="rgba(233,238,250,0.38)">' + lb.text + '</text>');
      });
    }

    svg.innerHTML = parts.join('');
    lastRender = { W: W, H: H, PL: PL, PT: PT, plotW: plotW, plotH: plotH, list: list, vals: vals, top: top, slot: plotW / Math.max(1, list.length) };

    // 副标题
    var sub = $('#chartSubtitle');
    if (win.from) {
      var nDays = list.length;
      sub.textContent = win.from + ' 至 ' + win.to + ' · ' + nDays + ' 天 · ' + sel.length + ' 台设备';
    } else {
      sub.textContent = '—';
    }

    var total = vals.reduce(function (a, b) { return a + b; }, 0);
    $('#chartLegend').textContent = '所选范围共 ' + fmtDur(total) + '，日均 ' +
      (list.length ? fmtDur(total / list.length) : '0 分钟');

    bindBars();
  }

  function Map_get(m, k) { return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : 0; }

  function bindBars() {
    var svg = $('#chart');
    var tip = $('#tooltip');
    var wrap = $('#chartWrap');

    $$('.bar', svg).forEach(function (rect) {
      rect.addEventListener('mouseenter', function () {
        var i = +rect.dataset.i;
        var d = lastRender.list[i];
        var v = lastRender.vals[i];
        tip.innerHTML = '<b>' + d + '</b><br>' + fmtDur(v);
        tip.hidden = false;
        var rr = rect.getBoundingClientRect();
        var wr = wrap.getBoundingClientRect();
        tip.style.left = (rr.left - wr.left + rr.width / 2) + 'px';
        tip.style.top = (rr.top - wr.top - 8) + 'px';
      });
      rect.addEventListener('mouseleave', function () { tip.hidden = true; });
    });
  }

  /* ---------------------------------------------------------- 最近 7 天 */

  function renderRecent() {
    var tbody = $('#recentTable tbody');
    tbody.innerHTML = '';
    var map = dayMapForSelected();
    var keys = Object.keys(map).sort();
    if (!keys.length) return;

    var last = keys[keys.length - 1];
    var end = dayToDate(last).getTime();
    var selDevs = RESULT.devices.filter(function (d) { return sel.indexOf(d.key) !== -1; });

    // 日均（用于占比）
    var total = 0;
    keys.forEach(function (k) { total += map[k]; });
    var avg = total / keys.length;

    var rows = [];
    for (var i = 6; i >= 0; i--) {
      var k = dateToDay(new Date(end - i * DAY_MS));
      var v = Map_get(map, k) || 0;
      var used = selDevs.filter(function (d) { return (d.days[k] || 0) > 0; })
        .map(function (d) { return d.name; });
      rows.push({ k: k, v: v, used: used });
    }

    rows.forEach(function (r) {
      var tr = document.createElement('tr');
      var pct = avg > 0 && r.v > 0 ? Math.round(r.v / avg * 100) : 0;
      tr.innerHTML = '<td></td><td class="em"></td><td></td><td></td>';
      tr.children[0].textContent = r.k;
      tr.children[1].textContent = r.v > 0 ? fmtDur(r.v) : '—';
      tr.children[2].textContent = r.v > 0 ? pct + '%' : '—';
      tr.children[3].textContent = r.used.length ? r.used.join('、') : '—';
      tbody.appendChild(tr);
    });
  }

  /* ------------------------------------------------------ 近 7 天建议 */

  function fmtHours(sec) {
    var h = sec / 3600;
    if (h >= 10) return Math.round(h) + ' 小时';
    return (Math.round(h * 10) / 10) + ' 小时';
  }

  /** WHO 参考：80 dB 以下每周 40 小时；每高 3 dB，可安全聆听的时间约减半 */
  function weeklyBudgetHours(db) {
    var d = (db == null) ? 80 : db;
    if (d <= 80) return 40;
    return Math.max(1, Math.min(40, 40 * Math.pow(2, -(d - 80) / 3)));
  }

  function computeAdvice() {
    var map = dayMapForSelected();
    var keys = Object.keys(map).sort();
    if (!keys.length) return null;

    var lastKey = keys[keys.length - 1];
    var endMs = dayToDate(lastKey).getTime();
    var startMs = endMs - 6 * DAY_MS;
    var startDay = dateToDay(new Date(startMs));

    var total = 0, activeDays = 0;
    for (var t = startMs; t <= endMs; t += DAY_MS) {
      var v = Map_get(map, dateToDay(new Date(t))) || 0;
      total += v;
      if (v > 0) activeDays++;
    }

    var devs = RESULT.devices.filter(function (d) { return sel.indexOf(d.key) !== -1; });
    var dbSum = 0, dbCount = 0;
    devs.forEach(function (d) {
      if (d.avgDb != null) { dbSum += d.avgDb * d.count; dbCount += d.count; }
    });

    var nightSec = 0, longest = 0, windowSec = 0;
    devs.forEach(function (d) {
      var iv = d.intervals;
      for (var i = 0; i < iv.length; i++) {
        var localS = iv[i][0] + iv[i][2] * 60000;
        var dk = HealthParser.dayKey(localS);
        if (dk < startDay || dk > lastKey) continue;
        var dur = (iv[i][1] - iv[i][0]) / 1000;
        windowSec += dur;
        if (dur > longest) longest = dur;
        var h = new Date(localS).getUTCHours();
        if (h >= 22 || h < 6) nightSec += dur;
      }
    });

    return {
      from: startDay,
      to: lastKey,
      total: total,
      daily: total / 7,
      activeDays: activeDays,
      avgDb: dbCount ? dbSum / dbCount : null,
      longest: longest,
      nightRatio: windowSec > 0 ? nightSec / windowSec : 0
    };
  }

  function renderAdvice() {
    var card = $('#adviceCard');
    if (!card) return;
    var a = computeAdvice();
    if (!a) { card.hidden = true; return; }
    card.hidden = false;

    $('#adviceRange').textContent =
      a.from + ' 至 ' + a.to + ' · 7 天里有 ' + a.activeDays + ' 天戴了耳机';

    var budget = weeklyBudgetHours(a.avgDb);
    var ratio = a.total / 3600 / budget;
    var level, levelText;
    if (ratio <= 0.5) { level = 'good'; levelText = '良好'; }
    else if (ratio <= 0.8) { level = 'ok'; levelText = '适中'; }
    else if (ratio <= 1) { level = 'warn'; levelText = '偏高'; }
    else { level = 'bad'; levelText = '超出'; }

    var lv = $('#adviceLevel');
    lv.className = 'level ' + level;
    lv.textContent = levelText;

    var nums = $('#adviceNums');
    nums.innerHTML = '';
    [
      { k: '本周总时长', v: fmtHours(a.total) },
      { k: '日均', v: fmtHours(a.daily) },
      { k: '平均音量', v: a.avgDb != null ? Math.round(a.avgDb) + ' dB' : '无数据' },
      { k: '深夜占比', v: Math.round(a.nightRatio * 100) + '%' }
    ].forEach(function (it) {
      var el = document.createElement('div');
      el.className = 'anum';
      el.innerHTML = '<div class="k"></div><div class="v"></div>';
      el.querySelector('.k').textContent = it.k;
      el.querySelector('.v').textContent = it.v;
      nums.appendChild(el);
    });

    var fill = $('#doseFill');
    fill.className = level === 'good' ? '' : level;
    fill.style.width = (Math.min(1, ratio) * 100).toFixed(1) + '%';
    $('#dosePct').textContent = Math.round(ratio * 100) + '%';
    $('#doseLabel').textContent =
      '本周 ' + fmtHours(a.total) + ' / 你的预算 ' + (Math.round(budget * 10) / 10) + ' 小时';

    $('#doseNote').textContent = a.avgDb != null
      ? '按你平均 ' + Math.round(a.avgDb) + ' dB 估算：这个音量下每周安全聆听约 ' +
        (Math.round(budget * 10) / 10) + ' 小时（WHO：80 dB 为 40 小时，每高 3 dB 减半）。'
      : '没有音量记录，按 80 dB / 每周 40 小时估算。';

    /* ---- 建议 ---- */
    var tips = [];
    function tip(tone, ico, html) { tips.push({ tone: tone, ico: ico, html: html }); }

    if (ratio > 1) {
      tip('bad', '!', '本周 <b>' + fmtHours(a.total) + '</b>，超过按你的音量估算的安全预算（<b>' +
        (Math.round(budget * 10) / 10) + ' 小时</b>）。下周试着每天少戴半小时。');
    } else if (ratio > 0.8) {
      tip('warn', '!', '本周已经用掉预算的 <b>' + Math.round(ratio * 100) +
        '%</b>，接近上限了。把「长时间连续听」拆成几段会更安全。');
    } else if (a.total < 3600) {
      tip('good', '✓', '这周听得不多（<b>' + fmtHours(a.total) + '</b>），耳朵负担很轻。');
    } else {
      tip('good', '✓', '本周 <b>' + fmtHours(a.total) + '</b>，在安全范围里，保持这个节奏就好。');
    }

    if (a.avgDb == null) {
      tip('info', 'i', '没有找到音量记录，没法判断音量是否偏高。可以在「健康 → 听力 → 耳机音频音量」确认测量是否开启。');
    } else if (a.avgDb >= 85) {
      tip('bad', '!', '平均音量 <b>' + Math.round(a.avgDb) +
        ' dB</b>，已经高于 85 dB 这条线。音量调低一档，比少听一小时更有效。');
    } else if (a.avgDb >= 80) {
      tip('warn', '!', '平均音量 <b>' + Math.round(a.avgDb) +
        ' dB</b>，贴着 80 dB 的长期安全线。建议往下调 10%，大约就是少一格的音量。');
    } else {
      tip('good', '✓', '平均音量 <b>' + Math.round(a.avgDb) + ' dB</b>，控制得不错（WHO 建议长期低于 80 dB）。');
    }

    if (a.longest >= 90 * 60) {
      tip('warn', '!', '最长一次连续听了 <b>' + fmtDur(a.longest) +
        '</b>。试试每 60 分钟摘下来休息 5–10 分钟——WHO 的 60-60 原则说的就是这件事。');
    }

    if (a.nightRatio >= 0.2) {
      tip('warn', '!', '有 <b>' + Math.round(a.nightRatio * 100) +
        '%</b> 的时间在 22 点后。深夜环境安静，人会越听越大声，而且戴耳机入睡容易压到耳朵。');
    }

    tip('info', 'i', '在地铁、公交这类嘈杂环境里，大脑会不自觉地把音量往上推——用降噪耳机比调大音量更保护听力。');

    var ul = $('#adviceTips');
    ul.innerHTML = '';
    tips.slice(0, 5).forEach(function (t) {
      var li = document.createElement('li');
      li.className = t.tone;
      li.innerHTML = '<span class="ico">' + t.ico + '</span><span>' + t.html + '</span>';
      ul.appendChild(li);
    });
  }

  /* ------------------------------------------------------------ 导出图片 */

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function exportPng() {
    if (!lastRender) return;
    var svgEl = $('#chart');
    var W = lastRender.W, H = lastRender.H, HEAD = 54;
    var subtitle = $('#chartSubtitle').textContent || '';
    var FONT = '-apple-system,PingFang SC,Microsoft YaHei,sans-serif';

    var xml =
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + (H + HEAD) +
      '" viewBox="0 0 ' + W + ' ' + (H + HEAD) + '">' +
        '<rect x="0" y="0" width="' + W + '" height="' + (H + HEAD) + '" fill="#0d101a"/>' +
        '<text x="18" y="27" font-size="15" font-weight="700" font-family="' + FONT +
          '" fill="#f2f4fa">ListenTime · 每天听歌时长</text>' +
        '<text x="18" y="45" font-size="11.5" font-family="' + FONT +
          '" fill="#8f97b3">' + esc(subtitle) + '</text>' +
        '<g transform="translate(0,' + HEAD + ')">' + svgEl.innerHTML + '</g>' +
      '</svg>';

    var img = new Image();
    img.onload = function () {
      var scale = 2;
      var canvas = document.createElement('canvas');
      canvas.width = W * scale;
      canvas.height = (H + HEAD) * scale;
      var ctx = canvas.getContext('2d');
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0);
      canvas.toBlob(function (blob) {
        if (!blob) { alert('导出失败，可以试试直接截图。'); return; }
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'listentime-' + (new Date().toISOString().slice(0, 10)) + '.png';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
      }, 'image/png');
    };
    img.onerror = function () { alert('导出图片失败，可以试试直接截图。'); };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  }

  /* -------------------------------------------------------------- 主流程 */

  function presentResult(res, scroll) {
    RESULT = res;
    dayCache = Object.create(null);

    var cands = largestNonPhoneDevices(res);
    sel = [cands[0].key];

    $('#uploadCard').hidden = true;
    $('#result').hidden = false;
    $('#demoBanner').hidden = !res.isDemo;
    $('#progressBox').hidden = true;

    buildDeviceChips(res);
    renderStats();
    renderChart();
    renderRecent();
    renderAdvice();
    if (scroll !== false) $('#result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function handleFile(file) {
    if (!file) return;
    $('#errorBox').hidden = true;
    $('#result').hidden = true;
    $('#drop').classList.add('is-busy');
    try {
      var res = await analyzeFile(file);
      if (!res.stats.matched) {
        var types = Object.keys(res.stats.audioTypes || {});
        var detail = types.length
          ? '和音频有关的记录有：\n· ' + types.map(function (t) {
              return t + '（' + res.stats.audioTypes[t] + ' 条）';
            }).join('\n· ')
          : '里面一条和音频有关的记录都没有。';
        showError('这个文件里没有找到「耳机音频音量」记录。',
          '一共扫描了 ' + (res.stats.records || 0) + ' 条记录。' + detail + '\n\n' +
          '如果确实是戴着 AirPods 听过歌，先去这里确认有没有数据：\n' +
          '「健康」App → 浏览 → 听力 → 耳机音频音量。那里是空的，导出包里就一定是空的。');
        $('#drop').classList.remove('is-busy');
        return;
      }
      $('#drop').classList.remove('is-busy');
      presentResult(res);
    } catch (e) {
      $('#drop').classList.remove('is-busy');
      var msg = (e && e.message) ? e.message : String(e);
      if (msg === 'NO_EXPORT_XML') {
        var names = (e.entries || []).slice(0, 12);
        var more = (e.count || 0) > names.length ? '\n…还有 ' + ((e.count || 0) - names.length) + ' 个文件' : '';
        showError('这个压缩包里没找到 export.xml。',
          '包里一共有 ' + (e.count || 0) + ' 个文件，前几个是：\n· ' + names.join('\n· ') + more);
      } else if (msg.indexOf('ZIP_BAD:') === 0) {
        showError('读取压缩包失败。', msg.slice(8));
      } else {
        showError('解析失败：' + msg, '可以换一个浏览器（推荐 Chrome / Edge / Safari 16.4 以上）再试一次。');
      }
    }
  }

  /* -------------------------------------------------------------- 示例 */

  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  // 造一份「像真的」的健康导出 XML：140 天、两副耳机、有通勤日也有空白日
  function buildDemoXml() {
    var OFF = 480, DAY = 86400000, TOTAL_DAYS = 140;
    var rnd = mulberry32(20261126);
    // 基准点用真 UTC：fuse() 会加 8 小时再打印，所以 12:00Z 对应当地 20:00
    var endWall = Date.UTC(2026, 10, 26, 12, 0, 0);
    var lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<HealthData locale="zh_CN">',
      ' <ExportDate value="2026-11-26 21:00:00 +0800"/>'];

    function pad(n) { return n < 10 ? '0' + n : '' + n; }
    function fuse(utc, off) {
      var d = new Date(utc + off * 60000);
      return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) +
        ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()) + ' +0800';
    }
    function dev(name, model) {
      return '&lt;&lt;HKDevice: 0x282abc1f0&gt; name:' + name + ', manufacturer:Apple Inc., model:' + model +
        ', hardware:1.0.0, software:6A321&gt;';
    }
    var AIR = dev('AirPods Pro', 'A2084');
    var BEATS = dev('Beats Studio3', 'A1914');

    function push(startUtc, name, device, db) {
      var endUtc = startUtc + 60000;
      lines.push(' <Record type="HKQuantityTypeIdentifierHeadphoneAudioExposure" sourceName="iPhone"' +
        ' sourceVersion="17.4" device="' + device + '" unit="dBASPL" creationDate="' + fuse(endUtc, OFF) +
        '" startDate="' + fuse(startUtc, OFF) + '" endDate="' + fuse(endUtc, OFF) + '" value="' + db + '"/>');
    }

    for (var i = TOTAL_DAYS - 1; i >= 0; i--) {
      var dayStart = endWall - i * DAY;
      var d = new Date(dayStart + OFF * 60000);
      var dow = d.getUTCDay();
      var weekend = dow === 0 || dow === 6;

      // 约 12% 的天数完全没听
      if (rnd() < 0.12) continue;

      var minutes = weekend
        ? 20 + rnd() * 150
        : 15 + rnd() * 105;
      var start = dayStart - 3 * 3600000 + Math.floor(rnd() * 40) * 60000; // 傍晚前后
      var n = Math.max(1, Math.round(minutes));
      var dbBase = 58 + rnd() * 22;

      for (var m = 0; m < n; m++) {
        push(start + m * 60000, 'AirPods Pro', AIR, Math.round(dbBase + (rnd() - 0.5) * 8));
      }

      // 大约三分之一的天数还会用 Beats 听一会儿
      if (rnd() < 0.34) {
        var n2 = 5 + Math.floor(rnd() * 45);
        var start2 = start + n * 60000 + 1800000;
        for (var k = 0; k < n2; k++) {
          push(start2 + k * 60000, 'Beats Studio3', BEATS, Math.round(64 + rnd() * 12));
        }
      }
    }
    lines.push('</HealthData>');
    return lines.join('\n');
  }

  async function runDemo(auto) {
    $('#errorBox').hidden = true;
    $('#uploadCard').hidden = false;
    setProgress(0, '正在生成示例数据…');
    await yieldUI();

    var xml = buildDemoXml();
    var session = HealthParser.createSession();
    var step = 256 * 1024;
    for (var i = 0; i < xml.length; i += step) {
      session.push(xml.slice(i, i + step));
      setProgress(i / xml.length * 0.97);
      await yieldUI();
    }
    var res = session.end();
    res.isDemo = true;
    presentResult(res, !auto);
  }

  function reset() {
    RESULT = null;
    sel = [];
    dayCache = Object.create(null);
    $('#result').hidden = true;
    $('#uploadCard').hidden = false;
    $('#errorBox').hidden = true;
    $('#progressBox').hidden = true;
    $('#file').value = '';
    $('#drop').classList.remove('is-busy');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ---------------------------------------------------------------- 绑定 */

  function init() {
    var drop = $('#drop');
    var input = $('#file');

    // 手机上没有「拖拽」，把文案和入口换成点击
    var isTouch = (window.matchMedia && window.matchMedia('(hover: none)').matches) ||
      ('ontouchstart' in window && !window.matchMedia('(pointer: fine)').matches) ||
      /[?&]touch=1/.test(location.search);
    if (isTouch) {
      var title = $('.drop-title');
      if (title) title.innerHTML = '选择 <code>export.zip</code>';
      var sub = $('.drop-sub');
      if (sub) sub.innerHTML = '点这里，从「文件」App 里挑（也支持 export.xml）';
      var step3 = document.querySelector('.steps li:last-child');
      if (step3) step3.innerHTML = '在「文件」App 里找到 <code>export.zip</code>，回来点上面的框选它。';
    }

    var pick = $('#pickBtn');
    if (pick) pick.addEventListener('click', function (e) { e.stopPropagation(); input.click(); });
    drop.addEventListener('click', function () { input.click(); });
    drop.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
    });
    input.addEventListener('change', function () { handleFile(input.files[0]); });

    ['dragenter', 'dragover'].forEach(function (t) {
      drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.add('is-over'); });
    });
    ['dragleave', 'drop'].forEach(function (t) {
      drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.remove('is-over'); });
    });
    drop.addEventListener('drop', function (e) {
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) handleFile(f);
    });
    // 防止拖到页面其他位置时浏览器直接打开文件
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });

    $$('.range').forEach(function (b) {
      b.addEventListener('click', function () {
        $$('.range').forEach(function (x) { x.classList.remove('is-on'); });
        b.classList.add('is-on');
        range = b.dataset.range;
        renderChart();
      });
    });

    $('#exportBtn').addEventListener('click', exportPng);
    $('#againBtn').addEventListener('click', reset);
    $('#demoBtn').addEventListener('click', function () { runDemo(false); });
    $('#demoExit').addEventListener('click', reset);

    if (/[?&]demo(=1)?(&|$)/.test(location.search)) runDemo(true);

    var t;
    window.addEventListener('resize', function () {
      clearTimeout(t);
      t = setTimeout(function () { if (RESULT) renderChart(); }, 160);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
