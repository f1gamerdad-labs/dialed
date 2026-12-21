/* Connects the page to the Windows app. In a normal browser this file does nothing. */
(function () {
  'use strict';
  var wv = window.chrome && window.chrome.webview;
  if (!wv) return;

  var $ = function (id) { return document.getElementById(id); };
  var app = window.TunerApp, core = window.TunerCore;
  var pending = {}, nextId = 1, capturing = false, simInfo = {};

  function send(o) { wv.postMessage(o); }
  function status(text, cls) { var s = $('capStatus'); s.textContent = text; s.className = 'status ' + (cls || ''); }
  function setCapturing(on) { capturing = on; document.body.classList.toggle('capturing', !!on); $('capBtn').textContent = on ? 'Cancel capture' : 'Start capture'; }
  function sim() { return app.state.sim; }
  function vrMirror() { return !!(sim().vrMirror && app.isVrActive && app.isVrActive()); }   // measured through its window on the monitor (LMU in VR)

  window.TunerHost = {
    // Writes the changed files of one sim (the app keeps backups and undoes a half-finished write).
    // closeSim: close the sim first, because it rewrites its settings on exit. Resolves {ok, message, backup}.
    writeFiles: function (simId, files, closeSim) {
      return new Promise(function (resolve) {
        var id = nextId++;
        pending[id] = resolve;
        send({ type: 'writeFiles', id: id, sim: simId, files: files, closeSim: !!closeSim, vr: !!(app.isVrActive && app.isVrActive()) });
      });
    },
    // Reads facts about this PC for the PC check screen. Resolves { ok, facts } or { ok:false, message }.
    pcCheck: function () {
      return new Promise(function (resolve) {
        var id = nextId++;
        pending[id] = resolve;
        send({ type: 'pcCheck', id: id });
        setTimeout(function () { if (pending[id]) { delete pending[id]; resolve({ ok: false, message: 'it took too long to answer' }); } }, 30000);
      });
    },
    running: {},   // simId -> is that sim open right now?
    phase: null
  };

  // holds(id): the game, or a program that keeps its own copy of the game's settings (Content Manager for AC), is open, so the game must be closed before a change can stick
  function holds(id) { var h = window.TunerHost; return !!((h.holding && h.holding[id]) || (h.running && h.running[id])); }
  function setRunning(map, holding) {
    if (!map) return;
    var was = holds(sim().id);
    window.TunerHost.running = map; window.TunerHost.holding = holding || map;
    if (was !== holds(sim().id)) app.updateApply(); // the Apply button says "Close <sim> and apply..." while the sim is open
  }

  $('appPanel').hidden = false;
  $('iniPanel').hidden = true; // the app finds the files itself; the drop box comes back only if it cannot

  function showBusy(list) {
    window.TunerBusy = list || [];   // the capture reliability check reads this
    $('busyNow').textContent = list && list.length
      ? 'Still running right now: ' + list.join(', ') + '.'
      : 'Nothing obvious is running, but check the system tray too.';
  }

  // ---------- reading the current sim's files ----------
  function loadSim() {
    var s = sim();
    $('iniSelectField').hidden = s.id !== 'iracing';           // only iRacing has several files to choose from
    $('tidyCard').hidden = s.id !== 'iracing';                  // tidy-up is about iRacing's own folder
    $('capSimName').textContent = s.name;
    if (s.id === 'iracing') { if ($('iniSelect').value) send({ type: 'readIni', name: $('iniSelect').value }); }
    else send({ type: 'readSim', sim: s.id, vr: wantsVr(s) });
    renderLmuSets();
  }
  // LMU in VR: the start screen asked for VR for this sim, so its VR video file is read instead of the monitor one
  function wantsVr(s) { return !!(s.vrEnabled && s.vrTable && s.id !== 'iracing' && window.TunerStart && window.TunerStart.vr && window.TunerStart.sim === s.id); }
  $('iniSelect').addEventListener('change', loadSim);
  // iRacing: choose the monitor file or the VR (OpenXR) file in the list, as the start screen asked. Only when VR is switched on.
  function pickIni(last) {
    if (!window.TunerSims.SIMS.iracing.vrEnabled) return false;
    var wantVr = !!(window.TunerStart && window.TunerStart.vr), isVr = function (n) { return /OpenXR/i.test(n); };
    var pool = Array.prototype.map.call($('iniSelect').options, function (o) { return o.value; }).filter(function (n) { return isVr(n) === wantVr; });
    if (!pool.length) return false;
    $('iniSelect').value = last && pool.indexOf(last) >= 0 ? last : pool[0];
    return true;
  }
  window.TunerHost.pickIni = function () {
    if (sim().id === 'lmu') { if (sim().vrEnabled) loadSim(); return; }   // LMU reads its VR or monitor video file as the start screen asked
    if (sim().id !== 'iracing' || !window.TunerSims.SIMS.iracing.vrEnabled) return;
    if (pickIni()) loadSim();
    else if (window.TunerStart && window.TunerStart.vr) status('No VR graphics file found. Start iRacing in VR once so it creates rendererDX11OpenXR.ini.', 'warn');
  };
  window.addEventListener('focus', function () { // picks up in-game changes and newly opened programs
    if (!capturing) { loadSim(); send({ type: 'busyCheck' }); }
  });
  function showLaunch() { var s = sim(); $('launchRow').hidden = !(s.steamAppId && !s.comingSoon); }
  app.onSim(function (s) { send({ type: 'setSim', sim: s.id }); $('iniPanel').hidden = true; loadSim(); listBackups(); showLaunch(); });
  showLaunch();
  $('launchSim').addEventListener('click', function () {
    if (window.TunerHost.running[sim().id]) { status(sim().name + ' is already running.', 'warn'); return; }
    if (sim().id === 'lmu' && lmuSets && lmuWrongSet(wantsVr(sim()))) { startLmu(wantsVr(sim())); return; }   // put the right graphics set in first
    launch();
  });
  function launch() {
    var vr = wantsVr(sim());
    send({ type: 'launchSim', sim: sim().id, vr: vr }); status('Asking Steam to start ' + sim().name + (vr ? ' in VR (OpenXR)' : '') + '...', '');
  }

  // ---------- LMU in VR: the monitor and VR graphics sets ----------
  // LMU shares one block of graphics options between the monitor and VR, so the Windows app keeps a set for each and swaps them (app\LmuVr.cs).
  var lmuSets = null, lmuThen = null;
  function lmuWrongSet(vr) { var p = lmuSets && lmuSets.inPlace; return vr ? p !== 'vr' : p === 'vr'; }
  // Apply and profiles: refuse a change to the shared graphics options while the other mode's set is in LMU
  window.TunerHost.lmuGuard = function (simId, vr, changes) {
    var s = window.TunerSims.SIMS[simId];
    if (simId !== 'lmu' || !s.vrEnabled || !lmuSets) return null;
    if (changes && !changes.some(function (c) { return c.section === 'Graphic Options'; })) return null;   // video-file changes go to the right file anyway
    if (!lmuWrongSet(vr)) return null;
    return vr ? 'Your VR graphics are not in LMU yet, so this would also change your monitor graphics. Press "Use my VR graphics" on the Graphics setup page first.'
      : 'Your VR graphics are in LMU right now, so this would change your VR set. Press "Use my monitor graphics" on the Graphics setup page first.';
  };
  function renderLmuSets() {
    var s = sim(), on = s.id === 'lmu' && !!s.vrEnabled && !!lmuSets;
    $('lmuSetsCard').hidden = !on;
    if (s.id === 'lmu') $('launchSim').textContent = on && wantsVr(s) ? 'Start LMU in VR' : 'Launch ' + (s.short || s.name);   // in VR it puts the VR graphics in, then starts LMU with +XR
    if (!on) return;
    var vr = wantsVr(s), p = lmuSets.inPlace, wrong = lmuWrongSet(vr), ran = lmuSets.lastRun;
    var where = { vr: 'in VR', monitor: 'on a monitor' };
    var asking = !p || lmuAsk;
    $('lmuClaimRow').hidden = !asking; $('lmuSwitchRow').hidden = asking;
    if (asking) {
      $('lmuSetsState').textContent = 'LMU uses one set of graphics options for the monitor and VR, so Dialed keeps a monitor set and a VR set and swaps them for you. ' +
        (p ? 'Tell Dialed which graphics are in LMU now, ' : 'First, which graphics are in LMU now? ') +
        (ran ? '(LMU was last started ' + where[ran] + '.) ' : '') + 'Dialed keeps them as that set. A set that does not exist yet starts as a copy, and Dialed lowers it from there.';
      $('lmuVrTips').hidden = !vr;
      return;
    }
    var text = 'Your ' + (p === 'vr' ? 'VR' : 'monitor') + ' graphics are in LMU now.';
    if (p && ran && ran !== p && lmuSets.ranSinceSwitch) text += ' LMU was last started ' + where[ran] + ' while they were in, so Dialed will not save that session\'s graphics into either set at the next swap (they stay in Backups).';
    if (wrong && vr) text += ' Put your VR graphics in before you capture and apply in VR.';
    else if (wrong) text += ' You are tuning for a monitor, so put your monitor graphics back first.';
    $('lmuSetsState').textContent = text;
    var to = wrong ? (vr ? 'vr' : 'monitor') : (p === 'vr' ? 'monitor' : 'vr');
    $('lmuSetsSwitch').textContent = to === 'vr' ? 'Use my VR graphics' : 'Use my monitor graphics';
    $('lmuSetsSwitch').className = wrong ? 'btn' : 'ghost';
    $('lmuSetsSwitch').dataset.to = to;
    $('lmuVrTips').hidden = !vr;
  }
  function lmuSwitch(to, then) {
    var s = sim(), close = holds('lmu');
    function go() { lmuThen = then || null; lmuMsg(close ? 'Closing ' + s.name + '...' : 'Swapping...', ''); send({ type: 'lmuSwitch', to: to, closeSim: close }); }
    if (close && window.TunerWarn) {
      window.TunerWarn.confirm({ title: s.name + ' will close', lead: 'Swapping the graphics closes ' + s.name + ' right now. If you are in a session, you will leave it.',
        steps: [s.name + ' is asked to close, the same as choosing Exit.', 'Settings.JSON is backed up first.', 'The graphics in LMU now are kept in the set they belong to.',
          'Your ' + (to === 'vr' ? 'VR' : 'monitor') + ' graphics go in. HUD, seat, FOV, mirrors and controls are not touched.'],
        okLabel: 'Close ' + s.short + ' and swap', cancelLabel: 'No, keep ' + s.short + ' open' }).then(function (ok) { if (ok) go(); });
    } else go();
  }
  function startLmu(vr) {
    if (!lmuSets.inPlace) { lmuMsg('First tell Dialed which graphics are in LMU now.', 'warn'); $('lmuSetsCard').scrollIntoView({ block: 'nearest' }); return; }
    if (window.TunerHost.running.lmu) { lmuMsg(sim().name + ' is already running. Close it first, so Dialed can put your ' + (vr ? 'VR' : 'monitor') + ' graphics in.', 'warn'); return; }
    if (lmuWrongSet(vr)) lmuSwitch(vr ? 'vr' : 'monitor', launch); else launch();
  }
  function lmuMsg(t, cls) { $('lmuSetsMsg').textContent = t; $('lmuSetsMsg').className = 'status ' + (cls || ''); }
  var lmuAsk = false;   // "Not right?": ask again which graphics are in LMU (after another tool swapped them, say)
  function lmuClaim(mode) {
    if (holds('lmu')) { lmuMsg('Close ' + sim().name + ' first. It rewrites its settings when it exits.', 'warn'); return; }
    lmuAsk = false; send({ type: 'lmuClaim', mode: mode });
  }
  $('lmuClaimMonitor').addEventListener('click', function () { lmuClaim('monitor'); });
  $('lmuClaimVr').addEventListener('click', function () { lmuClaim('vr'); });
  $('lmuNotRight').addEventListener('click', function (e) { e.preventDefault(); lmuAsk = true; lmuMsg('', ''); renderLmuSets(); });
  $('lmuSetsSwitch').addEventListener('click', function () { lmuSwitch($('lmuSetsSwitch').dataset.to); });


  $('capBtn').addEventListener('click', function () { send({ type: 'startCapture' }); });
  $('openCaps').addEventListener('click', function () { send({ type: 'openFolder', which: 'captures' }); });
  $('openBackups').addEventListener('click', function () { send({ type: 'openFolder', which: 'backups', sim: sim().id }); });

  // ---------- backups, restore, tidy ----------
  $('backupsCard').hidden = false;
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function when(iso) { var d = new Date(iso); return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
  function backupMsg(text, cls) { $('backupMsg').textContent = text; $('backupMsg').className = 'status ' + (cls || ''); }
  function listBackups() { send({ type: 'listBackups' }); }
  var backupItems = [];
  function simName(id) { return (window.TunerSims.SIMS[id] || { short: id }).short; }

  // The backup is made just before a round is applied, so match it to the nearest round of the same sim within a few minutes.
  function roundFor(b) {
    var hist = app.Store.load(), best = null, bestGap = 3 * 60 * 1000, t = new Date(b.at).getTime();
    hist.forEach(function (r) {
      if ((r.sim || 'iracing') !== b.sim) return;
      var gap = Math.abs(new Date(r.at).getTime() - t); if (gap < bestGap) { best = r; bestGap = gap; }
    });
    return best;
  }

  function renderBackups(items) {
    backupItems = items;
    syncOriginal();
    $('backupsEmpty').hidden = items.length > 0;
    $('backups').innerHTML = items.length ? '<tr><th>Saved</th><th>Sim</th><th>File</th><th>From</th><th class="n">Size</th><th></th></tr>' + items.map(function (b, i) {
      var r = roundFor(b);
      var from = /before restore/.test(b.file) ? 'Before a restore'
        : r ? 'Before round ' + app.roundNo(app.Store.load(), r) + ': ' + esc(r.applied.map(function (c) { return c.name; }).join(', ')) : 'Before a change';
      return '<tr><td>' + esc(when(b.at)) + '</td><td>' + esc(simName(b.sim)) + '</td><td>' + esc(b.target) + '</td><td>' + from + '</td><td class="n">' + b.kb + ' KB</td>' +
        '<td><button class="ghost" data-i="' + i + '">Restore</button></td></tr>';
    }).join('') : '';
  }

  $('backups').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-i]'); if (!btn) return;
    var b = backupItems[+btn.dataset.i], s = window.TunerSims.SIMS[b.sim], close = holds(b.sim);
    function go() {
      backupMsg(close ? 'Closing ' + s.name + '...' : 'Restoring...');
      send({ type: 'restoreBackup', sim: b.sim, file: b.file, closeSim: close });
    }
    if (close && window.TunerWarn) {
      window.TunerWarn.confirm({
        title: s.name + ' will close',
        lead: 'Restoring ' + b.target + ' closes ' + s.name + ' right now. If you are in a session, you will leave it.',
        steps: [s.name + ' is asked to close, the same as choosing Exit.', 'Your current settings file is backed up first.',
          'The backup from ' + when(b.at) + ' is put back.', 'Start ' + s.name + ' again to use the restored settings.'],
        okLabel: 'Close ' + s.short + ' and restore', cancelLabel: 'No, keep ' + s.short + ' open'
      }).then(function (ok) { if (ok) go(); });
    } else if (confirm('Restore ' + b.target + ' from ' + when(b.at) + '?\n\nYour current file is backed up first.')) go();
  });

  // ---- "Restore my original settings": the oldest backup of each file, for the sim on screen. Dialed saves a backup before its first ever change,
  // so the oldest one is how the file was before Dialed touched it. Several files (some sims) are restored one after another.
  var originalQueue = [], originalRunning = false;
  function originalsFor(id) {
    var by = {};
    backupItems.forEach(function (b) {
      if (b.sim !== id || /before restore/.test(b.file)) return;
      if (!by[b.target] || new Date(b.at) < new Date(by[b.target].at)) by[b.target] = b;
    });
    return Object.keys(by).map(function (k) { return by[k]; });
  }
  function syncOriginal() {
    var list = originalsFor(sim().id), card = $('restoreCard');
    card.hidden = !list.length;
    if (!list.length) return;
    var first = list.reduce(function (a, b) { return new Date(b.at) < new Date(a.at) ? b : a; });
    $('restoreOrigHint').textContent = 'Puts ' + (list.length > 1 ? 'your ' + list.length + ' settings files' : sim().short + '\'s graphics file') + ' back exactly as ' + (list.length > 1 ? 'they were' : 'it was') +
      ' before Dialed first changed anything (saved ' + when(first.at) + '). Your current settings are backed up first, so this can be undone too.';
  }
  function nextOriginal() {
    var b = originalQueue.shift(); if (!b) return;
    send({ type: 'restoreBackup', sim: b.sim, file: b.file, closeSim: holds(b.sim) });
  }
  $('restoreOrig').addEventListener('click', function () {
    var s = sim(), list = originalsFor(s.id); if (!list.length) return;
    var close = holds(s.id);
    function go() { originalRunning = true; originalQueue = list.slice(); $('restoreOrigMsg').textContent = close ? 'Closing ' + s.name + '...' : 'Restoring...'; $('restoreOrigMsg').className = 'status'; nextOriginal(); }
    if (close && window.TunerWarn) {
      window.TunerWarn.confirm({
        title: s.name + ' will close',
        lead: 'Restoring your original settings closes ' + s.name + ' right now. If you are in a session, you will leave it.',
        steps: [s.name + ' is asked to close, the same as choosing Exit.', 'Your current settings are backed up first.', 'Your settings from before Dialed are put back.', 'Start ' + s.name + ' again to use them.'],
        okLabel: 'Close ' + s.short + ' and restore', cancelLabel: 'No, keep ' + s.short + ' open'
      }).then(function (ok) { if (ok) go(); });
    } else if (confirm('Put your original ' + s.name + ' settings back?\n\nYour current settings are backed up first, so you can undo this.')) go();
  });

  $('tidyScan').addEventListener('click', function () { $('tidyMsg').textContent = ''; send({ type: 'scanTidy' }); });
  $('tidyMove').addEventListener('click', function () {
    var files = Array.prototype.map.call($('tidyList').querySelectorAll('input:checked'), function (el) { return el.dataset.f; });
    if (!files.length) return;
    send({ type: 'moveTidy', files: files });
  });

  function renderTidy(items, dir) {
    $('tidyResult').hidden = items.length === 0;
    if (!items.length) { $('tidyMsg').textContent = 'No loose backup files found. Your iRacing folder is already tidy.'; $('tidyMsg').className = 'status good'; return; }
    $('tidyMsg').textContent = 'Found ' + items.length + '. They will move into ' + dir + ' (a subfolder called "Moved from iRacing folder"). Untick any you want to leave where they are.';
    $('tidyMsg').className = 'status';
    $('tidyList').innerHTML = '<tr><th></th><th>File</th><th>Modified</th><th class="n">Size</th></tr>' + items.map(function (f) {
      return '<tr><td class="ck"><input type="checkbox" checked data-f="' + esc(f.file) + '" aria-label="Move ' + esc(f.file) + '"></td><td>' + esc(f.file) + '</td><td>' + esc(when(f.modified)) + '</td><td class="n">' + f.kb + ' KB</td></tr>';
    }).join('');
  }

  // ---------- updates ----------
  var upd = { version: null, shownFor: null, notes: [] };
  // After "Later" the banner goes away, but a small pill in the sidebar stays until the update is installed, so it cannot be forgotten.
  $('verPill').addEventListener('click', function () {
    if (!upd.version) return;
    bar('ok', 'Version ' + upd.version + ' is ready', upd.program ? PROGRAM_SUB : PAGE_SUB, upd.notes, true);
    $('main').scrollTop = 0;
  });
  function updStatus(text, cls) { $('updateStatus').textContent = text; $('updateStatus').className = 'status ' + (cls || ''); }
  var RELEASES_URL = 'https://github.com/f1gamerdad-labs/dialed/releases/latest';
  function openReleases() { send({ type: 'openUrl', url: RELEASES_URL }); }
  function needsNewProgram(msg) { return /newer version of the program|releases page/i.test(msg || ''); }
  var PAGE_SUB = 'Changes the page and settings tables. Your history and captures are kept.';
  var PROGRAM_SUB = 'This one updates the program itself. Dialed downloads the installer, checks it, closes, installs and reopens by itself in a few seconds. Your settings, history and backups are kept.';
  $('updateDownload').addEventListener('click', openReleases);
  $('downloadLatest').addEventListener('click', openReleases);
  function bar(kind, title, sub, notes, showButtons) {
    $('updateDownload').hidden = true;
    $('updateBar').className = 'update ' + kind; $('updateTitle').textContent = title; $('updateSub').textContent = sub || '';
    $('updateNotes').innerHTML = (notes || []).map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('');
    $('updateNow').hidden = !showButtons; $('updateLater').hidden = !showButtons; $('updateNow').disabled = false;
    $('updateBar').hidden = false;
  }
  function renderUpdates(h) {
    $('updatesCard').hidden = false;
    $('versionLine').textContent = 'Dialed v' + h.appVersion.content + ' (program v' + h.appVersion.host + ')';
    var verEl = document.querySelector('.rail .ver'); if (verEl) verEl.textContent = 'v' + h.appVersion.content;
    $('autoUpdate').checked = !!h.updates.auto; $('autoInstall').checked = !!h.updates.autoInstall;
    $('checkUpdate').hidden = !h.updates.configured; $('autoUpdate').parentElement.hidden = !h.updates.configured; $('autoInstall').parentElement.hidden = !h.updates.configured;
    $('revertUpdate').hidden = !h.updates.canRevert;
    if (!h.updates.configured) updStatus('Updates are not switched on for this copy yet.');
    var was = null; try { was = localStorage.getItem('dialed.justUpdated'); localStorage.removeItem('dialed.justUpdated'); } catch (e) { /* no storage */ }
    if (was) bar('ok', 'Updated to version ' + h.appVersion.content, 'Your history and settings are untouched. You can go back from About if anything looks wrong.', [], false);
  }
  $('updateNow').addEventListener('click', function () {
    try { localStorage.setItem('dialed.justUpdated', '1'); } catch (e) { /* no storage */ }
    $('updateNow').disabled = true; send({ type: 'applyUpdate' });
  });
  $('updateLater').addEventListener('click', function () { $('updateBar').hidden = true; try { sessionStorage.setItem('dialed.updateLater', upd.version || ''); } catch (e) { /* no storage */ } });
  $('checkUpdate').addEventListener('click', function () { updStatus('Checking...'); send({ type: 'checkUpdate' }); });
  $('revertUpdate').addEventListener('click', function () {
    if (confirm('Go back to the previous version? Your history and settings are kept. The page reloads.')) { try { localStorage.removeItem('dialed.justUpdated'); } catch (e) { /* no storage */ } send({ type: 'revertUpdate' }); }
  });
  $('autoUpdate').addEventListener('change', function () { send({ type: 'setUpdateCheck', enabled: $('autoUpdate').checked }); });
  $('autoInstall').addEventListener('change', function () { send({ type: 'setAutoInstall', enabled: $('autoInstall').checked }); });
  function onUpdate(m) {
    if (m.state === 'available') {
      upd.version = m.version; upd.notes = m.notes || []; upd.program = !!m.program; $('verPill').hidden = false;
      var later = ''; try { later = sessionStorage.getItem('dialed.updateLater') || ''; } catch (e) { /* no storage */ }
      updStatus('Version ' + m.version + ' is available.', 'good');
      if (m.program && !m.installer) {   // a program update with no installer attached: the player has to download it
        bar('ok', 'Version ' + m.version + ' is ready', 'This update changes the program itself, so it needs a fresh download.', m.notes, false);
        $('updateDownload').hidden = false;
      } else if (!(m.silent && later === m.version)) {
        bar('ok', 'Version ' + m.version + ' is ready', m.program ? PROGRAM_SUB : PAGE_SUB, m.notes, true);
        if (m.tried) $('updateDownload').hidden = false;   // an automatic install of this one did not finish: offer the manual download too
      }
    } else if (m.state === 'none') {
      if (!m.silent) updStatus('You are on the latest version (' + m.version + ').', 'good');
    } else if (m.state === 'downloading') {
      $('verPill').hidden = true;
      bar('ok', (m.auto ? 'Updating Dialed to version ' : 'Updating to version ') + m.version + '...',
        m.program ? 'Downloading the installer and checking it.' : 'Downloading and checking it. The page reloads when it is done.', [], false);
    } else if (m.state === 'installing') {
      bar('ok', 'Installing Dialed ' + m.version, 'Dialed is closing now. The installer runs and Dialed reopens by itself in a few seconds.', [], false);
    } else if (m.state === 'error') {
      updStatus(m.message, 'bad'); $('updateNow').disabled = false;
      $('downloadLatest').hidden = !needsNewProgram(m.message);
      try { localStorage.removeItem('dialed.justUpdated'); } catch (e) { /* no storage */ } // a failed update must not look like a finished one on the next start
      if (!$('updateBar').hidden) {
        var np = needsNewProgram(m.message);
        bar('bad', 'The update was not installed', np ? 'This update changes the program itself, so it needs a fresh download. Your settings, history and backups are kept.' : m.message, [], false);
        $('updateDownload').hidden = !np;
      }
    }
  }

  // ---------- hotkey picker ----------
  function keyName(e) {
    var k = e.key;
    if (/^F\d{1,2}$/.test(k)) return k;
    if (/^[a-z]$/i.test(k)) return k.toUpperCase();
    if (/^\d$/.test(k)) return 'D' + k;
    return { ' ': 'Space', PageUp: 'PageUp', PageDown: 'PageDown', Home: 'Home', End: 'End', Insert: 'Insert', Delete: 'Delete' }[k] || null;
  }
  $('hotkeyBox').addEventListener('keydown', function (e) {
    e.preventDefault();
    var key = keyName(e);
    if (!key) return; // a modifier on its own, or a key we cannot register
    send({ type: 'setHotkey', ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, key: key });
  });

  $('shortcutBtn').hidden = false;                                                        // only the Windows app can make shortcuts
  $('shortcutBtn').addEventListener('click', function () { $('shortcutMsg').textContent = 'Adding...'; send({ type: 'createShortcuts' }); });
  ['trayMode', 'trayHide', 'trayNotify'].forEach(function (id) {
    $(id).addEventListener('change', function () { send({ type: 'setTray', mode: $('trayMode').checked, hideOnCapture: $('trayHide').checked, notify: $('trayNotify').checked }); });
  });
  $('lenSelect').addEventListener('change', function () { send({ type: 'setCaptureSeconds', seconds: parseInt($('lenSelect').value, 10) || 60 }); });
  $('countSelect').addEventListener('change', function () { send({ type: 'setCountdown', seconds: parseInt($('countSelect').value, 10) }); });
  $('cueSelect').addEventListener('change', function () { send({ type: 'setCueVoice', voice: $('cueSelect').value === 'voice' }); });

  // ---------- messages from the app ----------
  wv.addEventListener('message', function (e) {
    var m = e.data;
    switch (m.type) {
      case 'hello':
        $('hotkeyBox').value = m.hotkey.text;
        $('countField').hidden = !m.countdownChoice;          // an older program always counts down 10 s, so the choice stays hidden
        $('countSelect').value = [0, 3].indexOf(m.countdown) >= 0 ? String(m.countdown) : '10';
        $('cueField').hidden = !m.voiceClips;               // the voice/beeps choice only makes sense when the recorded clips are installed
        $('cueSelect').value = m.cueVoice === false ? 'beeps' : 'voice';
        $('lenSelect').value = [60, 120, 150].indexOf(m.seconds) >= 0 ? String(m.seconds) : '60';
        if (m.appAnalyser && window.TunerApps) window.TunerApps.ready(send, m.hotkey.text);
        if (m.streamDeck && window.TunerDeck) window.TunerDeck.ready(send);
        $('adminBar').hidden = m.elevated !== false;          // only when the program says it is NOT elevated (an older program says nothing)
        $('ioExport').hidden = !m.tray;                       // exporting needs the 0.4 program; importing works anywhere
        if (m.tray) { $('trayMode').checked = !!m.tray.mode; $('trayHide').checked = !!m.tray.hideOnCapture; $('trayNotify').checked = !!m.tray.notify; $('trayCard').hidden = false; }   // an older program has no tray, so the card stays hidden
        window.TunerHost.hotkeyText = m.hotkey.text;
        window.TunerHost.contentVersion = m.appVersion && m.appVersion.content;
        window.TunerHost.screenHz = m.screenHz || 0;          // the refresh rate of the main screen, used as the default target
        if (window.TunerPrefs) window.TunerPrefs.refresh();
        $('sCap').textContent = 'Hotkey ' + m.hotkey.text;
        showBusy(m.busy);
        renderUpdates(m);
        listBackups();
        if (m.hotkeyError) status(m.hotkeyError, 'bad');
        // which sims are installed, their logos, and which are open
        var logos = {}, found = {};
        // tester switch (--enable-sims=...): the program says which "coming soon" sims to switch on for this run
        window.TunerSims.SIMS.iracing.vrEnabled = !!m.vrEnabled;   // iRacing's OpenXR file may be chosen
        window.TunerSims.SIMS.lmu.vrEnabled = !!m.lmuVr;            // LMU's VR file, with separate monitor and VR graphics sets
        lmuSets = m.lmuVr ? m.lmuSets || null : null;
        (m.enabledSims || []).forEach(function (id) { var t = window.TunerSims.SIMS[id]; if (t) { t.comingSoon = false; delete t.reason; } });
        m.sims.forEach(function (s) { simInfo[s.id] = s; if (s.logo) logos[s.id] = s.logo; found[s.id] = { found: s.found, installed: s.installed }; });
        app.setLogos(logos); app.setSimStatus(found);
        setRunning(m.running, m.holding);
        send({ type: 'setSim', sim: sim().id }); // the page's saved choice wins; the hotkey then captures that sim
        // iRacing: the user picks among its renderer files
        $('iniSelect').innerHTML = m.ini.map(function (f) {
          return '<option value="' + f.name + '">' + f.name + ' (' + new Date(f.modified).toLocaleDateString() + ')</option>';
        }).join('');
        if (m.lastIni && m.ini.some(function (f) { return f.name === m.lastIni; })) $('iniSelect').value = m.lastIni;
        if (m.vrEnabled) pickIni(m.lastIni);   // the start screen says whether the monitor file or the VR file is wanted
        document.dispatchEvent(new Event('tuner:hello'));
        if (sim().id === 'iracing' && !m.ini.length) {
          $('iniPanel').hidden = false;
          status('Could not find iRacing graphics files in ' + m.iniDir + '. Drop your rendererDX11Monitor.ini below instead.', 'warn');
        }
        loadSim();
        break;
      case 'ini': // iRacing's chosen file
        if (sim().id === 'iracing') app.setFileText('main', m.name, m.text);
        break;
      case 'simFiles': { // every other sim: the app read its files from fixed places
        if (m.sim !== sim().id) break;
        if (m.vr !== undefined && !!m.vr !== wantsVr(sim())) break;   // an answer for the other mode (monitor / VR), asked for before the start screen changed
        var gone = m.files.filter(function (f) { return f.missing && !f.optional; });
        // optional files (Custom Shaders Patch): an override file that does not exist yet is an empty one; a missing defaults file means CSP is not installed
        m.files.forEach(function (f) {
          if (!f.missing) app.setFileText(f.fileId, f.name, f.text);
          else if (f.optional && !f.isDefault) app.setFileText(f.fileId, f.name, '');
        });
        $('iniPanel').hidden = gone.length === 0;
        if (gone.length) status('Could not find ' + gone.map(function (f) { return f.name; }).join(' and ') + ' for ' + sim().name +
          '. Start the game once so it creates its settings, or drop the file(s) below.', 'warn');
        break;
      }
      case 'lmuSets':
        lmuSets = m.status || null; renderLmuSets();
        break;
      case 'lmuSwitchProgress':
        lmuMsg(m.text, '');
        break;
      case 'lmuSwitched': {
        if (m.status) lmuSets = m.status;
        var then = lmuThen; lmuThen = null;
        lmuMsg(m.ok ? m.message + (m.seeded ? ' It starts as a copy of your current graphics.' : '') + (m.savedBack ? ' Your last session\'s graphics were kept in the set they belong to.' : '') : m.message, m.ok ? 'good' : 'bad');
        renderLmuSets(); loadSim(); listBackups();
        if (m.ok && then) then();
        break;
      }
      case 'exportSaved':
        if (window.TunerSettingsIO) window.TunerSettingsIO.saved(m);
        break;
      case 'formPosted':
        if (window.TunerCommunity) window.TunerCommunity.posted(m);
        break;
      case 'shortcuts':
        $('shortcutMsg').textContent = m.ok ? 'Added to ' + [m.startMenu ? 'the Start menu' : '', m.desktop ? 'your desktop' : ''].filter(Boolean).join(' and ') + '.' : 'Could not add the shortcuts' + (m.message ? ': ' + m.message : '') + '.';
        $('shortcutMsg').className = 'status ' + (m.ok ? 'good' : 'bad');
        break;
      case 'imageSaved':
        if (window.TunerShare) window.TunerShare.saved(m);
        break;
      case 'pcCheck':
        if (pending[m.id]) { pending[m.id](m); delete pending[m.id]; }
        break;
      case 'iniWritten':
        if (pending[m.id]) { pending[m.id]({ ok: m.ok, message: m.message, backup: m.backup }); delete pending[m.id]; }
        if (m.ok) { loadSim(); listBackups(); }
        break;
      case 'hotkey':
        if (m.ok) { window.TunerHost.hotkeyText = m.hotkey.text; $('hotkeyBox').value = m.hotkey.text; $('sCap').textContent = 'Hotkey ' + m.hotkey.text; status('Hotkey set to ' + m.hotkey.text + '.', 'good'); }
        else status(m.error, 'bad');
        if (window.TunerApps && window.TunerApps.hotkey) window.TunerApps.hotkey(m);
        break;
      case 'busy':
        showBusy(m.busy);
        setRunning(m.running, m.holding);
        break;
      case 'update':
        onUpdate(m);
        break;
      case 'launchProgress':   // LMU in VR: waiting for the headset software to be ready before Steam starts the game
        status(m.text, '');
        break;
      case 'simLaunched':
        status(m.ok ? 'Steam is starting ' + sim().name + '. Set up your test session, then capture.' : 'Could not start it through Steam. Start the game from Steam yourself (Dialed is already open, so that is fine).', m.ok ? 'good' : 'warn');
        break;
      case 'folderOpened':
        if (!m.ok) status('Could not open the folder from here. You can find it at ' + (m.path || 'the app data folder') + '.', 'warn');
        break;
      case 'iniProgress':
        $('applyMsg').textContent = m.text;
        break;
      case 'backups':
        renderBackups(m.items);
        break;
      case 'backupProgress':
        backupMsg(m.text);
        break;
      case 'restored':
        backupMsg(m.ok ? 'Restored. The tool is now reading your restored file.' : m.message, m.ok ? 'good' : 'bad');
        if (originalQueue.length && m.ok) nextOriginal();
        else if (originalRunning) {
          $('restoreOrigMsg').textContent = m.ok ? 'Done. Your original settings are back. Start the sim again to use them.' : (m.message || 'Could not restore.');
          $('restoreOrigMsg').className = 'status ' + (m.ok ? 'good' : 'bad'); originalQueue = []; originalRunning = false;
        }
        loadSim(); listBackups();
        break;
      case 'tidy':
        renderTidy(m.items, m.dir);
        break;
      case 'tidyDone':
        $('tidyResult').hidden = true;
        $('tidyMsg').textContent = 'Moved ' + m.moved + ' file' + (m.moved === 1 ? '' : 's') + ' into ' + m.dest + '.' + (m.failed ? ' ' + m.failed + ' could not be moved.' : '');
        $('tidyMsg').className = 'status ' + (m.failed ? 'warn' : 'good');
        break;
      case 'deckState': case 'deckLayoutSaved': case 'deckProfileSaved': case 'deckPicked': case 'deckRan': case 'deckCreated': case 'deckRemoved': case 'deckProgress': case 'deckLauncher': case 'deckReverted':
        if (window.TunerDeck) window.TunerDeck.message(m);
        break;
      case 'appScan':
        if (window.TunerApps) window.TunerApps.running(m.running || []);
        break;
      case 'capture':
        capturePhase(m);
        break;
      case 'error':
        app.showError(m.message);
        break;
    }
  });

  function endPhase() { window.TunerHost.phase = null; window.TunerUI.update(); }

  // "Three, one after another": the first countdown starts the chain, and each finished run starts the next after a short breather.
  var runsPlan = 1, chain = null;
  try { runsPlan = parseInt(localStorage.getItem('dialed.runs') || '1', 10) === 3 ? 3 : 1; } catch (e) { /* default */ }
  $('runsSelect').value = String(runsPlan);
  $('runsSelect').addEventListener('change', function () {
    runsPlan = $('runsSelect').value === '3' ? 3 : 1;
    try { localStorage.setItem('dialed.runs', String(runsPlan)); } catch (e) { /* not remembered */ }
  });
  // an App Analyser test takes one capture at a time, because the race is restarted between runs
  function analysing() { return !!(window.TunerApps && window.TunerApps.wants(sim().id)); }
  function runNote() { return chain ? ' (run ' + chain.done + ' of ' + chain.total + ')' : ''; }

  function capturePhase(m) {
    if (window.TunerApps && window.TunerApps.phase) window.TunerApps.phase(!analysing() ? null : m.phase === 'countdown' ? 'Starting in ' + m.secondsLeft + ' s. Get back in the car.' :
      m.phase === 'recording' ? 'Recording: ' + m.secondsLeft + ' s left. Keep driving.' : null);
    if (m.phase === 'countdown') {
      if (!chain && runsPlan > 1 && !analysing()) chain = { total: runsPlan, done: 1 };   // the first countdown of a new chain
      setCapturing(true);
      window.TunerHost.phase = 'countdown';
      window.TunerUI.setState('wait', 'Starting in ' + m.secondsLeft + ' s', 'Get back in the car');
      status('Get ready' + runNote() + '. Recording starts in ' + m.secondsLeft + ' s. Press the hotkey again to cancel.' +
        (m.busy && m.busy.length ? ' Still running: ' + m.busy.join(', ') + '.' : ''), 'warn');
    }
    else if (m.phase === 'recording') {
      if (!chain && runsPlan > 1 && !capturing && !analysing()) chain = { total: runsPlan, done: 1 };   // an instant start sends no countdown
      setCapturing(true);
      window.TunerHost.phase = 'recording';
      window.TunerUI.setState('rec', 'Recording', m.secondsLeft + ' s left. Keep driving.');
      status('Recording' + runNote() + ': ' + m.secondsLeft + ' s left. Keep driving.' + (m.hidden && vrMirror() ? ' ' + sim().name + '\'s window is ' + m.hidden +
        ', so it is hardly updating and this capture will miss frames. Click ' + sim().name + ' or move the other window off it.' : ''), 'bad');
    }
    else if (m.phase === 'sim') { if (m.sim && sim().id !== m.sim) app.setSim(m.sim); } // the hotkey was pressed in a different game than the one selected: follow it
    else if (m.phase === 'cancelled') { chain = null; setCapturing(false); endPhase(); status('Capture cancelled.'); }
    else if (m.phase === 'error') { chain = null; setCapturing(false); endPhase(); status(m.message, 'bad'); }
    else if (m.phase === 'done') {
      setCapturing(false); endPhase();
      if (window.TunerApps && window.TunerApps.take(m)) { chain = null; status('That capture went to your App Analyser test.', 'good'); return; }
      var more = false;
      try {
        // LMU in VR is measured through its window on the monitor, which it hardly updates while that window is covered or minimised: then the
        // headset software's own log for the same seconds stands in, one figure a second (TunerHeadset.capture)
        var mirror = vrMirror();
        var cap = window.TunerHeadset ? window.TunerHeadset.capture(core, m.text, m.name, m.headset, { vrMirror: mirror, simName: sim().name, window: m.window }) : core.parseCapture(m.text, m.name);
        cap.vramSize = m.vramTotalBytes > 0 ? m.vramTotalBytes : NaN;
        cap.vramUsedMax = m.vramUsedBytes > 0 ? m.vramUsedBytes : NaN;
        if (m.headset && m.headset.lines) cap.headset = m.headset;   // the headset software's own figures for the same seconds (Pimax)
        app.addParsedCapture(cap);
        more = !!chain && chain.done < chain.total;
        var got = cap.perSecond ? cap.sec.length + ' seconds from the ' + cap.source + ' runtime log, because ' + sim().name + '\'s window was hardly updating' + window.TunerHeadset.windowWhy(m.window) + '. Keep it in view for the next capture'
          : cap.ft.length + ' frames' + (mirror && m.window && m.window.hiddenSeconds > 0 ? ' (note: ' + sim().name + '\'s window was ' + m.window.reason + ' for ' + m.window.hiddenSeconds + ' of ' + m.window.seconds + ' seconds, which can leave frames out)' : '');
        if (more) status('Run ' + chain.done + ' of ' + chain.total + ' saved (' + got + '). The next run starts in a moment: keep driving.', 'good');
        else status((chain ? 'All ' + chain.total + ' runs saved. ' : 'Captured ' + got + '. Capture again for a better average, or ') + 'press Analyse.' +
          (m.busy && m.busy.length ? ' Note: ' + m.busy.join(', ') + ' was running, which may have skewed this capture.' : ''), m.busy && m.busy.length ? 'warn' : 'good');
      } catch (err) { chain = null; status(err.message, 'bad'); }
      if (more) { chain.done++; setTimeout(function () { if (chain && !capturing) send({ type: 'startCapture', next: true }); }, 3000); }
      else { if (chain && chain.total >= 3 && window.TunerBadges) window.TunerBadges.event('threeRuns'); chain = null; }
    }
  }

  // Keep "is the sim open?" and "which programs are running?" current while the app sits open.
  setInterval(function () { if (!capturing) send({ type: 'busyCheck' }); }, 4000);

  send({ type: 'hello' });
})();

