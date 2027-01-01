/* App Analyser screens. Needs the Windows app (it spots programs and records what they use); hidden in a browser and with
   an older program. The decisions live in app-analyser-core.js. bridge.js calls ready() on hello, running() with each
   scan, take() with each finished capture. */
(function () {
  'use strict';
  var A = window.TunerAppsCore, core = window.TunerCore, app = window.TunerApp;
  var $ = function (id) { return document.getElementById(id); };
  var KEY = 'dialed.appTest', CUSTOM = 'dialed.appCustom', PAST = 'dialed.appResults';
  var send = null, running = [], hotkey = 'Ctrl+Shift+F11';
  var test = read(KEY, null), custom = read(CUSTOM, []), past = read(PAST, []);
  var note = null;        // { kind: 'good' | 'bad', text } about the last capture or the last click
  var recording = null;   // what a capture is doing right now
  var picked = null;      // the choice on the start screen
  var opened = {};        // which "more" panels the player has open, kept across redraws

  function read(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v === null ? d : v; } catch (e) { return d; } }
  function write(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* kept in memory */ } }
  function save() { write(KEY, test); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function defs() { return window.TUNER_APP_LIST.concat(custom.map(function (c) { return { section: c.section, name: c.name, match: [c.name], added: true }; })); }
  function isUp(n) { return running.indexOf(n) >= 0; }
  function simOf(id) { return window.TunerSims.SIMS[id]; }
  function simName(id) { var s = simOf(id); return s ? s.short : id; }
  function length() { return parseInt(($('lenSelect') || {}).value, 10) || 60; }
  function names(a) { return a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]; }
  function simRunning(id) { var h = window.TunerHost; return !!(h && h.running && h.running[id]); }
  var SECTIONS = ['Overlays', 'Other apps', 'Coaching software'];
  var KIND = { 'Overlays': 'Overlay', 'Other apps': 'App', 'Coaching software': 'Coaching software' };
  function visible() { return !$('view-apps').hidden; }

  // the program only records usage while a test is under way
  function watch() { if (send) send({ type: 'setAppWatch', apps: test && A.stepOf(test) ? defs() : null }); }
  function scan() { if (send && (visible() || (test && A.stepOf(test)))) send({ type: 'appScan', apps: defs() }); }

  // ---------- choosing what to test ----------
  function testableUp() { return defs().filter(function (d) { return !d.keep && isUp(d.name); }); }
  function choices() {
    var up = testableUp().sort(function (a, b) { return SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section); });
    var overlays = up.filter(function (d) { return d.section === 'Overlays'; });
    var out = up.map(function (d) { return { value: 'app:' + d.name, title: d.name, sub: KIND[d.section], names: [d.name] }; });
    if (overlays.length > 1) out.push({ value: 'overlays', title: 'All my overlays', sub: overlays.length + ' together', names: overlays.map(function (d) { return d.name; }) });
    if (up.length > 1) out.push({ value: 'all', title: 'Everything running', sub: up.length + ' programs together', names: up.map(function (d) { return d.name; }) });
    return out;
  }
  function start() {
    var c = choices().filter(function (x) { return x.value === picked; })[0];
    if (!c) return;
    test = { id: String(Date.now()), sim: app.state.sim.id, label: c.title, target: c.names, closed: [], open: [], again: [], confirming: false };
    note = null; save(); watch(); render(); top();
  }
  function stop() {
    var runs = test ? test.closed.length + test.open.length + (test.again || []).length : 0;
    if (test && A.stepOf(test) && runs && !window.confirm('Stop this test? The ' + runs + (runs === 1 ? ' capture' : ' captures') + ' taken for it will be forgotten.')) return;
    test = null; note = null; save(); watch(); render(); top();
  }
  function top() { var m = $('main'); if (m) m.scrollTop = 0; }

  // ---------- captures ----------
  // True when this capture belongs to the running test (the Graphics setup screen then leaves it alone).
  function wants(simId) { return !!(test && A.stepOf(test) && test.sim === simId); }
  function take(m) {
    if (!wants(m.sim)) return false;
    var step = A.stepOf(test), run, why;
    recording = null;
    try {
      var cap = core.parseCapture(m.text, m.name), sum = core.summarise([cap]);
      run = A.runOf(cap, sum, m.text, m.apps, limiterOf(sum));
      why = A.reject(test, step, run);
    } catch (e) { why = e.message; }
    if (why) note = { kind: 'bad', text: why };
    else {
      test[step].push(run);
      note = { kind: 'good', text: 'Capture saved: ' + Math.round(run.avg) + ' FPS average.' };
    }
    save(); watch(); render();
    window.TunerUI.show('apps');
    return true;
  }
  function limiterOf(sum) {
    try {
      var sim = simOf(test.sim), ini = app.state.sim === sim && app.state.ini ? app.state.ini : {};
      return core.diagnose(sum, ini, { goal: 'balanced', capInfo: sim.capInfo }).limiter;
    } catch (e) { return 'unknown'; }
  }

  // ---------- pieces ----------
  function more(id, title, body) {
    return '<details class="aa-more" data-more="' + id + '"' + (opened[id] ? ' open' : '') + '><summary>' + title + '</summary><div>' + body + '</div></details>';
  }
  function howItWorks() {
    var steps = [['Pick what to test', 'An overlay, an app, or everything at once.'],
      ['Race it closed, then open', 'Two captures each way, in the same live race.'],
      ['Get a straight answer', 'What it costs in frame rate, or that we cannot measure a cost.']];
    return '<ol class="aa-how">' + steps.map(function (s, i) { return '<li><i>' + (i + 1) + '</i><b>' + s[0] + '</b><span>' + s[1] + '</span></li>'; }).join('') + '</ol>';
  }
  function runningCard() {
    var cols = SECTIONS.map(function (sec) {
      var up = defs().filter(function (d) { return d.section === sec && isUp(d.name); });
      return '<div class="aa-col"><h4>' + sec + '</h4>' + (up.length ? up.map(function (d) {
        return '<div class="aa-app">' + esc(d.name) + (d.keep ? '<small class="quiet" title="' + esc(d.why || 'Part of Windows, your graphics driver or your game store, so it is not something to close for a test') + '">Stays on</small>' : '<small>Running</small>') + '</div>';
      }).join('') : '<p class="aa-none">Nothing running</p>') + '</div>';
    }).join('');
    var looked = SECTIONS.map(function (sec) {
      var rest = defs().filter(function (d) { return d.section === sec && !isUp(d.name) && !d.unverified && !d.added; });
      return rest.length ? '<p><b>' + sec + ':</b> ' + rest.map(function (d) { return esc(d.name); }).join(', ') + '</p>' : '';
    }).join('');
    var add = '<p>Open Windows Task Manager (<b>Ctrl+Shift+Esc</b>), go to <b>Details</b>, and type the program\'s name here without <b>.exe</b>. For <b>MyOverlay.exe</b>, type <b>MyOverlay</b>.</p>' +
      '<div class="row"><div class="field"><label for="aaName">Program name</label><input id="aaName" type="text" maxlength="60" autocomplete="off" placeholder="MyOverlay"></div>' +
      '<div class="field"><label for="aaSection">Kind</label><select id="aaSection">' + SECTIONS.map(function (s) { return '<option>' + s + '</option>'; }).join('') + '</select></div>' +
      '<div class="field"><button class="ghost" data-aa="add">Add program</button></div></div>' +
      (custom.length ? '<p>Added by you: ' + custom.map(function (c, i) { return '<span class="aa-chip">' + esc(c.name) + (isUp(c.name) ? ' (running)' : ' (not running)') + ' <button data-aa="remove" data-i="' + i + '" aria-label="Remove ' + esc(c.name) + '">&#10005;</button></span>'; }).join('') + '</p>' : '');
    return '<div class="card"><p class="eyebrow">Running on this PC now</p><div class="aa3">' + cols + '</div>' +
      '<p class="hint">This updates by itself. Dialed only watches: it never closes or changes another program.</p>' +
      (note ? '<p class="aa-msg is-' + note.kind + '" role="status">' + esc(note.text) + '</p>' : '') +
      more('add', 'My program is not listed', add) + more('looked', 'Which programs does Dialed look for?', looked) + '</div>';
  }
  // ---------- capture settings ----------
  // The same settings as on Graphics setup. Each control here sets the one there and lets it do the saving.
  var SETTINGS = [['lenSelect', 'Capture length'], ['countSelect', 'Countdown', 'countField'], ['cueSelect', 'Countdown sound', 'cueField']];
  var keyNote = null;   // what happened to the last hotkey the player tried
  function settingsCard() {
    var taken = test && (test.closed || []).length > 0;   // every capture in one test has to be the same length
    var fields = SETTINGS.map(function (f) {
      var from = $(f[0]);
      if (!from || (f[2] && $(f[2]).hidden)) return '';   // an older program, or no voice clips
      var locked = f[0] === 'lenSelect' && taken;
      return '<div class="field"><label for="aa-' + f[0] + '">' + f[1] + '</label><select id="aa-' + f[0] + '" data-set="' + f[0] + '"' + (locked ? ' disabled' : '') + '>' +
        Array.prototype.map.call(from.options, function (o) { return '<option value="' + esc(o.value) + '"' + (o.value === from.value ? ' selected' : '') + '>' + esc(o.textContent) + '</option>'; }).join('') + '</select></div>';
    }).join('');
    return '<div class="card"><p class="eyebrow">Capture settings</p><div class="row">' +
      '<div class="field"><label for="aa-hotkey">Capture hotkey</label><input id="aa-hotkey" data-set="hotkeyBox" readonly value="' + esc(hotkey) + '" placeholder="Click, then press keys"></div>' + fields + '</div>' +
      (keyNote ? '<p class="aa-msg is-' + keyNote.kind + '" role="status">' + esc(keyNote.text) + '</p>' : '') +
      '<p class="hint">Click the hotkey box and press new keys to change it. These are the same settings as on Graphics setup.' +
      (taken ? ' The capture length is locked until this test ends, so every capture matches.' : '') + '</p></div>';
  }
  // true while the player has one of those controls open, so a background redraw does not snatch it away
  function editing() { var a = document.activeElement; return !!(a && a.getAttribute && a.getAttribute('data-set')); }
  function minutes() { return { 60: 10, 120: 15, 150: 20 }[length()] || 10; }

  function chooseCard() {
    var c = choices();
    if (!c.length) return '<div class="card"><p class="eyebrow">What do you want to test?</p><p class="aa-do">Open the overlay or app you want to test.</p>' +
      '<p class="hint">It appears here a few seconds after it starts. Not there? Use "My program is not listed" above.</p></div>';
    if (!c.some(function (x) { return x.value === picked; })) picked = c[0].value;
    var sim = app.state.sim;
    return '<div class="card"><p class="eyebrow">What do you want to test?</p><div class="aa-picks" role="radiogroup" aria-label="What to test">' +
      c.map(function (x) {
        return '<label class="aa-pick' + (x.value === picked ? ' on' : '') + '"><input type="radio" name="aaTarget" value="' + esc(x.value) + '"' + (x.value === picked ? ' checked' : '') + '><b>' + esc(x.title) + '</b><span>' + esc(x.sub) + '</span></label>';
      }).join('') + '</div>' +
      '<div class="aa-need"><p><b>You will need</b></p><ul class="notes"><li><b>' + esc(sim.name) + '</b> (to test another sim, pick it on the left)</li>' +
      '<li>A <b>live single-player race against AI</b> that you can restart. Not a replay: some programs do nothing during one.</li>' +
      '<li><b>4 captures of ' + length() + ' seconds</b>, about ' + minutes() + ' minutes in all</li></ul></div>' +
      '<button class="btn" data-aa="start">Start cost test</button></div>';
  }
  function pastCard() {
    if (!past.length) return '';
    return '<div class="card"><p class="eyebrow">Your earlier results</p><div class="scroll"><table><tr><th>Tested</th><th>Result</th><th>Sim</th><th>Date</th></tr>' +
      past.slice(0, 8).map(function (p) {
        return '<tr><td>' + esc(p.label) + '</td><td>' + esc(p.text) + '</td><td>' + esc(simName(p.sim)) + '</td><td>' + esc(new Date(p.at).toLocaleDateString()) + '</td></tr>';
      }).join('') + '</table></div><p style="margin:12px 0 0"><button class="ghost" data-aa="clear">Clear these results</button></p></div>';
  }
  var WORDS = '<dl class="aa-words">' +
    '<dt>Average FPS</dt><dd>Frames drawn each second, on average. Higher is better.</dd>' +
    '<dt>1% low FPS</dt><dd>Your frame rate in the slowest moments, which is what you feel as hesitation. Higher is better.</dd>' +
    '<dt>Stutters a minute</dt><dd>Sudden single frames that take far longer than the rest. Fewer is better.</dd>' +
    '<dt>Delay to screen</dt><dd>How long a finished frame takes to appear on your monitor, in thousandths of a second. Lower is better.</dd>' +
    '<dt>Processor busy</dt><dd>How hard your whole PC\'s processor was working.</dd>' +
    '<dt>Graphics card busy</dt><dd>How much of each frame your graphics card spent working. Near 100% means it is full.</dd>' +
    '<dt>No real change</dt><dd>Any difference was smaller than the normal change from one run to the next, so it would not be honest to call it a cost.</dd></dl>';

  function startScreen() {
    return howItWorks() + runningCard() + chooseCard() + settingsCard() + pastCard() + '<div class="card">' + more('words', 'What do the numbers mean?', WORDS) + '</div>';
  }

  function runDots(done, current) {
    var out = '';
    for (var i = 0; i < A.RUNS; i++) out += '<i class="' + (i < done ? 'd' : i === done && current ? 'c' : '') + '">' + (i < done ? '&#10003;' : i === done && current ? 'Next' : 'To do') + '</i>';
    return '<div class="aa-runs">' + out + '</div>';
  }
  function banner() {
    if (recording) return '<p class="aa-msg rec" id="aaRec" role="status">' + esc(recording) + '</p>';
    return '<p class="aa-msg rec" id="aaRec" role="status" hidden></p>' + (note ? '<p class="aa-msg is-' + note.kind + '" role="status">' + (note.kind === 'bad' ? '<b>Not counted.</b> ' : '') + esc(note.text) + '</p>' : '');
  }
  function testingScreen(step) {
    var open = step === 'open', what = esc(names(test.target)), many = test.target.length > 1;
    function box(key, title, sub, optional) {
      var n = (test[key] || []).length, now = key === step, off = optional && !test.confirming;
      return '<div class="aa-step' + (now ? ' now' : '') + (off ? ' off' : '') + '"><b>' + title + '</b><span>' + (n >= A.RUNS ? 'Done' : now ? sub : off ? 'Optional. Offered only if there is a cost.' : 'Later') + '</span>' + runDots(n, now) + '</div>';
    }
    var done = test.closed.length + test.open.length + (test.again || []).length;
    var total = A.RUNS * (test.confirming ? 3 : 2);
    var ready = test.target.every(function (n) { return isUp(n) === open; });
    var states = test.target.map(function (n) {
      var good = isUp(n) === open;
      return '<li class="' + (good ? '' : 'no') + '">' + esc(n) + (isUp(n) ? ' is running' : ' is closed') + '</li>';
    }).join('');
    function item(ok, title, detail) { return '<li' + (ok === null ? '' : ' class="' + (ok ? 'ok' : 'no') + '"') + '><b>' + title + '</b><span>' + detail + '</span></li>'; }
    var list = item(ready, (open ? 'Open ' : 'Close ') + what + (open ? '' : ' completely'),
        '<ul class="aa-checks">' + states + '</ul>' + (open ? 'Set your widgets up as you normally race.' : 'Closing the window may not be enough: check the small icons by the clock.')) +
      item(simRunning(test.sim), 'Be in a live race in ' + esc(simName(test.sim)), simRunning(test.sim) ? 'The sim is running.' : 'The sim is not running yet.') +
      item(null, 'Restart the race', 'Every capture should start from the same place with the same cars around you.') +
      item(null, 'Press <kbd>' + esc(hotkey) + '</kbd> on the grid', 'Drive for ' + length() + ' seconds, until you hear the end sound. Dialed records by itself, so stay in the sim.');
    var wrongSim = app.state.sim.id !== test.sim ? '<p class="aa-msg is-bad">You have ' + esc(app.state.sim.short) + ' selected, but this test is for ' + esc(simName(test.sim)) + '.</p>' : '';
    return '<div class="card"><p class="eyebrow">Your progress: ' + done + ' of ' + total + ' captures</p><div class="aa3">' +
      box('closed', '1. Closed', 'Capture ' + (test.closed.length + 1) + ' of ' + A.RUNS) + box('open', '2. Open', 'Capture ' + (test.open.length + 1) + ' of ' + A.RUNS) +
      box('again', 'Closed again', 'Capture ' + ((test.again || []).length + 1) + ' of ' + A.RUNS, true) + '</div></div>' + banner() + wrongSim +
      '<div class="card"><p class="eyebrow">Do this now</p><p class="aa-do">' + (open ? 'Now with ' + what + ' open' : step === 'again' ? 'Close ' + what + ' again to confirm' : 'First, with ' + what + ' closed') + '</p>' +
      '<ol class="aa-todo">' + list + '</ol>' +
      '<p class="hint">Until the test is finished, leave your other programs and graphics settings exactly as they are.' + (many ? ' All ' + test.target.length + ' programs are closed and opened together.' : '') + '</p>' +
      '<p style="margin:14px 0 0"><button class="ghost" data-aa="stop">Stop this test</button></p></div>' + settingsCard() +
      '<div class="card">' + more('words', 'What do the numbers mean?', WORDS) + '</div>';
  }

  // ---------- the report ----------
  var fps = function (v) { return isFinite(v) ? Math.round(v) : '-'; };
  function shown(m, v) {
    if (!isFinite(v)) return '-';
    return m.key === 'spm' ? v.toFixed(1) : m.key === 'latency' ? Math.round(v) + ' ms' : m.key === 'pcCpu' ? Math.round(v) + '%' : m.key === 'gpuLoad' ? Math.round(v * 100) + '%' : String(Math.round(v));
  }
  var ROW = {
    avg: ['Average FPS', 'Higher is better'], low1: ['1% low FPS', 'Your slowest moments'], spm: ['Stutters a minute', 'Fewer is better'],
    latency: ['Delay to screen', 'Lower is better'], pcCpu: ['Processor busy', 'Whole PC'], gpuLoad: ['Graphics card busy', 'Near 100% is full']
  };
  function costText(m) {
    if (m.state === 'unknown') return '<span class="aa-small">Not measured</span>';
    if (m.state === 'same') return '<span class="aa-small">No real change</span>';
    var a = Math.abs(m.cost), worse = m.state === 'worse';
    var t = m.key === 'avg' || m.key === 'low1' ? Math.round(a) + ' FPS ' + (worse ? 'lower' : 'higher') :
      m.key === 'spm' ? a.toFixed(1) + (worse ? ' more' : ' fewer') : m.key === 'latency' ? Math.round(a) + ' ms ' + (worse ? 'longer' : 'shorter') :
      Math.round(m.key === 'gpuLoad' ? a * 100 : a) + ' points ' + ((m.cost > 0) === worse ? 'busier' : 'less busy');
    return '<span class="' + (worse ? 'bad' : 'good') + '">' + t + '</span>';
  }
  // one line for the answer, used on the report and in the list of earlier results
  function short(r) {
    if (r.verdict === 'notComparable') return 'Rounds did not compare';
    if (r.verdict === 'noisy') return 'Runs differed too much';
    if (r.verdict === 'none') return 'No cost we can measure';
    var h = r.headline, a = h.amount;
    return (h.key === 'avg' ? 'About ' + Math.max(1, Math.round(a)) + ' FPS' : h.key === 'low1' ? 'About ' + Math.round(a) + ' FPS off the 1% lows' :
      h.key === 'spm' ? 'About ' + a.toFixed(1) + ' more stutters a minute' : 'About ' + Math.round(a) + ' ms more delay') + (r.confirmed ? ' (confirmed)' : ' (not confirmed)');
  }
  function remember(r) {
    var entry = { id: test.id, at: Date.now(), sim: test.sim, label: test.label, text: short(r) };
    var old = past.filter(function (p) { return p.id === entry.id; })[0];
    if (old && old.text === entry.text) return;
    past = [entry].concat(past.filter(function (p) { return p.id !== entry.id; })).slice(0, 20);
    write(PAST, past);
  }
  function headline(r) {
    var h = r.headline, a = h.amount, who = esc(test.label);
    if (h.key === 'avg') return who + ' costs you <em>about ' + Math.max(1, Math.round(a)) + ' FPS</em>';
    if (h.key === 'low1') return who + ' costs your 1% lows <em>about ' + Math.round(a) + ' FPS</em>';
    if (h.key === 'spm') return who + ' adds <em>about ' + a.toFixed(1) + ' stutters a minute</em>';
    return who + ' adds <em>about ' + Math.round(a) + ' ms of delay</em>';
  }
  var LIMIT = {
    cpu: 'Your processor was the part holding your frame rate back.',
    gpu: 'Your graphics card was nearly full, which can hide a cost to your processor.',
    cap: 'You were holding your frame rate limit, which can hide a cost.', unknown: ''
  };
  var BADGE = { cost: ['cost', 'It has a cost'], none: ['good', 'Good news'], noisy: ['grey', 'No answer'], notComparable: ['grey', 'No answer'] };

  function answer(r) {
    var warn = r.warnings.length ? '<div class="aa-warn"><b>Something else changed during the test, so treat this with care:</b><ul class="notes">' +
      r.warnings.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('') + '</ul></div>' : '';
    var html = '<span class="aa-badge is-' + BADGE[r.verdict][0] + '">' + BADGE[r.verdict][1] + '</span>';
    var done = '<button class="btn" data-aa="stop">Test something else</button>';
    if (r.verdict === 'notComparable') return html + '<p class="aa-verdict">These rounds do not compare</p><p>' + (r.confirmed ? 'Your two closed rounds are' : 'Your rounds are') + ' a long way apart (' +
      fps(r.firstAvg) + ' and ' + fps(r.secondAvg) + ' FPS), so something other than ' + esc(test.label) + ' changed. Dialed will not guess a cost from that.</p>' +
      '<p class="hint">Check the race, camera view and number of cars were the same, then run it again.</p>' + warn + '<p class="aa-actions">' + done + '</p>';
    if (r.verdict === 'noisy') return html + '<p class="aa-verdict">Your runs differ too much</p><p>Two captures of the same thing were ' + Math.round(r.spread) + ' FPS apart, which is too much to find a cost.</p>' +
      '<p class="hint">Restart the race before each capture and drive it the same way.</p>' + warn + '<p class="aa-actions">' + done + '</p>';
    var cost = r.verdict === 'cost';
    html += '<p class="aa-verdict">' + (cost ? headline(r) : 'No cost we can measure') + '</p>' +
      '<p class="aa-big">' + fps(r.closedAvg) + ' FPS <small>closed</small> <span>&rarr;</span> ' + fps(r.openAvg) + ' FPS <small>open</small></p>' +
      '<p style="margin:0 0 6px">' + (cost ? '' : 'Any difference was smaller than the normal change from one run to the next. ') + (LIMIT[r.limiter] || '') + '</p>';
    if (r.confirmed) html += '<p class="hint">Confirmed: your two closed rounds matched. This result is for this sim, track and car.</p>';
    else if (cost) html += '<p class="aa-msg is-bad"><b>Not yet confirmed.</b> Something else on your PC could have changed between the two rounds. Two more captures with it closed rule that out.</p>';
    else html += '<p class="hint">This result is for this sim, track and car.</p>';
    return html + warn + '<p class="aa-actions">' + (cost && !r.confirmed ? '<button class="btn" data-aa="confirm">Confirm this result</button> <button class="ghost" data-aa="stop">Test something else</button>' : done + shareButton(r)) +
      ' <span class="hint">This result is kept on the start screen.</span></p>';
  }

  function costCard(r) {
    return '<div class="card"><p class="eyebrow">What changed in the sim</p><div class="scroll"><table class="aa-cost"><tr><th></th><th class="n">Closed</th><th class="n">Open</th><th class="n">Difference</th></tr>' +
      r.metrics.map(function (m) {
        return '<tr class="' + (m.state === 'worse' ? 'hit' : '') + '"><td><b>' + ROW[m.key][0] + '</b><span>' + ROW[m.key][1] + '</span></td><td class="n">' + shown(m, m.closed) + '</td><td class="n">' + shown(m, m.open) + '</td><td class="n">' + costText(m) + '</td></tr>';
      }).join('') + '</table></div>' + more('words', 'What do these mean?', WORDS) + '</div>';
  }
  function usageCard(r) {
    var rows = A.usageTable(test.closed.concat(test.open, test.again || []));
    if (!rows.length) return '';
    var one = test.target.length === 1;
    var body = SECTIONS.map(function (sec) {
      var list = rows.filter(function (x) { return x.section === sec; }).sort(function (a, b) { return b.memoryMB - a.memoryMB; });
      if (!list.length) return '';
      return '<tr class="group"><td colspan="6">' + sec + '</td></tr>' + list.map(function (x) {
        var tested = test.target.indexOf(x.name) >= 0;
        var cost = !tested ? '<span class="aa-small">Not tested</span>' : !one ? 'Tested as a group' : r.verdict === 'cost' && r.headline.key === 'avg' ? '<span class="bad">' + Math.round(r.headline.amount) + ' FPS</span>' :
          r.verdict === 'cost' ? 'See above' : r.verdict === 'none' ? 'None measured' : '-';
        return '<tr class="' + (tested ? 'tested' : '') + '"><td>' + esc(x.name) + '</td><td class="n">' + x.cpu.toFixed(1) + '%</td><td class="n">' + Math.round(x.memoryMB).toLocaleString() + ' MB</td><td class="n">' + x.gpu.toFixed(1) +
          '%</td><td class="n">' + Math.round(x.vramMB).toLocaleString() + ' MB</td><td class="n">' + cost + '</td></tr>';
      }).join('');
    }).join('');
    return '<div class="card"><p class="eyebrow">What each program was using</p><p class="hint" style="margin:0 0 10px">Averages over your captures. Using memory or processor is not the same as costing frame rate: only a cost test shows that.</p>' +
      '<div class="scroll"><table><tr><th>Program</th><th class="n">Processor</th><th class="n">Memory</th><th class="n">Graphics card</th><th class="n">Graphics memory</th><th class="n">FPS cost</th></tr>' + body + '</table></div></div>';
  }
  // Optional and anonymous, beside "Test something else" because that button forgets the test. An unconfirmed cost is not offered: the third round has to agree first.
  function shareButton(r) {
    var C = window.TunerCommunity;
    return C && C.enabled() && C.appsShareable(r) ? ' <button class="ghost" data-aa="share">Share my app test (optional)</button>' : '';
  }
  function shareTest() {
    var r = A.compare(test), all = test.closed.concat(test.open, test.again || []), pc = window.TunerPc;
    window.TunerCommunity.openApps({ simId: test.sim, simName: (simOf(test.sim) || {}).name, appVersion: window.TunerHost && window.TunerHost.contentVersion, result: r, target: test.target,
      usage: A.usageTable(all), known: window.TUNER_APP_LIST.map(function (d) { return d.name; }), seconds: all[0].seconds, runs: all.length, key: 'apps:' + test.id + (r.confirmed ? ':confirmed' : ''),
      hardware: pc && pc.hardware ? pc.hardware() : null });
  }
  function tipsCard(r) {
    var tips = [];
    var overlay = test.target.some(function (n) { return defs().some(function (d) { return d.name === n && d.section === 'Overlays'; }); });
    if (r.verdict === 'cost') {
      if (test.target.length > 1) tips.push('To find which program it is, test them one at a time.');
      if (overlay) tips.push('Try fewer widgets, or a slower update rate if your overlay has one, then test again.');
      tips.push('Whether it is worth it is your call. A small cost can be a fair price for something you use.');
    } else {
      tips.push('You can keep using ' + esc(names(test.target)) + ': closing it would not make this race measurably faster.');
      if (r.limiter === 'gpu' || r.limiter === 'cap') tips.push('For a sterner test, try a heavier race, such as a bigger field.');
    }
    return '<div class="card"><p class="eyebrow">What to do with this</p><ul class="notes">' + tips.map(function (t) { return '<li>' + t + '</li>'; }).join('') + '</ul></div>';
  }
  function reportScreen() {
    var r = A.compare(test), real = r.verdict === 'cost' || r.verdict === 'none';
    remember(r);
    return '<div class="card aa-answer is-' + BADGE[r.verdict][0] + '"><p class="eyebrow">The answer</p>' + answer(r) + '</div>' + (real ? costCard(r) + tipsCard(r) : '') + usageCard(r);
  }

  // ---------- drawing ----------
  function chip() {
    if (!window.TunerUI || (window.TunerHost && window.TunerHost.phase)) return;
    var step = test ? A.stepOf(test) : null;
    if (!test) window.TunerUI.setState('', app.state.sim.short, 'Ready to test an app');
    else if (step) window.TunerUI.setState('wait', 'Test under way', (step === 'open' ? 'Next: with it open' : 'Next: with it closed') + ', ' + simName(test.sim));
    else window.TunerUI.setState('ready', 'Result ready', test.label);
  }
  function render() {
    var step = test ? A.stepOf(test) : null;
    // the notice on Graphics setup, so nobody wonders where a capture went
    var notice = $('aaNotice');
    notice.hidden = !step;
    if (step) notice.innerHTML = '<b>An App Analyser test is under way.</b> ' + esc(simName(test.sim)) + ' captures go to that test, not here. Stop the test in App Analyser to use captures for graphics again.';
    var typing = document.activeElement && (document.activeElement.id === 'aaName' || document.activeElement.id === 'aaSection');
    if (typing && !test) return;   // do not rebuild a box the player is using
    $('aaLead').textContent = test ? 'Cost test: ' + test.label + ', in ' + simName(test.sim) + '.' : 'What are your apps costing you? Find out on your own PC, in your own sim.';
    $('aaBody').innerHTML = !test ? startScreen() : step ? testingScreen(step) : reportScreen();
    var at = !test ? 0 : step === 'closed' ? 1 : step === 'open' ? 2 : step === 'again' ? 4 : 3;
    Array.prototype.forEach.call(document.querySelectorAll('#aaSteps a'), function (a, i) { a.classList.toggle('done', i < at); a.classList.toggle('now', i === at); });
    if (visible()) chip();
  }

  $('view-apps').addEventListener('click', function (e) {
    var b = e.target.closest('[data-aa]'); if (!b) return;
    e.preventDefault();
    var act = b.getAttribute('data-aa');
    if (act === 'start') start();
    else if (act === 'stop') stop();
    else if (act === 'share') shareTest();
    else if (act === 'confirm') { test.confirming = true; test.again = []; note = null; save(); watch(); render(); top(); }
    else if (act === 'clear') { if (window.confirm('Clear your earlier App Analyser results?')) { past = []; write(PAST, null); render(); } }
    else if (act === 'add') {
      var name = $('aaName').value.trim().replace(/\.exe$/i, '');
      if (name.replace(/\*/g, '').length < 3) note = { kind: 'bad', text: 'Type at least 3 letters of the program\'s name.' };
      else if (defs().some(function (d) { return d.name.toLowerCase() === name.toLowerCase(); })) note = { kind: 'bad', text: name + ' is already on the list.' };
      else {
        custom.push({ name: name, section: $('aaSection').value });
        write(CUSTOM, custom);
        note = { kind: 'good', text: name + ' added. It shows under "Running on this PC now" if it is running.' };
      }
      document.activeElement.blur(); render(); scan();
    } else if (act === 'remove') {
      custom.splice(+b.getAttribute('data-i'), 1);
      write(CUSTOM, custom); note = null; render(); scan();
    }
  });
  $('view-apps').addEventListener('keydown', function (e) {
    if (e.target.id !== 'aa-hotkey' || e.key === 'Tab') return;   // Tab still moves on
    e.preventDefault();
    $('hotkeyBox').dispatchEvent(new KeyboardEvent('keydown', { key: e.key, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, cancelable: true }));
  });
  $('view-apps').addEventListener('change', function (e) {
    var set = e.target.getAttribute('data-set');
    if (set) {
      $(set).value = e.target.value;
      $(set).dispatchEvent(new Event('change', { bubbles: true }));
      e.target.blur(); render();
      return;
    }
    if (e.target.name !== 'aaTarget') return;
    picked = e.target.value;
    Array.prototype.forEach.call(document.querySelectorAll('.aa-pick'), function (l) { l.classList.toggle('on', l.firstChild.checked); });
  });
  // "toggle" does not bubble, so it is caught on the way down
  $('view-apps').addEventListener('toggle', function (e) { var id = e.target.getAttribute && e.target.getAttribute('data-more'); if (id) opened[id] = e.target.open; }, true);
  // after ui.js has switched the view (its own click handler is added later than this one), so the scan sees it as open
  document.querySelector('.rail button[data-view="apps"]').addEventListener('click', function () { setTimeout(function () { render(); scan(); }, 0); });
  var simWas = false;
  setInterval(function () {
    scan();
    if (editing()) return;
    var is = !!(test && simRunning(test.sim));   // the "sim is running" tick on the testing screen
    if (is !== simWas) { simWas = is; if (test && A.stepOf(test)) render(); }
  }, 4000);
  app.onSim(function () { note = null; keyNote = null; render(); });

  window.TunerApps = {
    ready: function (post, key) { send = post; hotkey = key || hotkey; document.querySelector('.rail button[data-view="apps"]').hidden = false; watch(); render(); scan(); },
    running: function (list) { if (editing()) return;   // the next scan brings it back
      var changed = list.join('|') !== running.join('|'); running = list; if (changed && (!test || A.stepOf(test))) render(); },
    wants: wants, take: take, chip: chip,
    // the answer to a hotkey change
    hotkey: function (m) {
      if (m.ok) hotkey = m.hotkey.text;
      keyNote = visible() ? { kind: m.ok ? 'good' : 'bad', text: m.ok ? 'Hotkey set to ' + m.hotkey.text + '.' : m.error } : null;
      if (document.activeElement && document.activeElement.id === 'aa-hotkey') document.activeElement.blur();
      render();
    },
    // called by the bridge as a capture counts down and records; null when it is over
    phase: function (text) {
      recording = text; if (text) note = null;
      var el = $('aaRec');
      if (el) { el.hidden = !text; el.textContent = text || ''; }
    }
  };
})();
