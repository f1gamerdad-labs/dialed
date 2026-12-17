/* Sim Racing Graphics Optimiser - core logic (no AI, no network).
   Works in the browser (window.TunerCore) and in Node (require). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TunerCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- PresentMon capture parsing ----------
  var ALIASES = {
    ft: ['msbetweenpresents', 'frametime'],
    cpuBusy: ['mscpubusy', 'cpubusy'],
    gpuBusy: ['msgpubusy', 'gpubusy', 'msgpuactive'],
    gpuUtil: ['gpuutilization'],
    vramSize: ['gpumemorysize'],
    vramUsed: ['gpumemorysizeused'],
    frameType: ['frametype'],
    app: ['application']
  };

  function num(v) {
    if (v === undefined || v === '' || v === 'NA') return NaN;
    var n = parseFloat(v);
    return isFinite(n) ? n : NaN;
  }

  function parseCapture(text, name) {
    var lines = text.split(/\r?\n/);
    var header = (lines[0] || '').replace(/^﻿/, '').split(',').map(function (h) { return h.trim().toLowerCase(); });
    var col = {};
    Object.keys(ALIASES).forEach(function (k) {
      col[k] = -1;
      for (var i = 0; i < ALIASES[k].length && col[k] < 0; i++) col[k] = header.indexOf(ALIASES[k][i]);
    });
    if (col.ft < 0) throw new Error('"' + name + '" does not look like a PresentMon capture (no frame time column).');

    var cap = { name: name, app: '', ft: [], cpuBusy: [], gpuBusy: [], gpuUtil: [], vramSize: NaN, vramUsedMax: NaN };
    for (var r = 1; r < lines.length; r++) {
      if (!lines[r]) continue;
      var c = lines[r].split(',');
      if (col.frameType >= 0 && c[col.frameType] && c[col.frameType] !== 'Application') continue;
      var ft = num(c[col.ft]);
      if (!(ft > 0)) continue;
      cap.ft.push(ft);
      cap.cpuBusy.push(col.cpuBusy >= 0 ? num(c[col.cpuBusy]) : NaN);
      cap.gpuBusy.push(col.gpuBusy >= 0 ? num(c[col.gpuBusy]) : NaN);
      cap.gpuUtil.push(col.gpuUtil >= 0 ? num(c[col.gpuUtil]) : NaN);
      if (!cap.app && col.app >= 0) cap.app = c[col.app];
      if (col.vramSize >= 0) { var s = num(c[col.vramSize]); if (s > 0) cap.vramSize = s; }
      if (col.vramUsed >= 0) { var u = num(c[col.vramUsed]); if (u > 0 && !(u <= cap.vramUsedMax)) cap.vramUsedMax = u; }
    }
    if (cap.ft.length < 300) throw new Error('"' + name + '" has too few frames (' + cap.ft.length + '). Capture at least 30 seconds on track.');
    trimBackgroundLimit(cap);
    return cap;
  }

  // Many games drop to 30 FPS while they are not the window in use. A capture started (or ended) that way holds a steady 30 FPS for a moment
  // and then runs far faster. Those frames are the limiter, not the settings, so they are left out and noted in cap.trimmed.
  // All of these must hold, so a heavy stretch of real driving is not mistaken for it:
  //   at least a second, almost every frame close to 33.3 ms, the graphics card clearly waiting, and the rest at least 1.45 times faster.
  function trimBackgroundLimit(cap) {
    var ft = cap.ft, n = ft.length, LIMIT = 1000 / 30;
    function near(i) { return ft[i] > LIMIT * 0.87 && ft[i] < LIMIT * 1.13; }
    function median(a) { return pct(sorted(a), 0.5); }
    function run(from, step) {   // how many frames from this end are held at the limit (one odd frame in ten is allowed)
      var odd = 0, count = 0, last = 0, i;
      for (i = from; i >= 0 && i < n; i += step) {
        count++;
        if (near(i)) last = count; else if (++odd > Math.max(2, count * 0.1)) break;
      }
      return last;
    }
    var head = run(0, 1), tail = head < n ? run(n - 1, -1) : 0;
    function check(a, b) {   // frames a..b-1
      var part = ft.slice(a, b), ms = part.reduce(function (x, y) { return x + y; }, 0), g = median(cap.gpuBusy.slice(a, b));
      return ms >= 1000 && Math.abs(median(part) - LIMIT) < 1 && !(g > LIMIT * 0.75) ? ms : 0;
    }
    var headMs = head ? check(0, head) : 0, tailMs = tail ? check(n - tail, n) : 0;
    if (!headMs) head = 0;
    if (!tailMs) tail = 0;
    if (!head && !tail) return;
    if (n - head - tail < 300 || !(median(ft.slice(head, n - tail)) < LIMIT / 1.45)) return;
    ['ft', 'cpuBusy', 'gpuBusy', 'gpuUtil'].forEach(function (k) { cap[k] = cap[k].slice(head, n - tail); });
    cap.trimmed = { startSec: headMs / 1000, endSec: tailMs / 1000 };
  }

  // ---------- statistics ----------
  function sorted(a) { return a.filter(isFinite).sort(function (x, y) { return x - y; }); }
  function pct(s, p) { // s is sorted
    if (!s.length) return NaN;
    var i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
    return s[lo] + (s[hi] - s[lo]) * (i - lo);
  }
  function mean(a) { var f = a.filter(isFinite); return f.length ? f.reduce(function (x, y) { return x + y; }, 0) / f.length : NaN; }

  // A picture of one capture over time: the slowest frame in each slice of the run, and every stutter with the side (processor or graphics card)
  // that held it up. Stutters use the same rule as summarise(), so the graph and the numbers always agree.
  function timeline(cap, buckets) {
    buckets = buckets || 240;
    var ft = cap.ft || [], n = ft.length, total = ft.reduce(function (x, y) { return x + y; }, 0);
    if (!n || !(total > 0)) return { seconds: 0, points: [], spikes: [], medianMs: NaN, spikeAtMs: NaN };
    var med = pct(sorted(ft), 0.5), medCpu = pct(sorted(cap.cpuBusy || []), 0.5), medGpu = pct(sorted(cap.gpuBusy || []), 0.5);
    var spikeAt = Math.max(med * 2, med + 4), width = total / buckets, t = 0, points = [], spikes = [], b = -1, i;
    for (i = 0; i < n; i++) {
      var idx = Math.min(buckets - 1, Math.floor(t / width));
      if (idx !== b) { b = idx; points.push({ t: idx * width / 1000, avg: 0, max: 0, n: 0 }); }
      var p = points[points.length - 1]; p.avg += ft[i]; p.n++; if (ft[i] > p.max) p.max = ft[i];
      if (ft[i] > spikeAt) {
        var dc = (cap.cpuBusy || [])[i] - medCpu, dg = (cap.gpuBusy || [])[i] - medGpu;
        spikes.push({ t: t / 1000, ms: ft[i], side: isFinite(dg) && dg > dc ? 'gpu' : isFinite(dc) ? 'cpu' : 'unknown' });
      }
      t += ft[i];
    }
    points.forEach(function (p) { p.avg = p.n ? p.avg / p.n : 0; });
    return { seconds: total / 1000, points: points, spikes: spikes, medianMs: med, spikeAtMs: spikeAt };
  }
  // Plain-language reading of a timeline. vramPressure: true when graphics memory is nearly full (from the diagnosis).
  function stutterNotes(tl, vramPressure) {
    var out = [], s = tl.spikes;
    if (!tl.points.length) return out;
    if (!s.length) { out.push('Smooth: no stutters in this capture.'); return out; }
    var early = s.filter(function (x) { return x.t <= 15; }).length, cpu = s.filter(function (x) { return x.side === 'cpu'; }).length, gpu = s.filter(function (x) { return x.side === 'gpu'; }).length;
    var worst = s.reduce(function (a, x) { return x.ms > a.ms ? x : a; }, s[0]);
    out.push(s.length + (s.length === 1 ? ' stutter' : ' stutters') + ', the worst a ' + Math.round(worst.ms) + ' ms freeze at ' + Math.round(worst.t) + ' s.');
    if (s.length >= 2 && early / s.length >= 0.6) out.push('Most of them are in the first 15 seconds. That is usually the game loading shaders and textures as the session starts, and it settles down. Drive a lap or two before you capture.');
    else if (cpu > gpu * 1.5 && cpu >= 2) out.push('Most start on the processor side. Close background programs first, then look at car and mirror settings.');
    else if (gpu > cpu * 1.5 && gpu >= 2) out.push(vramPressure ? 'Most start on the graphics card side, and graphics memory is nearly full. Lower texture and shadow settings.' : 'Most start on the graphics card side, which usually means shader or texture loading.');
    return out;
  }

  function summarise(caps) {
    if (!Array.isArray(caps)) caps = [caps];
    var ft = [], cpu = [], gpu = [], util = [], vramSize = NaN, vramUsed = NaN;
    caps.forEach(function (c) {
      ft = ft.concat(c.ft); cpu = cpu.concat(c.cpuBusy); gpu = gpu.concat(c.gpuBusy); util = util.concat(c.gpuUtil);
      if (c.vramSize > 0) vramSize = c.vramSize;
      if (c.vramUsedMax > 0 && !(c.vramUsedMax <= vramUsed)) vramUsed = c.vramUsedMax;
    });
    var n = ft.length, total = ft.reduce(function (x, y) { return x + y; }, 0);
    // How much do separate captures disagree about the 1% low? Large spread means a noisy comparison.
    var lows = caps.map(function (c) { return 1000 / pct(sorted(c.ft), 0.99); });
    var lowSpread = lows.length > 1 ? (Math.max.apply(null, lows) - Math.min.apply(null, lows)) / mean(lows) : 0;
    var sft = sorted(ft), med = pct(sft, 0.5);
    var medCpu = pct(sorted(cpu), 0.5), medGpu = pct(sorted(gpu), 0.5);

    var gpuRatio = [], i;
    for (i = 0; i < n; i++) if (isFinite(gpu[i])) gpuRatio.push(Math.min(1, gpu[i] / ft[i]));

    // Stutters: frames far longer than normal, and which side caused them.
    var spikeAt = Math.max(med * 2, med + 4), spikes = 0, spikeCpu = 0, spikeGpu = 0;
    // Slowest 5% of frames: which side is holding them back?
    var slowAt = pct(sft, 0.95), slow = 0, slowGpu = 0;
    for (i = 0; i < n; i++) {
      if (ft[i] > spikeAt) {
        spikes++;
        var dc = cpu[i] - medCpu, dg = gpu[i] - medGpu;
        if (isFinite(dg) && dg > dc) spikeGpu++; else if (isFinite(dc)) spikeCpu++;
      }
      if (ft[i] >= slowAt && isFinite(gpu[i])) { slow++; if (gpu[i] / ft[i] >= 0.9) slowGpu++; }
    }

    return {
      frames: n,
      captureCount: caps.length,
      lowSpread: lowSpread,
      seconds: total / 1000,
      avgFps: 1000 * n / total,
      low1: 1000 / pct(sft, 0.99),
      low01: 1000 / pct(sft, 0.999),
      medianMs: med,
      hasGpu: gpuRatio.length > n * 0.5,
      gpuLoad: pct(sorted(gpuRatio), 0.5),          // share of each frame the GPU was busy
      gpuUtil: mean(util),
      spikes: spikes,
      spikesPerMin: spikes / (total / 60000),
      spikeSide: spikes ? (spikeGpu > spikeCpu ? 'gpu' : 'cpu') : null,
      slowSide: slow ? (slowGpu / slow > 0.5 ? 'gpu' : 'cpu') : null,
      vramSizeMB: vramSize / 1048576,
      vramUsedMB: vramUsed / 1048576,
      vramPct: vramUsed / vramSize
    };
  }

  // ---------- iRacing .ini parsing ----------
  function parseIni(text) {
    var out = {}, sec = '';
    text.split(/\r?\n/).forEach(function (line) {
      var m = line.match(/^\s*\[(.+?)\]\s*$/);
      if (m) { sec = m[1]; out[sec] = out[sec] || {}; return; }
      m = line.match(/^\s*([^=;\s][^=;]*?)\s*=\s*([^;\t]*?)\s*(;.*)?$/);
      if (m && sec) out[sec][m[1]] = m[2];
    });
    return out;
  }

  function iniNum(ini, sec, key) { return ini && ini[sec] && ini[sec][key] !== undefined ? parseFloat(ini[sec][key]) : NaN; }

  // ---------- diagnosis ----------
  var GOALS = {
    smooth:   { label: 'Smoothness',  floor: 0.95, raise: 0 },
    balanced: { label: 'Balanced',    floor: 0.80, raise: 3 },
    eyecandy: { label: 'Eye candy',   floor: 0.65, raise: 6 }
  };

  // Each sim says where its frame cap and refresh rate live. These are iRacing's.
  function iracingCapInfo(ini) {
    var g = 'Graphics Options', cap = NaN;
    if (iniNum(ini, g, 'LimitFrameRate') === 1) cap = iniNum(ini, g, 'DesiredFPSLimit');
    var refresh = iniNum(ini, 'Display', 'RefreshRate');
    if (iniNum(ini, g, 'VerticalSync') === 1 && refresh > 0) cap = isFinite(cap) ? Math.min(cap, refresh) : refresh;
    return { cap: cap, refresh: refresh };
  }

  function diagnose(m, ini, opts) {
    var info = (opts.capInfo || iracingCapInfo)(ini), cap = info.cap, refresh = info.refresh;

    // typed target, else the frame cap, else the refresh rate (from the file, or from the player's screen when the file does not say), else 60
    var target = opts.target > 0 ? opts.target : (isFinite(cap) ? cap : (refresh > 0 ? refresh : (opts.screenHz > 0 ? opts.screenHz : 60)));
    var goal = GOALS[opts.goal] || GOALS.balanced;
    var floorFps = target * goal.floor;

    var capped = isFinite(cap) && m.avgFps >= cap * 0.97;
    var gpuBound = m.hasGpu ? m.gpuLoad >= 0.9 : m.gpuUtil >= 92;
    var known = m.hasGpu || isFinite(m.gpuUtil);
    var limiter = capped ? 'cap' : !known ? 'unknown' : gpuBound ? 'gpu' : 'cpu';
    // Which part to relieve when frame rate needs to come up.
    var relieve = limiter === 'cap' ? (m.slowSide || 'cpu') : limiter === 'unknown' ? 'gpu' : limiter;

    return {
      cap: cap, capped: capped, target: target, goal: goal, floorFps: floorFps, vrHalf: !!opts.vrHalf, headsetHz: opts.headsetHz || 0,
      limiter: limiter, relieve: relieve,
      deficit: floorFps / m.low1 - 1,            // > 0 means 1% lows are below the goal's floor
      gpuHeadroom: known && (m.hasGpu ? m.gpuLoad < 0.8 : m.gpuUtil < 80),
      vram: !(m.vramPct > 0) ? 'unknown' : m.vramPct >= 0.9 ? 'pressure' : m.vramPct >= 0.85 ? 'watch' : 'ok',
      stutter: m.spikesPerMin >= 6 ? 'bad' : m.spikesPerMin >= 2 ? 'some' : 'ok'
    };
  }

  // ---------- recommendations ----------
  function levelIndex(s, v) { // index of the highest level <= current value
    // an exact match wins, so a list kept in quality order whose numbers are not in order (AC EVO stores Off as 4) still works
    var at = s.levels.indexOf(v);
    if (at >= 0) return at;
    var idx = -1;
    for (var i = 0; i < s.levels.length; i++) {
      if (s.inverted ? s.levels[i] === v : s.levels[i] <= v) idx = i;
    }
    return idx;
  }
  function label(s, v) {
    var i = s.levels.indexOf(v);
    if (s.labels && i >= 0) return s.plainLabels ? s.labels[i] : s.labels[i] + ' (' + v + ')';   // plainLabels: the number is no use to the reader (e.g. "48 cars")
    return s.fmt ? s.fmt(v) : String(v);   // a value between two listed levels (a slider) is written the way the levels are, e.g. 125% not 1.25
  }
  function active(s, opt, ini) { // setting only matters when its parent setting is on
    if (!s.requires) return true;
    return Object.keys(s.requires).every(function (k) {
      // "section|KEY" names a setting in another section (an extension's own switch, for example); a plain KEY is looked up beside this setting
      var at = k.indexOf('|'), v = at < 0 ? opt[k] : ((ini || {})[k.slice(0, at)] || {})[k.slice(at + 1)];
      return parseFloat(v) === s.requires[k];
    });
  }

  // What earlier rounds tell us: what was reverted, what was skipped, and what demonstrably helped.
  function readHistory(hist) {
    var mem = { reverted: {}, skips: {}, ev: {} };
    hist.forEach(function (r, idx) {
      var recent = idx >= hist.length - 3;
      var changesMade = r.applied.filter(function (c) { return c.dir !== 'revert'; }).length;
      r.applied.forEach(function (c) {
        if (c.dir === 'revert') { if (recent) mem.reverted[c.key] = c.name; return; }
        if (!r.result || changesMade > 2) return; // an outcome can only be credited when few changes were made together
        var e = mem.ev[c.key] = mem.ev[c.key] || { helped: 0, noEffect: 0, hurt: 0 };
        if (r.result.verdict === 'same' && r.result.otherGain) return;   // the average or stutters improved, so it is not "no effect"
        if (r.result.verdict === 'better') e.helped++; else if (r.result.verdict === 'same') e.noEffect++; else e.hurt++;
      });
      (r.skipped || []).forEach(function (k) { mem.skips[k] = (mem.skips[k] || 0) + 1; });
    });
    return mem;
  }
  function histWeight(mem, key) {
    var w = 1, e = mem.ev[key];
    // A step that did nothing is demoted hard: a further step on the same setting is unlikely to be the lever.
    if (e) w *= (1 + 0.3 * e.helped) / ((1 + 2 * e.noEffect) * (1 + 0.6 * e.hurt));
    return w * Math.pow(0.8, mem.skips[key] || 0);
  }
  var TIER_ORDER = { first: 0, worth: 1, last: 2, spare: 3 };

  // section: 'Graphics Options' (driving) or 'Replay Graphics' (replays). Memory and cap settings always live in Graphics Options.
  // ctx.history: earlier rounds for this section, used to rank (not just to filter) the new suggestions.
  function recommend(m, d, ini, table, section, ctx) {
    var opt = (ini && ini[section || 'Graphics Options']) || {};
    var gopt = (ini && ini['Graphics Options']) || {};
    var changes = [], notes = [], used = {};
    var mem = readHistory((ctx && ctx.history) || []);
    // The player's own preferences: settings never to change, settings never to turn up, streaming, and the sync technology in use.
    var prefs = (ctx && ctx.prefs) || {}, never = prefs.never || {}, noUp = prefs.noUp || {};
    var power = d.goal === GOALS.eyecandy ? 2 : 1; // eye candy protects high-impact visuals harder

    // How far can we trust the diagnosis this round?
    var issues = [];
    if (d.limiter === 'unknown') issues.push('the limiting part could not be identified');
    if (m.captureCount < 2) issues.push('there is only one capture');
    else if (m.lowSpread >= 0.12) issues.push('your captures disagree with each other');
    if (m.seconds / Math.max(1, m.captureCount) < 45) issues.push('the captures are short');
    var diagGood = issues.length === 0;

    // Shared community results (table fields proven / weak) rank ahead of the cost estimates: a setting proven on the part
    // that limits this PC comes before any estimate, and one the results show does little comes after the rest of its tier.
    function provenFor(s, part) { return (part && s.proven && s.proven[part] > 0) ? s.proven[part] : 0; }
    function weakFor(s, part) { return s.weak === true || (part && s.weak && s.weak.indexOf && s.weak.indexOf(part) >= 0); }
    // This PC's own history outranks the crowd: once the player has skipped a proven setting three times, or it did nothing or
    // hurt on this PC, it keeps its "do first" place but is ranked by the usual estimate again.
    function crowdHolds(s) { var e = mem.ev[s.key]; return histWeight(mem, s.key) >= 0.6 && !(e && e.hurt); }
    function benefit(s, part) { // cost is squared so one heavy setting outranks several light ones
      var p = provenFor(s, part);
      if (p && crowdHolds(s)) return (100 + p) * histWeight(mem, s.key);
      return s[part] * s[part] / Math.pow(s.visual + 0.5, power) * histWeight(mem, s.key) * (weakFor(s, part) ? 0.25 : 1);
    }
    // A setting can live in a different file section from the default (LMU keeps video and graphics settings apart).
    function optOf(s) { return (ini && ini[s.section || section || 'Graphics Options']) || {}; }
    function add(s, toIdx, dir, why, part, forceTier) {
      if (used[s.key]) return;
      used[s.key] = true;
      var from = parseFloat(optOf(s)[s.key]), to = s.levels[toIdx];
      var relief = part ? s[part] : 0, ev = mem.ev[s.key];
      var tier = forceTier || (dir === 'up' ? 'spare' : provenFor(s, part) ? 'first' : relief >= 2 && s.visual <= 1 && !weakFor(s, part) ? 'first' : s.visual >= 3 ? 'last' : 'worth');
      if (dir === 'down' && provenFor(s, part) && s.proof) why += ' ' + s.proof;
      else if (dir === 'down' && weakFor(s, part)) why += ' Shared Dialed results show this gives very little frame rate, so it comes after the settings that do.';
      var conf, confWhy;
      if (s.unverified && !(ev && ev.helped > 0)) { conf = 'low'; confWhy = 'How this setting behaves in this sim is not confirmed yet, so treat it as a good guess.'; }
      else if (ev && ev.noEffect > 0 && !ev.helped) { conf = 'low'; confWhy = 'This showed no effect on your PC earlier.'; }
      else if (ev && ev.helped > 0 && !ev.hurt && diagGood) { conf = 'high'; confWhy = 'This helped on your PC in an earlier round.'; }
      else if (diagGood && dir === 'down' && provenFor(s, part)) { conf = 'medium'; confWhy = 'Shared Dialed results from other PCs back this up. The size of the gain on your PC is an estimate until you test it.'; }
      else if (diagGood && relief >= 2) { conf = 'medium'; confWhy = 'Heavy on the part limiting you. The size of the gain is an estimate until you test it.'; }
      else { conf = 'low'; confWhy = issues.length ? 'Less certain because ' + issues.join(' and ') + '.' : 'Only a light effect on the part limiting you.'; }
      changes.push({ key: s.key, name: s.name, scope: s.scope, section: s.section || section || 'Graphics Options', from: from, to: to,
        fromLabel: label(s, from), toLabel: label(s, to), dir: dir, why: why, cpu: s.cpu, gpu: s.gpu, vram: s.vram, visual: s.visual,
        relief: relief, tier: tier, confidence: conf, confWhy: confWhy, proven: dir === 'down' && !!provenFor(s, part),
        score: dir === 'up' ? s.visual / (s.cpu + s.gpu + 0.5) * histWeight(mem, s.key) : part ? benefit(s, part) : 0 });
    }
    function candidates(dir) {
      return table.settings.map(function (s) {
        var o = optOf(s);
        if (o[s.key] === undefined || !active(s, o, ini) || mem.reverted[s.key]) return null;
        if (never[s.key] || (dir > 0 && noUp[s.key])) return null;   // the player said to leave this alone (or never to turn it up)
        var i = levelIndex(s, parseFloat(o[s.key]));
        if (i < 0) return null;
        // exact: the table's levels are only partly known, so a value the table does not list is left alone rather than guessed at
        // (a setting can opt out with exact: false: a slider value between two levels is then rounded down to the level below it)
        if ((s.exact === undefined ? table.exact : s.exact) && s.levels.indexOf(parseFloat(o[s.key])) < 0) return null;
        // a slider value that sits between two levels moves to the level just below it, not a further step down from the rounded-down one
        var j = (s.levels.indexOf(parseFloat(o[s.key])) < 0 && !s.inverted && dir < 0) ? i : i + dir;
        if (j < 0 || j >= s.levels.length) return null;
        if (dir < 0 && s.min !== undefined && !s.inverted && s.levels[j] < s.min) return null;
        if (dir < 0 && s.minIndex !== undefined && j < s.minIndex) return null;
        if (dir > 0 && s.noRaise) return null;
        return { s: s, to: j };
      }).filter(Boolean);
    }
    var PART = { cpu: 'processor (CPU)', gpu: 'graphics card (GPU)', vram: 'graphics memory (VRAM)' };

    // 1. Graphics memory pressure is fixed first: it causes stutter whatever the frame rate.
    if (d.vram === 'pressure') {
      candidates(-1).filter(function (c) { return c.s.vram >= 2; })
        .sort(function (a, b) { return benefit(b.s, 'vram') - benefit(a.s, 'vram'); })
        .slice(0, 3).forEach(function (c) {
          add(c.s, c.to, 'down', 'Frees graphics memory, which is ' + Math.round(m.vramPct * 100) + '% full.', 'vram', 'first');
        });
    }

    // 2. Below the goal's frame-rate floor: cut what loads the limiting part, cheapest-looking first.
    if (d.deficit > 0) {
      var r = d.relieve, count = d.deficit < 0.10 ? 3 : d.deficit < 0.25 ? 6 : 10;
      candidates(-1).filter(function (c) { return c.s[r] > 0; })
        .sort(function (a, b) { return benefit(b.s, r) - benefit(a.s, r); })
        .slice(0, count).forEach(function (c) {
          add(c.s, c.to, 'down', 'Takes ' + ['', 'a little', 'a fair amount of', 'a lot of'][c.s[r]] + ' load off the ' + PART[r] +
            ' for ' + ['no', 'a small', 'a moderate', 'a big'][c.s.visual] + ' visual cost.', r);
        });
    }

    // 3. Comfortably above the floor: spend spare capacity on visuals (not for the smoothness goal).
    // The usual margin is 10% above the floor. When the game is already holding the frame cap and the graphics card has clear spare
    // room, raising graphics-card-heavy settings does little to the 1% lows, so a 5% margin is enough.
    var raiseMargin = d.limiter === 'cap' && d.gpuHeadroom ? -0.05 : -0.10;
    // Someone who streams or records needs the headroom for the encoder, so nothing is turned up for them.
    if (d.deficit <= raiseMargin && d.goal.raise > 0 && d.vram !== 'pressure' && !prefs.streaming) {
      var spare = d.limiter === 'cap' ? (d.gpuHeadroom ? 'gpu' : null) : d.limiter === 'gpu' ? 'cpu' : d.limiter === 'cpu' ? 'gpu' : null;
      if (spare) {
        var other = spare === 'gpu' ? 'cpu' : 'gpu';
        candidates(+1).filter(function (c) {
          // A heavy setting (cost 2 or more) on the spare part can use it all up and make that part the new limit, so it is only
          // offered when there is a lot of room (30% above what the goal needs); holding the frame cap with graphics card headroom is exempt,
          // because the cap, not that part, is the limit. A shared result showed exactly this: two CPU-heavy
          // turn-ups tipped a PC into being CPU-limited and the stutters went from a few to 37 a minute.
          return c.s.visual > 0 && c.s[spare] > 0 && c.s[other] <= 1 && (d.limiter === 'cap' || c.s[spare] <= 1 || d.deficit <= -0.30) && (d.vram === 'ok' || !c.s.vram);
        })
          .sort(function (a, b) {
            return b.s.visual / (b.s.cpu + b.s.gpu + 0.5) * histWeight(mem, b.s.key) - a.s.visual / (a.s.cpu + a.s.gpu + 0.5) * histWeight(mem, a.s.key);
          })
          .slice(0, d.goal.raise).forEach(function (c) {
            add(c.s, c.to, 'up', 'Your ' + PART[spare] + ' has spare capacity, and this mostly uses that.', spare);
          });
      } else if (d.limiter === 'cap') {
        notes.push(table.vr ? 'You are holding your VR target, but the graphics card is already working hard, so there is no clear room to add visuals.'
          : 'You are holding your frame cap, but the graphics card is already working hard, so there is no clear room to add visuals.');
      }
    }

    if (d.deficit >= 0.25)
      notes.push('Your 1% lows (' + Math.round(m.low1) + ' FPS) are a long way below the ' + Math.round(d.floorFps) +
        ' FPS this goal needs at a ' + Math.round(d.target) + ' FPS target. These changes may not close the gap on their own. ' +
        (!table.vr ? 'A lower target or frame cap of about ' + Math.round(m.low1) + ' FPS would feel steadier on this hardware.'
          : d.vrHalf ? 'Even half your headset rate is out of reach with these settings. A lower render resolution would help most.'
          : 'In VR, a lower render resolution, or aiming for half your headset rate with motion smoothing, would feel steadier than chasing ' + Math.round(d.target) + ' FPS.'));
    if (table.vr && d.vrHalf)
      notes.push('You are aiming for half your headset rate (' + Math.round(d.target) + ' FPS at ' + Math.round(d.headsetHz) + ' Hz). This only works when the headset\'s motion smoothing is switched on and set to lock to half rate (Smart Smoothing in Pimax Play, Motion Smoothing in SteamVR, Application SpaceWarp or ASW on Meta). ' +
        'Frame times need to stay steady for it to look smooth, so the 1% lows matter even more than usual. Fast-moving edges can shimmer, and there is a little extra latency.');

    // 4. Checks that apply whatever the goal.
    var vid = parseFloat(gopt.VidMemToUseMB);
    if (vid > 0 && m.vramSizeMB > 0 && vid > m.vramSizeMB * 0.95)
      notes.push('The video memory slider (' + vid + ' MB) is set above what your card has (' + Math.round(m.vramSizeMB) + ' MB). Lower it to about ' + Math.round(m.vramSizeMB * 0.8) + ' MB.');
    if (parseFloat(gopt.CompressTexturesCars) === 0 && d.vram !== 'ok')
      notes.push('Car textures are uncompressed, which uses a lot of graphics memory.');
    if (d.stutter !== 'ok' && m.spikeSide === 'cpu')
      notes.push('Most stutters start on the processor side. Before changing settings, close browsers, overlays and dashboard apps and capture again, because background programs are a common cause.');
    if (d.stutter !== 'ok' && m.spikeSide === 'gpu')
      notes.push('Most stutters start on the graphics card side. Graphics memory pressure and shader or texture loading are the usual causes.');
    if (!isFinite(d.cap) && !table.vr)   // in VR the headset sets the rate, so frame cap and monitor sync advice does not apply
      notes.push(prefs.sync === 'vrr' && prefs.screenHz > 0
        ? 'You use G-Sync or FreeSync and no frame rate limit is set. Capping about 3 FPS below your refresh rate (' + Math.round(prefs.screenHz - 3) + ' FPS) keeps it working smoothly.'
        : 'No frame rate limit is set. Capping a few FPS below your refresh rate usually gives steadier frame times.');
    if (prefs.sync === 'vsync' && !table.vr)
      notes.push('V-sync is on: when your frame rate dips below your refresh rate' + (prefs.screenHz > 0 ? ' (' + Math.round(prefs.screenHz) + ' Hz)' : '') + ', V-sync can drop you to half of it, which feels like a big stutter. That is why Dialed treats your refresh rate as the target and watches the 1% lows closely.');
    if (prefs.streaming)
      notes.push('You stream or record while racing, so Dialed does not suggest turning anything up. Capture with your streaming or recording software running while you race, so the numbers include its cost.');
    var guarded = table.settings.filter(function (s) { return (never[s.key] || noUp[s.key]) && optOf(s)[s.key] !== undefined; }).map(function (s) { return s.name; });
    if (guarded.length)
      notes.push('Not touching the settings you asked to protect: ' + guarded.join(', ') + '.');
    if (d.limiter === 'unknown')
      notes.push('This capture has no graphics card timing columns, so the tool cannot tell which part is the limit. Capture with PresentMon 2.x for a full diagnosis.');

    var held = Object.keys(mem.reverted).filter(function (k) {
      return table.settings.some(function (s) { return s.key === k && optOf(s)[k] !== undefined; });
    });
    if (held.length)
      notes.push('Leaving alone because you reverted them recently: ' + held.map(function (k) { return mem.reverted[k]; }).join(', ') + '.');
    if (!changes.length && !(d.deficit > 0 && d.limiter === 'unknown'))
      notes.push('Nothing in your graphics settings is left that Dialed can safely change this round' +
        (held.length ? ' (the ones you put back are left alone)' : '') + '. ' +
        (d.deficit > 0
          ? 'Your 1% lows (' + Math.round(m.low1) + ' FPS) are still under what this goal needs' + (d.limiter === 'cpu' ? ', and the processor is the limit. ' : '. ') +
            'What usually helps from here: close background programs (browsers, overlays, dashboards), race with fewer cars on the grid, cap your frame rate a little below what you hold, and check the PC check page for memory speed and power plan.'
          : 'You are meeting your goal, so there is nothing you need to give up. If you want more visual quality, try the Eye candy goal.'));
    if (changes.length && !diagGood)
      notes.push('Confidence is lower this round because ' + issues.join(' and ') + '. Capture two or three full 60 second runs for firmer advice.');

    // Priority order: fix first, then worth trying, then only-if-needed, then spending spare capacity; best score first within each.
    changes.sort(function (a, b) { return TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || b.score - a.score; });
    changes.forEach(function (c, i) { c.priority = i + 1; });

    return { changes: changes, notes: notes };
  }

  // ---------- rounds: what was changed, and how it worked ----------
  function snapshot(m, names) {
    return { avgFps: m.avgFps, low1: m.low1, low01: m.low01, gpuLoad: m.gpuLoad, spikesPerMin: m.spikesPerMin,
      vramPct: isFinite(m.vramPct) ? m.vramPct : null, lowSpread: m.lowSpread || 0, captureNames: names.slice().sort(),
      perCapture: m.captureCount > 0 ? m.seconds / m.captureCount : 0 };
  }

  // Compare new captures with the baseline of the last applied round and
  // check the .ini to see what actually got changed.
  function assessRound(prev, m, d, ini, table, names) {
    var b = prev.baseline;
    var sameCaptures = names.slice().sort().join('|') === b.captureNames.join('|');
    var out = { sameCaptures: sameCaptures, verdict: null, delta: null, verify: [], reverts: [], notes: [] };

    out.verify = prev.applied.map(function (c) {
      var actual = parseFloat(((ini && ini[c.section || prev.section || 'Graphics Options']) || {})[c.key]);
      return { key: c.key, name: c.name, from: c.from, to: c.to, actual: actual,
        status: actual === c.to ? 'applied' : actual === c.from ? 'notApplied' : 'other' };
    });
    if (sameCaptures) {
      out.notes.push('These are the same captures you analysed before the changes, so there is nothing to compare yet. Apply the changes, then capture again.');
      return out;
    }

    out.delta = { avgFps: m.avgFps - b.avgFps, low1: m.low1 - b.low1, low01: m.low01 - b.low01,
      spikesPerMin: m.spikesPerMin - b.spikesPerMin, vramPct: (b.vramPct !== null && isFinite(m.vramPct)) ? m.vramPct - b.vramPct : null };
    if (m.seconds < 45) out.notes.push('This capture is only ' + Math.round(m.seconds) +
      ' seconds long, so the stutter count and 0.1% lows are unreliable. Capture at least 60 seconds for a fair comparison.');
    // A shorter or longer capture covers a different part of the lap (or session), so the numbers are not like for like.
    var perNow = m.captureCount > 0 ? m.seconds / m.captureCount : 0;
    if (b.perCapture > 0 && perNow > 0 && Math.abs(perNow - b.perCapture) / b.perCapture > 0.25)
      out.notes.push('Your earlier captures were about ' + Math.round(b.perCapture) + ' seconds each and these are about ' + Math.round(perNow) +
        ', so they cover different parts of the lap. For a fair comparison use the same capture length every round.');
    var rel = out.delta.low1 / b.low1;
    // 1% lows are not the whole story: a clearly higher average, or far fewer stutters, is also a gain.
    var avgUp = b.avgFps > 0 && out.delta.avgFps / b.avgFps >= 0.05;
    var fewerStutters = b.spikesPerMin - m.spikesPerMin >= 2 && m.spikesPerMin <= b.spikesPerMin / 2;
    // A difference only counts when it is bigger than the run-to-run noise: how far the separate captures of each round differ from each other (half their range is a fair guide to how far one run strays).
    var noise = Math.max(m.lowSpread || 0, b.lowSpread || 0) / 2, thr = Math.max(0.03, noise);
    out.verdict = rel <= -thr ? 'worse' : rel >= thr ? 'better' : 'same';
    out.otherGain = out.verdict === 'same' && (avgUp || fewerStutters);
    if (out.otherGain) out.notes.push('Your 1% lows are about the same, but ' + (avgUp ? 'your average rose from ' + Math.round(b.avgFps) + ' to ' + Math.round(m.avgFps) + ' FPS' : 'you have far fewer stutters') +
      ', so this round did help. Keep the changes unless you notice a difference in the picture that bothers you.');
    if (Math.abs(rel) >= 0.03 && Math.abs(rel) < thr) out.notes.push('Your 1% lows moved by about ' + Math.round(Math.abs(rel) * 100) + '%, but your separate captures differ from each other by about ' + Math.round(Math.max(m.lowSpread || 0, b.lowSpread || 0) * 100) + '%, so that is within the noise. Capture two or three clean runs each time for a firmer answer.');

    var inPlace = out.verify.filter(function (v) { return v.status === 'applied'; });
    var notApplied = out.verify.filter(function (v) { return v.status === 'notApplied'; });
    var other = out.verify.filter(function (v) { return v.status === 'other'; });
    if (notApplied.length) out.notes.push(notApplied.length + ' of the changes are not in your .ini file (' +
      notApplied.map(function (v) { return v.name; }).join(', ') + '). Results below only reflect the ones that went in.');
    if (other.length) out.notes.push(other.length + ' setting(s) were changed to something different from what was recommended (' +
      other.map(function (v) { return v.name; }).join(', ') + ').');

    function find(key) { for (var i = 0; i < table.settings.length; i++) if (table.settings[i].key === key) return table.settings[i]; }
    function revertOf(v, c, why, def) {
      var s = find(v.key);
      return { key: v.key, name: v.name, section: c.section || prev.section, from: v.actual, to: v.from, dir: 'revert',
        fromLabel: s ? label(s, v.actual) : String(v.actual), toLabel: s ? label(s, v.from) : String(v.from),
        why: why, visual: c.visual, defaultChecked: def };
    }
    var byKey = {};
    prev.applied.forEach(function (c) { byKey[c.key] = c; });

    if (out.verdict === 'worse') {
      // a change that was itself a put-back is not offered for putting back again: that would re-apply the setting it removed
      inPlace.filter(function (v) { return byKey[v.key].dir !== 'revert'; }).forEach(function (v) {
        out.reverts.push(revertOf(v, byKey[v.key], 'Your 1% lows went from ' + Math.round(b.low1) + ' to ' + Math.round(m.low1) +
          ' FPS after this round, so putting this back is the safe move.', true));
      });
    } else if (inPlace.length) {
      var smooth = d.goal === GOALS.smooth;
      var room = smooth ? d.deficit <= -0.15 : d.deficit <= -0.10;
      if (room) {
        inPlace.filter(function (v) { return byKey[v.key].visual >= (smooth ? 3 : 2); })
          .sort(function (x, y) { return byKey[y.key].visual - byKey[x.key].visual; })
          .slice(0, smooth ? 1 : 2).forEach(function (v) {
            out.reverts.push(revertOf(v, byKey[v.key], 'You are now ' + Math.round(-d.deficit * 100) + '% above what this goal needs, ' +
              'and this change cost visible quality. You can probably afford to give it back.', false));
          });
      }
    }
    // No measurable gain: a change that cost some looks bought nothing, so offer to put those looks back (never ticked by default).
    if (!out.reverts.length && out.verdict === 'same' && !out.otherGain) {
      inPlace.filter(function (v) { return byKey[v.key].visual >= 1; })
        .sort(function (x, y) { return byKey[y.key].visual - byKey[x.key].visual; })
        .slice(0, 2).forEach(function (v) {
          out.reverts.push(revertOf(v, byKey[v.key], 'No measurable gain from this change, so you can put the looks back without losing any frame rate.', false));
        });
    }
    if (inPlace.length > 1) out.notes.push('The changes went in together, so the tool cannot tell which one helped most. ' +
      'Apply fewer changes per round if you want to learn what each one does on your PC.');
    return out;
  }

  // ---------- write the changes back into the .ini text ----------
  function patchIni(text, changes, section) {
    var want = {}, sec = '', target = section || 'Graphics Options';
    changes.forEach(function (c) { want[c.key] = String(c.to); });
    return text.split(/(\r?\n)/).map(function (line) {
      var m = line.match(/^\s*\[(.+?)\]\s*$/);
      if (m) { sec = m[1]; return line; }
      if (sec !== target) return line;
      m = line.match(/^([^=;\s]+)=(\S*)(\s*)(;.*)?$/);
      if (!m || want[m[1]] === undefined) return line;
      var head = m[1] + '=' + want[m[1]];
      var tabAt = m[3].indexOf('\t');
      var spaces = tabAt >= 0 ? m[3].slice(0, tabAt) : m[3], rest = tabAt >= 0 ? m[3].slice(tabAt) : '';
      var width = (m[1] + '=' + m[2]).length + spaces.length;
      // keep a column of trailing spaces or comments lined up, but never add trailing spaces to a line that had none (AC's video.ini, for example)
      var pad = (m[3].length || m[4]) ? Math.max(width - head.length, m[4] ? 1 : 0) : 0;
      return head + new Array(pad + 1).join(' ') + rest + (m[4] || '');
    }).join('');
  }

  // ---------- override files that start empty (Custom Shaders Patch) ----------
  // CSP keeps only the values a player has changed, so a key (or the whole section, or the whole file) may not be there yet.
  // Replaces the key's value when it is there, otherwise adds it at the end of its section, creating the section if needed.
  // `section` may carry a page prefix ("lighting_fx:PERFORMANCE"): only the part after the colon is the section name in the file.
  function patchIniUpsert(text, changes, section) {
    var name = String(section).replace(/^[^:\]]*:/, '');
    var eol = text.indexOf('\r\n') >= 0 ? '\r\n' : (text.indexOf('\n') >= 0 ? '\n' : '\r\n');
    var lines = text === '' ? [] : text.split(/\r?\n/);
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    changes.forEach(function (c) {
      var start = -1, end = lines.length, i;
      for (i = 0; i < lines.length; i++) {
        var m = lines[i].match(/^\s*\[(.+?)\]\s*$/);
        if (!m) continue;
        if (start >= 0) { end = i; break; }
        if (m[1] === name) start = i;
      }
      var entry = c.key + '=' + String(c.to);
      if (start < 0) {                                              // the section is new
        if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('');
        lines.push('[' + name + ']', entry);
        return;
      }
      for (i = start + 1; i < end; i++) {
        var k = lines[i].match(/^\s*([^=;\s][^=]*?)\s*=/);
        if (k && k[1] === c.key) { lines[i] = entry; return; }
      }
      var at = end; while (at - 1 > start && lines[at - 1].trim() === '') at--;   // before the blank lines that close the section
      lines.splice(at, 0, entry);
    });
    return lines.join(eol) + eol;
  }

  // ---------- Le Mans Ultimate: two files ----------
  // Config_DX11.ini: "Key=value // comment" lines under [COMPONENTS].
  function parseLmuIni(text) {
    var out = {}, sec = '';
    text.split(/\r?\n/).forEach(function (line) {
      var m = line.match(/^\s*\[(.+?)\]\s*$/);
      if (m) { sec = m[1]; out[sec] = out[sec] || {}; return; }
      m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*(\/\/.*)?$/);
      if (m && sec) out[sec][m[1]] = m[2];
    });
    return out;
  }
  function decimalsOf(token) { var m = String(token).match(/\.(\d+)/); return m ? m[1].length : 0; }
  function patchLmuIni(text, changes, section) {
    var want = {};
    changes.forEach(function (c) { want[c.key] = c; });
    var sec = '';
    return text.split(/(\r?\n)/).map(function (line) {
      var m = line.match(/^\s*\[(.+?)\]\s*$/);
      if (m) { sec = m[1]; return line; }
      if (sec !== section) return line;
      m = line.match(/^(\s*)([A-Za-z0-9_]+)(\s*=\s*)([^\/\r\n]*?)(\s*(?:\/\/.*)?)$/);
      if (!m || !want[m[2]]) return line;
      var to = want[m[2]].to, d = decimalsOf(m[4]);
      return m[1] + m[2] + m[3] + (d ? to.toFixed(d) : String(to)) + m[5];
    }).join('');
  }

  // Settings.JSON: strict JSON; each setting has a "Key#" comment entry beside it. Booleans become 1/0 so they use the same levels as everything else.
  function parseLmuJson(text) {
    var data = JSON.parse(text.replace(/^﻿/, '')), out = {};
    Object.keys(data).forEach(function (sec) {
      if (!data[sec] || typeof data[sec] !== 'object') return;
      out[sec] = {};
      Object.keys(data[sec]).forEach(function (k) {
        if (/#$/.test(k)) return;
        var v = data[sec][k];
        out[sec][k] = v === true ? '1' : v === false ? '0' : String(v);
      });
    });
    return out;
  }
  function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  // Edits only the matching "Key": value lines inside the named section; everything else is left exactly as the game wrote it.
  function patchLmuJson(text, changes, section) {
    var want = {};
    changes.forEach(function (c) { want[c.key] = c; });
    var parts = text.split(/(\r?\n)/), inSec = false, indent = '';
    var head = new RegExp('^(\\s*)"' + escRe(section) + '"\\s*:\\s*\\{\\s*$');
    return parts.map(function (line) {
      var m;
      if (!inSec) { if ((m = line.match(head))) { inSec = true; indent = m[1]; } return line; }
      if (line.match(new RegExp('^' + indent + '\\},?\\s*$'))) { inSec = false; return line; }
      m = line.match(/^(\s*)"((?:[^"\\]|\\.)*)"(\s*:\s*)(.*?)(,?)\s*$/);
      if (!m || !want[m[2]]) return line;
      var old = m[4], to = want[m[2]].to, val;
      if (old === 'true' || old === 'false') val = to ? 'true' : 'false';
      else if (/^-?\d+\.\d+$/.test(old)) val = Number.isInteger(to) ? to.toFixed(1) : String(to);
      else val = String(to);
      return m[1] + '"' + m[2] + '"' + m[3] + val + m[5];
    }).join('');
  }

  // ---------- Assetto Corsa Competizione: Config\menuSettings.json ----------
  // Strict JSON, tab-indented, with the opening brace of every block on its own line. Reading is the same as LMU's Settings.JSON.
  // Writing edits only the matching "Key": value lines inside the named block (customGraphicOptions); every other byte stays as the game wrote it.
  function patchAccJson(text, changes, section) {
    var want = {};
    changes.forEach(function (c) { want[c.key] = c; });
    var parts = text.split(/(\r?\n)/), state = 0, indent = '';
    var head = new RegExp('^(\\s*)"' + escRe(section) + '"\\s*:\\s*(\\{)?\\s*$');
    return parts.map(function (line) {
      var m;
      if (state === 3) return line;
      if (state === 0) { if ((m = line.match(head))) { indent = m[1]; state = m[2] ? 2 : 1; } return line; }
      if (state === 1) { if (/^\s*\{\s*$/.test(line)) state = 2; return line; }
      if (line.match(new RegExp('^' + indent + '\\},?\\s*$'))) { state = 3; return line; }
      m = line.match(/^(\s*)"((?:[^"\\]|\\.)*)"(\s*:\s*)(.*?)(,?)\s*$/);
      if (!m || !want[m[2]]) return line;
      var old = m[4], to = want[m[2]].to, val;
      if (old === 'true' || old === 'false') val = to ? 'true' : 'false';
      else if (/^-?\d+\.\d+$/.test(old)) val = Number.isInteger(to) ? to.toFixed(1) : String(to);
      else val = String(to);
      return m[1] + '"' + m[2] + '"' + m[3] + val + m[5];
    }).join('');
  }

  // ---------- Assetto Corsa EVO: Saved Games\ACE\video.videosettings ----------
  // A protobuf file, read here as Latin-1 text (one character per byte). Field paths: 'f26' = top-level field 26 of the video message,
  // 'f19.1' = field 1 inside field 19. A value of 0 is not stored by the format at all, so an absent field reads as 0 and writing 0 removes it.
  // Only the fields listed in settings-table-evo.js are ever touched; every other byte is copied through unchanged.
  function evoBytes(t) { var a = new Array(t.length); for (var i = 0; i < t.length; i++) a[i] = t.charCodeAt(i) & 255; return a; }
  function evoText(a) { var s = ''; for (var i = 0; i < a.length; i += 8192) s += String.fromCharCode.apply(null, a.slice(i, i + 8192)); return s; }
  function evoRv(b, p) { var v = 0, m = 1, x; do { if (p.i >= b.length) throw new Error('truncated'); x = b[p.i++]; v += (x & 127) * m; m *= 128; } while (x & 128); return v; }
  function evoWv(v) { var o = []; while (v >= 128) { o.push((v % 128) | 128); v = Math.floor(v / 128); } o.push(v); return o; }
  function evoFields(b, from, to) {
    var p = { i: from }, out = [];
    while (p.i < to) {
      var s = p.i, tag = evoRv(b, p), f = { num: Math.floor(tag / 8), wire: tag % 8, start: s };
      if (f.wire === 0) f.value = evoRv(b, p);
      else if (f.wire === 2) { var len = evoRv(b, p); f.pstart = p.i; f.pend = p.i + len; p.i += len; }
      else if (f.wire === 5) p.i += 4;
      else if (f.wire === 1) p.i += 8;
      else throw new Error('unsupported field type');
      if (p.i > to) throw new Error('bad length');
      f.end = p.i; out.push(f);
    }
    return out;
  }
  function evoRoot(b) {
    var root = evoFields(b, 0, b.length), f1 = null, f2 = null;
    root.forEach(function (f) { if (f.wire === 2 && f.num === 1) f1 = f; if (f.wire === 2 && f.num === 2) f2 = f; });
    return { root: root, f1: f1, f2: f2 };
  }
  // Keys: 'fN' = field N of the graphics message (root field 2), 'fN.M' = field M inside it, 'dN' = field N of the display message (root field 1).
  // The game does not store a value of 0, so a field that is missing (or whose parent message is missing) reads as '0'.
  var EVO_PATHS = ['f19.1', 'f26', 'f47.1', 'f47.2'];
  function parseEvoProto(text, paths) {
    var out = { EVO: {} }, b = evoBytes(text), r;
    try { r = evoRoot(b); } catch (e) { return out; }
    if (!r.f2) return out;   // not the file this reader knows: offer nothing
    var inner = evoFields(b, r.f2.pstart, r.f2.pend), disp = r.f1 ? evoFields(b, r.f1.pstart, r.f1.pend) : [];
    (paths || EVO_PATHS).forEach(function (path) {
      var display = path.charAt(0) === 'd', parts = path.slice(1).split('.'), top = null;
      (display ? disp : inner).forEach(function (f) { if (f.num === Number(parts[0])) top = f; });
      if (parts.length === 1) { if (!top) out.EVO[path] = '0'; else if (top.wire === 0) out.EVO[path] = String(top.value); return; }
      if (top && top.wire !== 2) return;   // not a message where one was expected: leave it unread
      out.EVO[path] = '0';
      if (top) evoFields(b, top.pstart, top.pend).forEach(function (f) { if (f.num === Number(parts[1]) && f.wire === 0) out.EVO[path] = String(f.value); });
    });
    return out;
  }
  // edits: { fieldNumber: { set: n } | { sub: { fieldNumber: n } } }. Fields set to 0 are removed; fields that are absent and set above 0 are inserted in order.
  function evoRebuild(b, from, to, edits) {
    var fields = evoFields(b, from, to), out = [], pending = Object.keys(edits).map(Number).sort(function (a, c) { return a - c; });
    var seen = {};
    fields.forEach(function (f) { seen[f.num] = true; });
    pending = pending.filter(function (n) { return !seen[n]; });
    // a field that is not in the file yet: a plain value is written if above 0; a message is created holding its values above 0
    function insert(n) {
      var e = edits[n];
      if (e.set !== undefined) { if (e.set > 0) out.push.apply(out, evoWv(n * 8).concat(evoWv(e.set))); return; }
      var payload = [];
      Object.keys(e.sub || {}).map(Number).sort(function (a, c) { return a - c; }).forEach(function (k) { if (e.sub[k] > 0) payload = payload.concat(evoWv(k * 8), evoWv(e.sub[k])); });
      if (payload.length) out.push.apply(out, evoWv(n * 8 + 2).concat(evoWv(payload.length), payload));
    }
    fields.forEach(function (f) {
      while (pending.length && pending[0] < f.num) insert(pending.shift());
      var e = edits[f.num];
      if (e && f.wire === 0 && e.set !== undefined) { if (e.set > 0) out.push.apply(out, evoWv(f.num * 8).concat(evoWv(e.set))); return; }
      if (e && f.wire === 2 && e.sub) {
        var subEdits = {}; Object.keys(e.sub).forEach(function (k) { subEdits[k] = { set: e.sub[k] }; });
        var payload = evoRebuild(b, f.pstart, f.pend, subEdits);
        out.push.apply(out, evoWv(f.num * 8 + 2).concat(evoWv(payload.length), payload)); return;
      }
      for (var i = f.start; i < f.end; i++) out.push(b[i]);
    });
    pending.forEach(insert);
    return out;
  }
  function patchEvoProto(text, changes) {
    var b = evoBytes(text), r = evoRoot(b);
    if (!r.f2) return text;
    var edits = {}, dedits = {};
    changes.forEach(function (c) {
      var display = c.key.charAt(0) === 'd', parts = c.key.slice(1).split('.'), n = Number(parts[0]), target = display ? dedits : edits;
      if (parts.length === 1) target[n] = { set: Number(c.to) };
      else { target[n] = target[n] || { sub: {} }; target[n].sub = target[n].sub || {}; target[n].sub[parts[1]] = Number(c.to); }
    });
    if (Object.keys(dedits).length && !r.f1) return text;   // no display message to change: leave the file alone
    var inner = evoRebuild(b, r.f2.pstart, r.f2.pend, edits), disp = r.f1 && Object.keys(dedits).length ? evoRebuild(b, r.f1.pstart, r.f1.pend, dedits) : null, out = [];
    r.root.forEach(function (f) {
      if (f === r.f2) out.push.apply(out, evoWv(f.num * 8 + 2).concat(evoWv(inner.length), inner));
      else if (f === r.f1 && disp) out.push.apply(out, evoWv(f.num * 8 + 2).concat(evoWv(disp.length), disp));
      else for (var i = f.start; i < f.end; i++) out.push(b[i]);
    });
    return evoText(out);
  }

  // ---------- Assetto Corsa Rally: Saved\SaveGames\PlayerDataSaveSlot.sav ----------
  // An Unreal save, read here as Latin-1 text (one character per byte). Strings are an int32 length (counting the NUL), the text, a NUL.
  // The quality settings are a map of (enum type name, setting name, int32 value). Before the map: the graphics preset name, 12 bytes and the
  // map's count. The int32 after "PlayerSaveGameData" is the size of everything that follows it, so it changes if the preset name does.
  // Anything that does not look exactly like this is not read and not written.
  function acrInt(t, at) { return (t.charCodeAt(at) & 255) + (t.charCodeAt(at + 1) & 255) * 256 + (t.charCodeAt(at + 2) & 255) * 65536 + (t.charCodeAt(at + 3) & 255) * 16777216; }
  function acrBytes(v) { return String.fromCharCode(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255); }
  function acrStr(s) { return acrBytes(s.length + 1) + s + '\0'; }
  function acrFloat(t, at) {
    var d = new DataView(new ArrayBuffer(4));
    for (var i = 0; i < 4; i++) d.setUint8(i, t.charCodeAt(at + i) & 255);
    return d.getFloat32(0, true);
  }
  function acrLayout(text, keys) {
    var marker = acrStr('PlayerSaveGameData'), m = text.indexOf(marker);
    if (m < 0) return null;
    var sizeAt = m + marker.length;
    if (acrInt(text, sizeAt) !== text.length - sizeAt - 4) return null;
    var values = {};
    keys.forEach(function (k) {
      var s = acrStr(k), i = text.indexOf(s);
      if (i < 0 || text.indexOf(s, i + 1) >= 0 || acrInt(text, i + s.length) > 10) return;
      values[k] = i + s.length;
    });
    // the map starts with the first enum type name; its count sits just before, and the preset name ends 12 bytes before that
    var first = text.search(/EAll[A-Za-z]*ScalabilityQuality\0|EAlwaysOn[A-Za-z]*ScalabilityQuality\0/);
    if (first < 0) return null;
    var end = first - 20;   // back over: an int32, two floats, the map count and the first type name's length
    var preset = null;
    for (var len = 2; len <= 24; len++) {
      var at = end - len - 4;
      if (at > sizeAt && acrInt(text, at) === len && text.charAt(end - 1) === '\0' && /^[A-Za-z]+$/.test(text.slice(at + 4, end - 1))) { preset = { at: at, name: text.slice(at + 4, end - 1) }; break; }
    }
    return preset ? { sizeAt: sizeAt, preset: preset, values: values } : null;
  }
  // presets: { name: { key: value } } from the settings table. With a named preset the game uses the preset's values, not the ones stored.
  function parseAcrSave(text, keys, presets) {
    var out = { ACR: {} }, l = acrLayout(text, keys);
    if (!l) return out;
    var name = l.preset.name, known = (presets || {})[name];
    out.ACRINFO = { preset: name };
    var limit = acrFloat(text, l.preset.at - 60);   // frame limiter, 0 = off
    if (limit >= 30 && limit <= 300) out.ACRINFO.frameLimit = String(Math.round(limit));
    if (name !== 'Custom' && !known) return out;   // the values in the file are not the ones in use: offer nothing
    Object.keys(l.values).forEach(function (k) { out.ACR[k] = String(name === 'Custom' ? acrInt(text, l.values[k]) : known[k]); });
    return out;
  }
  // Writes the changed values. Under a known named preset every value is written (preset plus changes) and the preset becomes Custom,
  // exactly what the game does itself when one setting is changed. Under an unknown preset nothing is written.
  function patchAcrSave(text, changes, keys, presets) {
    var l = acrLayout(text, keys);
    if (!l) return text;
    var name = l.preset.name, known = (presets || {})[name];
    if (name !== 'Custom' && !known) return text;
    if (!changes.some(function (c) { return l.values[c.key] !== undefined; })) return text;
    var set = {};
    if (name !== 'Custom') Object.keys(l.values).forEach(function (k) { set[k] = known[k]; });
    changes.forEach(function (c) { set[c.key] = Number(c.to); });
    var chars = text.split('');
    Object.keys(set).forEach(function (k) {
      var at = l.values[k];
      if (at === undefined) return;
      var b = acrBytes(set[k]);
      for (var i = 0; i < 4; i++) chars[at + i] = b.charAt(i);
    });
    var out = chars.join('');
    if (name !== 'Custom') {
      // A preset also sets the resolution scale. The float 4 bytes after the preset name is Custom's, so it takes the preset's value, as in the game.
      var scale = known.ResolutionScale, scaleAt = l.preset.at + 4 + name.length + 1 + 4, was = acrFloat(text, scaleAt);
      if (!(scale > 0) || !(was >= 33 && was <= 200)) return text;   // not where it should be: change nothing
      var f = new DataView(new ArrayBuffer(4)); f.setFloat32(0, scale, true);
      out = out.slice(0, scaleAt) + String.fromCharCode(f.getUint8(0), f.getUint8(1), f.getUint8(2), f.getUint8(3)) + out.slice(scaleAt + 4);
      out = out.slice(0, l.preset.at) + acrStr('Custom') + out.slice(l.preset.at + 4 + name.length + 1);
      out = out.slice(0, l.sizeAt) + acrBytes(out.length - l.sizeAt - 4) + out.slice(l.sizeAt + 4);
    }
    return out;
  }

  // ---------- RaceRoom: UserData\graphics_options.xml ----------
  // One <name type="bool|int32|uint32|float32|...">value</name> per line. Section is always 'RaceRoom'. Booleans read as 1/0.
  function parseRaceRoomXml(text) {
    var o = {}, re = /<([A-Za-z0-9_]+)\s+type="([^"]+)">([^<]*)<\/\1>/g, m;
    while ((m = re.exec(text))) o[m[1]] = m[2] === 'bool' ? (m[3] === 'true' ? '1' : '0') : m[3];
    return { RaceRoom: o };
  }
  // Changes only the text inside the matching tag; every other byte stays as the game wrote it.
  function patchRaceRoomXml(text, changes) {
    var want = {};
    changes.forEach(function (c) { want[c.key] = c; });
    return text.replace(/(<)([A-Za-z0-9_]+)(\s+type=")([^"]+)(">)([^<]*)(<\/\2>)/g, function (all, a, name, b, type, c, old, z) {
      var ch = want[name];
      if (!ch) return all;
      var v = type === 'bool' ? (ch.to ? 'true' : 'false') : (/^float/.test(type) ? Number(ch.to).toFixed(8) : String(ch.to));
      return a + name + b + type + c + v + z;
    });
  }

  // ---------- Project Motor Racing: savegame1\settings.xml ----------
  // One <param name="Key" type="number" value="N"/> per setting. Section is always 'PMR'.
  function parsePmrXml(text) {
    var o = {}, re = /<param\s+name="([^"]+)"\s+type="[^"]*"\s+value="([^"]*)"\s*\/>/g, m;
    while ((m = re.exec(text))) o[m[1]] = m[2];
    return { PMR: o };
  }
  // Changes only the digits inside value="..." on the matching param line; every other byte stays as the game wrote it.
  function patchPmrXml(text, changes) {
    var want = {};
    changes.forEach(function (c) { want[c.key] = c; });
    return text.replace(/(<param\s+name=")([^"]+)("\s+type="[^"]*"\s+value=")([^"]*)("\s*\/>)/g, function (all, a, name, b, old, z) {
      return want[name] ? a + name + b + String(want[name].to) + z : all;
    });
  }

  // ---------- BeamNG.drive: settings.json (flat JSON, one "Key":value per line) ----------
  // table.words: { key: [level words] }. Word values are read as their index (0 = lowest) and written back as words.
  // table.defaults: BeamNG only saves values that differ from the default, so a missing key reads as the default.
  function parseBeamngJson(text, table) {
    var data = JSON.parse(text.replace(/^\uFEFF/, '')), o = {}, words = table.words || {};
    // only a real graphics settings file gets defaults filled in (never an empty or unrelated JSON file)
    if (data.GraphicMeshQuality !== undefined) Object.keys(table.defaults || {}).forEach(function (k) { if (data[k] === undefined) data[k] = table.defaults[k]; });
    // the game's old on/off switches win over the quality word beside them
    if (data.PostFXSSAOGeneralEnabled === false) data.PostFXSSAOGeneralQuality = 'Off';
    if (data.PostFXSSREnabled === false) data.PostFXSSRQuality = 'Off';
    Object.keys(data).forEach(function (k) {
      var v = data[k];
      if (v && typeof v === 'object') return;
      if (words[k]) { var i = words[k].indexOf(String(v)); o[k] = i >= 0 ? String(i) : 'unknown:' + v; return; }
      o[k] = v === true ? '1' : v === false ? '0' : String(v);
    });
    return { BeamNG: o };
  }
  // Changes only the value of matching top-level "Key":value lines; a key the file does not have yet is added as a new first line.
  // Changing a setting that belongs to the overall presets sets the preset to "Custom", as the game's menu does.
  function patchBeamngJson(text, changes, table) {
    var words = table.words || {}, bools = table.bools || [], want = {}, custom = false, seen = {};
    changes.forEach(function (c) { want[c.key] = c; if ((table.presetKeys || []).indexOf(c.key) >= 0) custom = true; });
    function value(c) {
      if (words[c.key]) return '"' + words[c.key][c.to] + '"';
      if (bools.indexOf(c.key) >= 0) return c.to ? 'true' : 'false';
      return String(c.to);
    }
    var out = text.split(/(\r?\n)/).map(function (line) {
      var m = line.match(/^( {2}|\t)"([^"\\]+)"(\s*:\s*)(.*?)(,?)\s*$/);   // top level only
      if (!m) return line;
      seen[m[2]] = true;
      if (custom && m[2] === 'GraphicOverallQuality') return m[1] + '"' + m[2] + '"' + m[3] + '"Custom"' + m[5];
      var c = want[m[2]];
      return c ? m[1] + '"' + m[2] + '"' + m[3] + value(c) + m[5] : line;
    }).join('');
    var add = Object.keys(want).filter(function (k) { return !seen[k]; }).map(function (k) { return '  "' + k + '":' + value(want[k]) + ','; });
    if (custom && !seen.GraphicOverallQuality) add.push('  "GraphicOverallQuality":"Custom",');
    if (add.length) {
      var nl = /\r\n/.test(text) ? '\r\n' : '\n';
      out = out.replace(/^(\uFEFF?\s*\{)[ \t]*\r?\n/, function (all, open) { return open + nl + add.join(nl) + nl; });
    }
    return out;
  }
  // ---------- Automobilista 2: graphicsconfigdx11.xml ----------
  // One <prop name="Key" key="value" /> line per setting inside the <data> element (the <class> list above it only declares types).
  // Section is always 'GraphicConfigData'. The Mode line is split into Width, Height and RefreshRate (Hz).
  function parseAms2Xml(text) {
    var out = { GraphicConfigData: {} }, o = out.GraphicConfigData, at = text.indexOf('<data');
    if (at < 0) return out;
    var re = /<prop\s+name="([^"]+)"([^>]*?)\/>/g, m;
    text = text.slice(at);
    while ((m = re.exec(text))) {
      var name = m[1], attrs = {}, a, are = /([A-Za-z_]+)="([^"]*)"/g;
      while ((a = are.exec(m[2]))) attrs[a[1].toLowerCase()] = a[2];
      if (name === 'Mode') {
        o.Width = attrs.width; o.Height = attrs.height;
        var n = parseFloat(attrs.refresh_num), d = parseFloat(attrs.refresh_dem);
        if (n > 0 && d > 0) o.RefreshRate = String(Math.round(n / d * 100) / 100);
      } else if (attrs[name.toLowerCase()] !== undefined) o[name] = attrs[name.toLowerCase()];
    }
    return out;
  }
  // Changes only the value inside the quotes of the matching attribute; every other byte of the file is left alone.
  function patchAms2Xml(text, changes) {
    var want = {};
    changes.forEach(function (c) { want[c.key] = c; });
    var at = text.indexOf('<data');
    if (at < 0) return text;
    var head = text.slice(0, at), body = text.slice(at);
    body = body.replace(/(<prop\s+name=")([^"]+)("\s+)([A-Za-z_]+)(=")([^"]*)(")/g, function (all, p1, name, p3, attr, p5, old, p7) {
      var c = want[name];
      if (!c || attr.toLowerCase() !== name.toLowerCase()) return all;
      var d = decimalsOf(old);
      return p1 + name + p3 + attr + p5 + (d ? Number(c.to).toFixed(d) : String(c.to)) + p7;
    });
    return head + body;
  }

  return { parseAcrSave: parseAcrSave, patchAcrSave: patchAcrSave, parseEvoProto: parseEvoProto,patchEvoProto: patchEvoProto, parseRaceRoomXml: parseRaceRoomXml, patchRaceRoomXml: patchRaceRoomXml, parsePmrXml: parsePmrXml, patchPmrXml: patchPmrXml, parseBeamngJson: parseBeamngJson, patchBeamngJson: patchBeamngJson, parseAccJson: parseLmuJson, patchAccJson: patchAccJson, parseAms2Xml: parseAms2Xml, patchAms2Xml: patchAms2Xml, parseCapture: parseCapture, summarise: summarise, timeline: timeline, stutterNotes: stutterNotes, parseIni: parseIni, diagnose: diagnose,
    recommend: recommend, patchIni: patchIni, patchIniUpsert: patchIniUpsert, snapshot: snapshot, assessRound: assessRound, GOALS: GOALS,
    parseLmuIni: parseLmuIni, patchLmuIni: patchLmuIni, parseLmuJson: parseLmuJson, patchLmuJson: patchLmuJson };
});
