/* App Analyser: the rules that decide what a test shows. No screen code here, so the tests can run it (test\app-analyser.js).
   Rule of thumb: a cost is only reported when it is bigger than the normal change from one run to the next, and never when
   the rounds do not compare. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TunerAppsCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var RUNS = 2;   // captures per round

  function finite(a) { return a.filter(function (x) { return typeof x === 'number' && isFinite(x); }); }
  function mean(a) { var f = finite(a); return f.length ? f.reduce(function (x, y) { return x + y; }, 0) / f.length : NaN; }
  function range(a) { var f = finite(a); return f.length > 1 ? Math.max.apply(null, f) - Math.min.apply(null, f) : 0; }
  function median(a) { var f = finite(a).sort(function (x, y) { return x - y; }); return f.length ? f[Math.floor((f.length - 1) / 2)] : NaN; }

  // PresentMon's "DisplayLatency": from the game finishing a frame to it appearing on screen. Not in the shared capture parser.
  function latencyOf(text) {
    var lines = String(text).split(/\r?\n/), head = (lines[0] || '').split(',').map(function (h) { return h.trim().toLowerCase().replace(/^﻿/, ''); });
    var i = head.indexOf('displaylatency');
    if (i < 0) return NaN;
    return median(lines.slice(1).map(function (l) { return parseFloat(l.split(',')[i]); }));
  }

  // One capture, boiled down to what the comparison needs (small enough to keep in storage).
  // m: core.summarise(cap); cap: core.parseCapture(...); usage: what the program recorded, or null.
  function runOf(cap, m, text, usage, limiter) {
    return {
      name: cap.name, seconds: Math.round(m.seconds), avg: m.avgFps, low1: m.low1, spm: m.spikesPerMin, latency: latencyOf(text),
      gpuLoad: m.gpuLoad, cpuWork: median(cap.cpuBusy), gpuWork: median(cap.gpuBusy), limiter: limiter || 'unknown',
      pcCpu: usage ? usage.pcCpu : NaN, apps: usage ? usage.apps : [], unlisted: usage ? usage.unlisted : [], card: usage ? usage.card : null
    };
  }

  // floor(base): the smallest difference worth reporting, whatever the runs say
  var METRICS = [
    { key: 'avg', name: 'Average FPS', better: 'high', floor: function (b) { return Math.max(2, b * 0.03); } },
    { key: 'low1', name: '1% low FPS', better: 'high', floor: function (b) { return Math.max(3, b * 0.06); } },
    { key: 'spm', name: 'Stutters a minute', better: 'low', floor: function () { return 1.5; } },
    { key: 'latency', name: 'Delay to screen', better: 'low', floor: function () { return 2; } },
    { key: 'pcCpu', name: 'Processor, whole PC', better: 'low', floor: function () { return 3; } },
    { key: 'gpuLoad', name: 'Graphics card', better: 'low', floor: function () { return 0.04; } }
  ];

  // rounds: { closed: [run], open: [run], again: [run] }. Returns null until closed and open are both complete.
  function compare(rounds) {
    var closed = rounds.closed || [], open = rounds.open || [], again = rounds.again || [];
    if (closed.length < RUNS || open.length < RUNS) return null;
    var confirmed = again.length >= RUNS, base = confirmed ? closed.concat(again) : closed;
    var pick = function (runs, k) { return runs.map(function (r) { return r[k] === null ? NaN : r[k]; }); };

    var metrics = METRICS.map(function (d) {
      var b = mean(pick(base, d.key)), o = mean(pick(open, d.key));
      var noise = Math.max(range(pick(closed, d.key)), range(pick(open, d.key)), confirmed ? range(pick(again, d.key)) : 0);
      var limit = Math.max(2 * noise, d.floor(b));
      var worse = d.better === 'high' ? b - o : o - b;    // positive: worse with the app open
      var state = !isFinite(b) || !isFinite(o) ? 'unknown' : worse > limit ? 'worse' : worse < -limit ? 'better' : 'same';
      return { key: d.key, name: d.name, closed: b, open: o, cost: worse, noise: noise, state: state };
    });
    var by = {};
    metrics.forEach(function (x) { by[x.key] = x; });

    var out = { confirmed: confirmed, metrics: metrics, verdict: 'none', headline: null, warnings: changesBetween(rounds),
      limiter: commonest(base.map(function (r) { return r.limiter; })), closedAvg: by.avg.closed, openAvg: by.avg.open };
    var noisiest = Math.max(range(pick(closed, 'avg')), range(pick(open, 'avg')), confirmed ? range(pick(again, 'avg')) : 0);

    if (confirmed) {
      var first = mean(pick(closed, 'avg')), second = mean(pick(again, 'avg'));
      var apart = Math.abs(first - second);
      if (apart > Math.max(3, Math.min(first, second) * 0.05, 2 * Math.max(range(pick(closed, 'avg')), range(pick(again, 'avg'))))) {
        out.verdict = 'notComparable'; out.firstAvg = first; out.secondAvg = second;
        return out;
      }
    }
    if (noisiest > by.avg.closed * 0.08) { out.verdict = 'noisy'; out.spread = noisiest; return out; }
    // the sim running much faster with the program open is not something a program does: something else changed
    if (by.avg.state === 'better' && -by.avg.cost > by.avg.closed * 0.08) { out.verdict = 'notComparable'; out.firstAvg = by.avg.closed; out.secondAvg = by.avg.open; return out; }

    var hit = ['avg', 'low1', 'spm', 'latency'].filter(function (k) { return by[k].state === 'worse'; });
    if (hit.length) { out.verdict = 'cost'; out.headline = { key: hit[0], amount: by[hit[0]].cost }; }
    return out;
  }

  function commonest(a) {
    var n = {}, best = 'unknown';
    a.forEach(function (x) { n[x] = (n[x] || 0) + 1; });
    Object.keys(n).forEach(function (k) { if (!n[best] || n[k] > n[best]) best = k; });
    return best;
  }

  // Things that differ between the rounds besides what was being tested. rounds.target: names of the tested programs.
  function changesBetween(rounds) {
    var target = rounds.target || [], out = [];
    var sets = ['closed', 'open', 'again'].map(function (k) { return rounds[k] || []; }).filter(function (r) { return r.length; });
    function seen(runs, list, test) {
      var names = {};
      runs.forEach(function (r) { (r[list] || []).forEach(function (x) { if (!test || test(x)) names[x.name] = true; }); });
      return names;
    }
    function differ(list, test, say) {
      var each = sets.map(function (s) { return seen(s, list, test); }), all = {};
      each.forEach(function (e) { Object.keys(e).forEach(function (k) { all[k] = true; }); });
      Object.keys(all).forEach(function (name) {
        if (target.indexOf(name) >= 0) return;
        if (!each.every(function (e) { return e[name]; })) out.push(say(name));
      });
    }
    differ('apps', null, function (n) { return n + ' was running in one round but not another.'; });
    differ('unlisted', function (u) { return u.gpu >= 3; }, function (n) { return n + ' used the graphics card in one round but not another.'; });
    function cardMean(runs, k) { return mean(runs.map(function (r) { return r.card ? r.card[k] : NaN; })); }
    var clocks = sets.map(function (s) { return cardMean(s, 'coreMHz'); }), temps = sets.map(function (s) { return cardMean(s, 'tempC'); });
    if (finite(clocks).length > 1 && range(clocks) > mean(clocks) * 0.05) out.push('Your graphics card ran at a different clock speed between rounds.');
    if (finite(temps).length > 1 && range(temps) > 8) out.push('Your graphics card was ' + Math.round(range(temps)) + ' degrees hotter in one round than another.');
    return out;
  }

  // Average of what each program used over every run it was seen in.
  function usageTable(runs) {
    var seen = {}, order = [];
    runs.forEach(function (r) {
      (r.apps || []).forEach(function (a) {
        if (!seen[a.name]) { seen[a.name] = { name: a.name, section: a.section, rows: [] }; order.push(a.name); }
        seen[a.name].rows.push(a);
      });
    });
    return order.map(function (n) {
      var s = seen[n], avg = function (k) { return mean(s.rows.map(function (x) { return x[k]; })); };
      return { name: s.name, section: s.section, cpu: avg('cpu'), memoryMB: avg('memoryMB'), gpu: avg('gpu'), vramMB: avg('vramMB') };
    });
  }

  // Why a capture cannot count for this step, or null when it can.
  function reject(test, step, run) {
    if (!run.apps || !isFinite(run.pcCpu)) return 'Dialed could not record what was running during that capture, so it was not counted.';
    var running = run.apps.map(function (a) { return a.name; });
    var up = test.target.filter(function (n) { return running.indexOf(n) >= 0; });
    if (step !== 'open' && up.length) return up.join(' and ') + (up.length > 1 ? ' were' : ' was') + ' still running, so that capture was not counted. Close ' + (up.length > 1 ? 'them' : 'it') + ' completely (check by the clock) and capture again.';
    if (step === 'open' && up.length < test.target.length) {
      var missing = test.target.filter(function (n) { return running.indexOf(n) < 0; });
      return missing.join(' and ') + (missing.length > 1 ? ' were' : ' was') + ' not running, so that capture was not counted. Open ' + (missing.length > 1 ? 'them' : 'it') + ' and capture again.';
    }
    var first = (test.closed || [])[0];
    if (first && Math.abs(first.seconds - run.seconds) > 10) return 'That capture was a different length from your first one, so it was not counted. Use the same capture length every time.';
    return null;
  }

  // Which round is being captured now: 'closed', 'open', 'again' or null (waiting on the report).
  function stepOf(test) {
    if ((test.closed || []).length < RUNS) return 'closed';
    if ((test.open || []).length < RUNS) return 'open';
    if (test.confirming && (test.again || []).length < RUNS) return 'again';
    return null;
  }

  return { RUNS: RUNS, runOf: runOf, compare: compare, usageTable: usageTable, reject: reject, stepOf: stepOf, latencyOf: latencyOf };
});
