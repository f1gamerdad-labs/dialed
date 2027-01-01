/* Share my result (optional). After a round, a player can send an anonymous summary of what they changed and what it did, so Dialed can one day
   say "PCs like yours gained about 12% from this". Nothing is sent without the player seeing the exact content and pressing Send.
   It goes to a Google Form set in APP_CONFIG.resultsUrl and APP_CONFIG.resultsField. With no URL configured, the button never appears.
   Never included by Dialed: names, file paths, capture file names or email. Only what the preview shows is sent. */
(function (root) {
  'use strict';

  // ---- the payload (pure, tested) ----
  function buildPayload(d) {
    var hw = d.hardware || {};
    function n(v, digits) { return isFinite(v) ? Math.round(v * Math.pow(10, digits || 0)) / Math.pow(10, digits || 0) : null; }
    var kept = d.kept || {};
    var out = {
      v: 2, app: d.appVersion || null, sim: d.simId, mode: d.mode || null, verdict: d.verdict,
      limiter: d.limiter || null, runs: d.runs || null,
      before: { low1: n(d.before.low1), avg: n(d.before.avgFps), stuttersPerMin: n(d.before.spikesPerMin, 1) },
      after: { low1: n(d.after.low1), avg: n(d.after.avgFps), stuttersPerMin: n(d.after.spikesPerMin, 1) },
      changes: (d.applied || []).slice(0, 12).map(function (c) {
        return { setting: String(c.key), from: String(c.fromLabel), to: String(c.toLabel), confidence: c.confidence || null, kept: kept[c.key] ? kept[c.key] === 'applied' : null };
      })
    };
    // 1.3.0: a "same" on 1% lows where the average or the stutters clearly improved (the app already calls that a help),
    // and a round whose starting numbers were far from where the round before it ended. Only sent when true.
    if (d.otherGain && d.verdict === 'same') out.otherGain = true;
    if (d.baselineShift) out.baselineShift = true;
    if (d.oldStart) out.oldStart = true;   // 1.3.1: the "before" numbers were over a week old or from an older Dialed version. Only sent when true.
    if (hw.cpu || hw.gpu || hw.ram || hw.screens) out.hardware = { cpu: hw.cpu || null, gpu: hw.gpu || null, ram: hw.ram || null, screens: hw.screens || null, refreshHz: hw.refreshHz || null };
    // VR rounds (mode 'VR'): the headset target, and the share of frames that missed the headset's rate, which is how a VR round is judged (core.missedSlots).
    // Headset-log rounds (one figure a second) are never shared, so a shared result is always single frames.
    var hs = d.before && d.before.headset;
    if (d.mode === 'VR' && hs) out.headset = { hz: n(hs.hz), half: !!hs.half, missedBefore: d.before.missed ? n(d.before.missed.share * 100, 1) : null,
      missedAfter: d.after && d.after.missed ? n(d.after.missed.share * 100, 1) : null };
    return out;
  }
  // plain-language lines for the preview window
  function cap(s) { s = String(s || ''); return s.charAt(0).toUpperCase() + s.slice(1); }
  // ctx (optional): { simName, names: { settingKey: 'Readable name' } }, so the preview reads like a person wrote it
  function describe(p, ctx) {
    ctx = ctx || {}; var names = ctx.names || {};
    var lines = ['Sim: ' + (ctx.simName || p.sim) + (p.mode ? ' (' + cap(p.mode) + ')' : ''), 'Result: ' + cap(p.verdict) + (p.otherGain ? ' on 1% lows, but the average or stutters improved' : '') + (p.baselineShift ? ' (starting numbers moved since the last round)' : '') + (p.oldStart ? ' (starting numbers were old)' : ''),
      '1% low FPS: ' + p.before.low1 + ' to ' + p.after.low1, 'Average FPS: ' + p.before.avg + ' to ' + p.after.avg, 'Stutters per minute: ' + p.before.stuttersPerMin + ' to ' + p.after.stuttersPerMin];
    if (p.limiter) lines.push('What limited your PC: ' + ({ gpu: 'graphics card', cpu: 'processor', cap: 'frame cap' }[p.limiter] || 'unknown'));
    if (p.headset) lines.push('Headset target: ' + (p.headset.hz ? (p.headset.half ? 'half of ' : '') + p.headset.hz + ' Hz' : 'not known') +
      (p.headset.missedBefore !== null && p.headset.missedAfter !== null ? ', frames missing it: ' + p.headset.missedBefore + '% to ' + p.headset.missedAfter + '%' : ''));
    p.changes.forEach(function (c) { lines.push('Changed ' + (names[c.setting] || c.setting) + ': ' + c.from + ' to ' + c.to + (c.confidence ? ' (' + c.confidence + ' confidence)' : '') + (c.kept === false ? ', not kept' : '')); });
    if (p.hardware) lines.push('Your PC: ' + [p.hardware.cpu, p.hardware.gpu, p.hardware.ram, p.hardware.screens ? p.hardware.screens + ' screen(s)' : null].filter(Boolean).join(', '));
    else lines.push('Your PC: not included (run the PC check first to include it)');
    return lines;
  }
  // ---- App Analyser tests (a separate kind of result; the "kind" field comes first so the two never mix) ----
  // Only a finished, trustworthy test can be shared: no measurable cost, or a cost the third round confirmed.
  function appsShareable(r) { return !!r && (r.verdict === 'none' || (r.verdict === 'cost' && !!r.confirmed)); }
  // d: { simId, appVersion, result (from compare), target: [names], usage (from usageTable), known: [names Dialed ships with], seconds, runs, hardware }
  // A program the player typed in themselves is never named: it could be private, or say something about them. Programs that were
  // running but not tested are left out altogether.
  function buildAppsPayload(d) {
    var r = d.result, hw = d.hardware || {}, by = {};
    function n(v, digits) { return typeof v === 'number' && isFinite(v) ? Math.round(v * Math.pow(10, digits || 0)) / Math.pow(10, digits || 0) : null; }
    r.metrics.forEach(function (m) { by[m.key] = m; });
    function side(k) {
      return { avg: n(by.avg[k], 1), low1: n(by.low1[k], 1), stuttersPerMin: n(by.spm[k], 1), latencyMs: n(by.latency[k], 1), pcCpu: n(by.pcCpu[k]), gpuBusy: n(by.gpuLoad[k] * 100) };
    }
    var worse = r.metrics.filter(function (m) { return m.state === 'worse'; }).map(function (m) { return m.key; });
    var tested = (d.target || []).slice(0, 30).map(function (name) {
      var u = (d.usage || []).filter(function (x) { return x.name === name; })[0] || {}, known = (d.known || []).indexOf(name) >= 0;
      return { app: known ? name : 'Added by player', section: u.section || null, cpu: n(u.cpu, 1), memoryMB: n(u.memoryMB), gpu: n(u.gpu, 1), vramMB: n(u.vramMB) };
    });
    var out = { kind: 'apps', v: 1, app: d.appVersion || null, sim: d.simId, verdict: r.verdict, confirmed: !!r.confirmed, limiter: r.limiter || null, runs: d.runs || null, seconds: d.seconds || null,
      closed: side('closed'), open: side('open'), worse: worse, tested: tested };
    if (r.warnings && r.warnings.length) out.otherChanges = r.warnings.length;   // how many other things changed during the test, never what
    if (hw.cpu || hw.gpu || hw.ram || hw.screens) out.hardware = { cpu: hw.cpu || null, gpu: hw.gpu || null, ram: hw.ram || null, screens: hw.screens || null, refreshHz: hw.refreshHz || null };
    return out;
  }
  function describeApps(p, ctx) {
    function v(x, unit) { return x === null ? 'not measured' : x + (unit || ''); }
    function row(name, k, unit) { return name + ': ' + v(p.closed[k], unit) + ' closed, ' + v(p.open[k], unit) + ' open'; }
    var lines = ['Sim: ' + ((ctx && ctx.simName) || p.sim), 'Result: ' + (p.verdict === 'cost' ? 'It has a cost (confirmed)' : 'No cost we can measure' + (p.confirmed ? ' (confirmed)' : '')),
      row('Average FPS', 'avg'), row('1% low FPS', 'low1'), row('Stutters per minute', 'stuttersPerMin'), row('Delay to screen', 'latencyMs', ' ms'), row('Processor busy, whole PC', 'pcCpu', '%'), row('Graphics card busy', 'gpuBusy', '%')];
    var NAMES = { avg: 'average FPS', low1: '1% low FPS', spm: 'stutters', latency: 'delay to screen', pcCpu: 'processor', gpuLoad: 'graphics card' };
    lines.push('Clearly worse with it open: ' + (p.worse.map(function (k) { return NAMES[k] || k; }).join(', ') || 'nothing'));
    p.tested.forEach(function (t) {
      lines.push('Tested ' + (t.app === 'Added by player' ? 'a program you added (its name is not sent)' : t.app) + (t.section ? ', ' + t.section.toLowerCase() : '') + ': processor ' + v(t.cpu, '%') + ', memory ' + v(t.memoryMB, ' MB') + ', graphics card ' + v(t.gpu, '%') + ', graphics memory ' + v(t.vramMB, ' MB'));
    });
    if (p.limiter) lines.push('What limited your PC: ' + ({ gpu: 'graphics card', cpu: 'processor', cap: 'frame cap' }[p.limiter] || 'unknown'));
    lines.push('Captures: ' + v(p.runs) + ' of ' + v(p.seconds, ' seconds'));
    if (p.otherChanges) lines.push('Other things that changed during the test: ' + p.otherChanges + ' (only the number is sent)');
    if (p.hardware) lines.push('Your PC: ' + [p.hardware.cpu, p.hardware.gpu, p.hardware.ram, p.hardware.screens ? p.hardware.screens + ' screen(s)' : null, p.hardware.refreshHz ? p.hardware.refreshHz + ' Hz' : null].filter(Boolean).join(', '));
    else lines.push('Your PC: not included (run the PC check first to include it)');
    return lines;
  }
  // only a Google Forms response address is ever posted to
  function validUrl(u) { return /^https:\/\/docs\.google\.com\/forms\/d\/e\/[A-Za-z0-9_-]+\/formResponse$/.test(String(u || '')); }
  var api = { buildPayload: buildPayload, describe: describe, validUrl: validUrl, appsShareable: appsShareable, buildAppsPayload: buildAppsPayload, describeApps: describeApps };
  // (automatic sending lives below with the window code, because it needs the page)
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }
  if (typeof document === 'undefined') return;

  // ---- window ----
  var $ = function (id) { return document.getElementById(id); }, pending = null, pendingKey = null;
  function cfg() { return root.APP_CONFIG || {}; }
  function enabled() { return validUrl(cfg().resultsUrl) && /^entry\.\d+$/.test(cfg().resultsField || ''); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  // Automatic sharing: off until the player turns it on, then one quiet send per finished round (never twice for the same round)
  var AUTO = 'dialed.autoShare', SENT = 'dialed.autoShared', silent = false;
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* just not remembered */ } }
  function autoOn() { return get(AUTO) === '1'; }
  function setAuto(on) { set(AUTO, on ? '1' : '0'); syncAuto(); }
  function sentKeys() { try { return JSON.parse(get(SENT) || '[]'); } catch (e) { return []; } }
  function auto(d) {
    var wv = root.chrome && root.chrome.webview, key = d.roundKey;
    if (!wv || !enabled() || !autoOn() || !key || sentKeys().indexOf(key) >= 0) return;
    var seen = sentKeys(); seen.push(key); set(SENT, JSON.stringify(seen.slice(-100)));   // marked first: a failed send is not retried in a loop
    var fields = {}; fields[cfg().resultsField] = JSON.stringify(buildPayload(d));
    silent = true; wv.postMessage({ type: 'postForm', url: cfg().resultsUrl, fields: fields });
  }
  var tog = null;
  function syncAuto() {
    if (tog) tog.textContent = autoOn() ? 'Stop sharing results automatically' : 'Share results automatically (anonymous)';
    if ($('commAuto')) $('commAuto').checked = autoOn();
  }
  // what differs between the two windows; the graphics wording is read from the page, so it is written in one place only
  var words = null;
  function dress(apps) {
    var title = $('commTitle'), intro = $('commIntro'), row = $('commAutoRow');
    if (!words) words = { title: title.textContent, intro: intro.innerHTML };
    title.textContent = apps ? 'Share my app test' : words.title;
    intro.innerHTML = apps ? 'This is exactly what would be sent. It is anonymous: no name, no file paths, no email. Only the programs you tested are listed, and a program you added yourself is never named. <b>The more tests people share, the better we can all see what sim racing apps really cost.</b>' : words.intro;
    row.hidden = apps; row.style.display = apps ? 'none' : 'block';   // app tests are only ever sent by pressing Send
  }
  function openApps(d) {
    if (!appsShareable(d.result)) return;
    dress(true); pending = buildAppsPayload(d); show(describeApps(pending, { simName: d.simName }), d.key);
  }
  function open(d) {
    dress(false); pending = buildPayload(d);
    var names = {}; (d.applied || []).forEach(function (c) { if (c.key && c.name) names[c.key] = c.name; });
    show(describe(pending, { simName: d.simName, names: names }), d.roundKey);
  }
  function show(lines, key) {
    pendingKey = key || null;
    $('commList').innerHTML = lines.map(function (l) { return '<li>' + esc(l) + '</li>'; }).join('');
    var already = pendingKey && sentKeys().indexOf(pendingKey) >= 0;
    $('commStatus').textContent = already ? 'You have already shared this result. Thank you!' : ''; $('commSend').disabled = !!already; $('community').hidden = false;
  }
  function close() { $('community').hidden = true; }
  function send() {
    var wv = root.chrome && root.chrome.webview;
    if (!wv) { $('commStatus').textContent = 'Sharing works in the Windows app.'; return; }
    $('commSend').disabled = true; $('commStatus').textContent = 'Sending...';
    var fields = {}; fields[cfg().resultsField] = JSON.stringify(pending);
    wv.postMessage({ type: 'postForm', url: cfg().resultsUrl, fields: fields });
  }
  function posted(m) {
    if (silent) { silent = false; return; }
    if (!$('commStatus')) return;
    $('commStatus').textContent = m.ok ? 'Sent. Thank you, this helps everyone get better advice.' : 'Could not send. Check your connection and try again.';
    $('commSend').disabled = !!m.ok;
    if (m.ok && pendingKey) { var seen = sentKeys(); if (seen.indexOf(pendingKey) < 0) { seen.push(pendingKey); set(SENT, JSON.stringify(seen.slice(-100))); } }
  }
  if ($('community')) {
    $('commClose').addEventListener('click', close); $('commClose2').addEventListener('click', close); $('commSend').addEventListener('click', send);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('community').hidden) close(); });
  }
  if ($('commAuto')) $('commAuto').addEventListener('change', function () { setAuto($('commAuto').checked); });
  tog = document.querySelector('[data-autoshare]');
  if (tog && enabled()) { tog.hidden = false; tog.addEventListener('click', function () { setAuto(!autoOn()); }); }
  syncAuto();
  root.TunerCommunity = { enabled: enabled, open: open, openApps: openApps, appsShareable: appsShareable, posted: posted, autoOn: autoOn, auto: auto, setAuto: setAuto };
})(typeof self !== 'undefined' ? self : this);
