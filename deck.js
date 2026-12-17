/* Stream Deck wizard: set up screens, headset software and iRacing modes, then make a Stream Deck profile whose buttons just work.
   Buttons are plain named commands run by Dialed through Windows, so the wizard never asks anyone to map a key.
   The program does the work (app\Deck.cs); this file is only the screens. It loads before bridge.js. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var send = null, S = null, P = null, note = null, made = null, busy = {}, revertAt = 0, revertTimer = null, sdPoll = null, lastProgress = '';

  var MOBILE_PAGE = 'https://www.elgato.com/us/en/explorer/products/stream-deck/how-you-can-use-stream-deck-for-free/';
  var BUTTONS = [
    { id: 'iracing-driving', title: 'iRacing Driving', what: 'Closes the iRacing sim (not the launcher), puts your driving settings back, turns on your driving screens, and opens the launcher if it is not already open.', needs: ['layout', 'driving'] },
    { id: 'iracing-vr', title: 'iRacing VR', what: 'Closes the iRacing sim (not the launcher), loads your VR settings, keeps only your VR screens on, and opens the launcher if it is not already open.', needs: ['layout', 'vr', 'vrKeep', 'noSurround'] },
    { id: 'iracing-replay', title: 'iRacing Replay', what: 'Closes the iRacing sim (not the launcher), loads your richer replay settings, keeps only your replay screens on, and opens the launcher if it is not already open.', needs: ['layout', 'replay', 'replayKeep', 'noSurround'] },
    { id: 'vr-on', title: 'VR on', what: 'Turns off the screens you do not use in VR.', needs: ['layout', 'vrKeep', 'noSurround'] },
    { id: 'vr-off', title: 'VR off', what: 'Turns every screen back on, where it was.', needs: ['layout'] },
    { id: 'steamvr-open', title: 'Open SteamVR', what: 'Starts SteamVR through Steam.', needs: ['steamvr'] },
    { id: 'steamvr-close', title: 'Close SteamVR', what: 'Closes SteamVR.', needs: ['steamvr'] },
    { id: 'headset-open', title: 'Open headset software', what: 'Starts your headset program.', needs: ['headset'] },
    { id: 'headset-close', title: 'Close headset software', what: 'Closes your headset program.', needs: ['headset'] },
    { id: 'vr-start', title: 'Start VR', combo: true, what: 'One press: turns off the screens you do not use in VR, then opens your headset software and SteamVR. It covers VR on, Open headset software and Open SteamVR, so those are left off while it is ticked.', needs: ['layout', 'vrKeep', 'noSurround'] },
    { id: 'vr-stop', title: 'Stop VR', combo: true, what: 'One press: closes SteamVR and your headset software, then turns every screen back on. It covers VR off, Close headset software and Close SteamVR, so those are left off while it is ticked.', needs: ['layout'] }
  ];
  var SMALL_DECK = ['iracing-driving', 'iracing-vr', 'iracing-replay', 'vr-start', 'vr-stop'];   // what a small deck, or the phone app, starts with
  // Start VR and Stop VR already do these, so a deck never gets both: picking a one-press button takes the buttons it covers off, and they stay off while it is on
  var COVERS = { 'vr-start': ['vr-on', 'steamvr-open', 'headset-open'], 'vr-stop': ['vr-off', 'steamvr-close', 'headset-close'] };
  function coveredBy(id, picked) { var by = null; Object.keys(COVERS).forEach(function (c) { if (has(picked, c) && has(COVERS[c], id)) by = c; }); return by; }
  function withoutCovered(list) { return list.filter(function (id) { return !coveredBy(id, list); }); }
  var SCREEN_CHANGERS = { 'vr-on': 1 };   // only a plain screen switch is put back by itself: iRacing's own buttons open the sim over this window, so there would be no Keep button to press

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function has(list, id) { return (list || []).indexOf(id) >= 0; }
  function visible() { return !$('view-deck').hidden; }
  function post(m) { if (send) send(m); }
  function msg(kind, text) { return '<p class="aa-msg is-' + kind + '" role="status">' + esc(text) + '</p>'; }
  function modelInfo(id) { return (S.models || []).filter(function (x) { return x.id === id; })[0]; }
  function modelLabel(id) { var m = modelInfo(id); return m ? m.label : id; }
  function smallDeck() { var m = modelInfo(S.model); return !!m && m.keys <= 8; }
  function capacity() { var m = modelInfo(S.model); return m ? m.keys : 15; }
  function byId(id) { return BUTTONS.filter(function (b) { return b.id === id; })[0]; }
  // what goes on the deck first, most useful first. A big deck has room for the separate buttons; the one-press ones are for small decks and the phone app.
  var PRIORITY_SMALL = SMALL_DECK.concat(['vr-on', 'steamvr-open', 'steamvr-close', 'headset-open', 'headset-close']);
  var PRIORITY_BIG = ['iracing-driving', 'iracing-vr', 'iracing-replay', 'vr-on', 'vr-off', 'steamvr-open', 'steamvr-close', 'headset-open', 'headset-close', 'vr-start', 'vr-stop'];
  function priority() { return smallDeck() ? PRIORITY_SMALL : PRIORITY_BIG; }
  function usable(id) { var b = byId(id); return !!b && !missing(b); }
  // the buttons that are picked: what the player chose, or a starting set that fits the deck. Never more than the deck has keys.
  function pickedIds() {
    var cap = capacity(), chosen = S.touched ? S.buttons.filter(usable) : priority().filter(function (id) { return (smallDeck() || !byId(id).combo) && usable(id); });
    var out = []; priority().forEach(function (id) { if (has(chosen, id) && out.length < cap) out.push(id); });
    return withoutCovered(out);
  }
  function sdOpen() { return !!(S.sd && S.sd.running); }

  // what a button needs, in plain words, or '' when it is ready
  function missing(b) {
    var out = [];
    b.needs.forEach(function (n) {
      if (n === 'layout' && !S.hasLayout) out.push('save your normal screens (step 2)');
      else if (n === 'vrKeep' && !(S.vrKeep || []).length) out.push('choose your VR screens (step 2)');
      else if (n === 'replayKeep' && !(S.replayKeep || []).length) out.push('choose your replay screens (step 2)');
      else if (n === 'headset' && !(S.headset && S.headset.path)) out.push('choose your headset program (step 3)');
      else if (n === 'steamvr' && !S.useSteamVr) out.push('tick the SteamVR box (step 3)');
      else if ((n === 'driving' || n === 'vr' || n === 'replay') && !(S.profiles || {})[n]) out.push('save your ' + n + ' settings (step 4)');
    });
    if (b.needs.indexOf('noSurround') >= 0 && S.surround) return 'Your screens are joined by NVIDIA Surround or AMD Eyefinity, which Dialed cannot switch.';
    return out.length ? 'First ' + out.join(' and ') + '.' : '';
  }
  function title(b) {
    var h = S.headset && S.headset.name ? S.headset.name : 'headset software';
    return b.id === 'headset-open' ? 'Open ' + h : b.id === 'headset-close' ? 'Close ' + h : b.title;
  }

  function save() {
    post({ type: 'deckSetup', openIRacing: S.openIRacing !== false, vrKeep: S.vrKeep, driveKeep: S.driveKeep, replayKeep: S.replayKeep, headsetName: S.headset.name, headsetPath: S.headset.path, useSteamVr: !!S.useSteamVr, model: S.model, buttons: S.buttons });
  }

  // ---------- pieces ----------
  // Always at the top, and it stays there while scrolling: one press and every screen is on again.
  function safeBar() {
    return '<div class="dk-safe card"><div class="dk-safe-text"><b>Screens look wrong?</b><span>One press turns every screen back on' + (S.hasLayout ? ', where you saved it. Nothing else changes.' : '. (You have not saved a layout yet, so Windows chooses where they sit.)') +
      ' If this page is hidden, press the Windows key + P and choose Extend.</span></div>' +
      '<button class="btn" data-dk="restore"' + (busy.restore ? ' disabled' : '') + '>' + (busy.restore ? 'Putting them back...' : 'Put all my screens back') + '</button>' +
      (note && note.where === 'restore' ? msg(note.kind, note.text) : '') + '</div>';
  }
  function strip() {
    var steps = [['Stream Deck software', 'Get it from Elgato, and open it.'], ['Your screens', 'Save how they are, and choose which stay on.'], ['Your headset', 'Pick its program, and SteamVR if you use it.'],
      ['Your iRacing settings', 'Save one set for driving, VR and replay.'], ['Your Stream Deck', 'Pick your buttons. Dialed makes the profile.']];
    return '<ol class="aa-how dk-how">' + steps.map(function (s, i) { return '<li><i>' + (i + 1) + '</i><b>' + s[0] + '</b><span>' + s[1] + '</span></li>'; }).join('') + '</ol>';
  }

  // where a screen sits, so three identical monitors can be told apart
  function place(s) {
    if (s.primary) return 'main screen';
    var main = (S.screens || []).filter(function (x) { return x.primary; })[0];
    if (!main) return '';
    return Math.abs(s.x - main.x) >= Math.abs(s.y - main.y) ? (s.x < main.x ? 'left of your main screen' : 'right of your main screen') : (s.y < main.y ? 'above your main screen' : 'below your main screen');
  }
  // nothing chosen for driving means every screen
  function driving(id) { return (S.driveKeep || []).length ? has(S.driveKeep, id) : true; }

  // Stream Deck is Elgato's own software; every deck, and the phone app, needs it on this PC. Dialed watches for it, so this page moves on by itself.
  function sdCard() {
    var sd = S.sd || {}, body;
    var phone = '<details class="aa-more"><summary>Using the phone app instead of a Stream Deck?</summary><div>' +
      '<ol class="aa-todo" style="margin-top:6px"><li><b>Get Stream Deck Mobile</b><span>It is on the App Store and Google Play. Search for "Stream Deck Mobile". The six-key version is free.</span></li>' +
      '<li><b>Connect it to this PC</b><span>Open the app and follow its steps to connect to your computer. Stream Deck on this PC then lists your phone as a device.</span></li>' +
      '<li><b>Come back here</b><span>Choose "Stream Deck Mobile" as your Stream Deck in step 5. A phone is a small deck, so Dialed starts you with the one-press buttons.</span></li></ol>' +
      '<p style="margin:0"><button class="ghost" data-dk="mobile">Open Elgato\'s page about Stream Deck Mobile</button></p></div></details>';
    if (!sd.installed) body = msg('bad', 'Stream Deck is not installed on this PC yet.') +
      '<p style="margin:12px 0 0">Stream Deck is free software from Elgato. It runs your buttons, and the Stream Deck Mobile phone app needs it too.</p>' +
      '<ol class="aa-todo" style="margin-top:12px"><li><b>Download it</b><span>Press the button. Elgato\'s download page opens in your browser. Choose Stream Deck for Windows.</span></li>' +
      '<li><b>Install it and open it</b><span>Run the file you downloaded and click through. Then open Stream Deck.</span></li>' +
      '<li><b>Come back here</b><span>Dialed notices by itself and carries on. You do not need to press anything.</span></li></ol>' +
      '<p style="margin:0"><button class="btn" data-dk="download">Download Stream Deck from Elgato</button></p>' + phone;
    else if (!sd.running) body = msg('bad', 'Stream Deck is installed, but it is not open.') +
      '<p style="margin:12px 0 0">Open it so Dialed can put your new profile into it. Dialed carries on as soon as it sees it open.</p>' +
      '<p style="margin:12px 0 0"><button class="btn" data-dk="opensd">Open Stream Deck</button></p>' + phone;
    else body = '<p class="dk-ok" style="font-size:15px;margin:0">&#10003; Stream Deck is installed and open.' + (sd.version ? ' <span class="dk-sub" style="display:inline">(version ' + esc(sd.version) + ')</span>' : '') + '</p>' +
      '<p class="hint" style="margin:6px 0 0">' + (sd.models && sd.models.length ? 'Dialed found: ' + esc(sd.models.map(modelLabel).join(', ')) + '.' : 'No deck is set up yet. Plug in your Stream Deck, or connect the phone app, so Stream Deck sets it up. You can still choose your model in step 5.') + '</p>' +
      (sd.oldVersion ? msg('bad', 'This is an older Stream Deck. Dialed was made for version 7, and an older one may not accept the profile. Update it from Elgato if the import does not work.') : '') +
      (sd.unknownModels && sd.unknownModels.length ? msg('bad', 'Stream Deck has set up a deck Dialed cannot lay buttons out for yet (' + sd.unknownModels.join(', ') + '). Open it once in Stream Deck so it makes a profile, then come back, or tell F1GamerDad with the Report button which one you have.') : '') + phone;
    return '<div class="card"><p class="eyebrow">1. Stream Deck software</p>' + body + '</div>';
  }

  function screensCard() {
    var rows = (S.screens || []).map(function (s) {
      var head = !!s.headset;   // a headset that shows up as a screen is never turned off: that would break VR
      function box(key, label, on) { return '<td class="n"><label class="dk-chk"><input type="checkbox" data-keep="' + key + '" value="' + esc(s.id) + '"' + (on || head ? ' checked' : '') + (S.hasLayout && !head ? '' : ' disabled') + '> ' + label + '</label></td>'; }
      return '<tr><td><b>' + esc(s.name) + '</b>' + (head ? ' <span class="dk-tag">Headset: always stays on</span>' : '') + '<span class="dk-sub">' + esc([place(s), s.w ? s.w + ' x ' + s.h + (s.hz ? ', ' + s.hz + ' Hz' : '') : 'off right now'].filter(Boolean).join(', ')) + '</span></td>' +
        box('vrKeep', 'VR', has(S.vrKeep, s.id)) + box('driveKeep', 'Driving', driving(s.id)) + box('replayKeep', 'Replay', has(S.replayKeep, s.id)) + '</tr>';
    }).join('');
    var off = (S.screens || []).some(function (s) { return !s.attached; });
    return '<div class="card"><p class="eyebrow">2. Your screens</p>' +
      '<p class="hint" style="margin:0 0 10px">Turn on every screen the way you normally race, then save. Tick the screens that should stay on for driving, in VR and in replays.</p>' +
      (S.surround ? msg('bad', 'Your screens are joined by NVIDIA Surround or AMD Eyefinity. Dialed cannot switch screens that are joined that way, so the screen buttons are switched off. The settings, headset and SteamVR buttons still work.') : '') +
      ((S.screens || []).length ? '<div class="scroll"><table class="dk-table"><tr><th>Screen</th><th class="n" colspan="3">Stays on in</th></tr>' + rows + '</table></div>' : '<p class="aa-none">Dialed could not find your screens.</p>') +
      (off ? msg('bad', 'One of your screens is off right now. Turn it back on in Windows, then save, so Dialed remembers all of them.') : '') +
      (S.changedScreens && S.changedScreens.length ? msg('bad', 'Your screens have changed since you saved this layout (' + S.changedScreens.join(', ') + '): a position, size or refresh rate is different. "Put all my screens back" would return them to the old layout. Press "Save my screens again" if the new one is right.') : '') +
      (S.missingScreens && S.missingScreens.length ? msg('bad', 'A screen you saved is not connected now (' + S.missingScreens.join(', ') + '). Dialed will leave it out until it is back.') : '') +
      '<p style="margin:14px 0 0"><button class="' + (S.hasLayout && !(S.changedScreens && S.changedScreens.length) ? 'ghost' : 'btn') + '" data-dk="layout">' + (S.hasLayout ? 'Save my screens again' : 'Save my screens as my normal layout') + '</button> ' +
      (S.hasLayout ? '<span class="dk-ok">Saved: ' + S.layoutScreens + ' screens' + (S.layoutSaved ? ', ' + esc(S.layoutSaved) : '') + '.</span>' : '') + '</p>' +
      '<p class="hint" style="margin:8px 0 0">Saving only remembers your screens. It does not change them. Press "Put all my screens back" at the top any time to return to this layout.</p>' + (note && note.where === 'layout' ? msg(note.kind, note.text) : '') + '</div>';
  }

  function headsetCard() {
    var list = (S.headsets || []).slice();
    if (S.headset && S.headset.path && !list.some(function (h) { return h.path === S.headset.path; })) list.push({ name: S.headset.name, path: S.headset.path });
    var picks = list.map(function (h) {
      var on = S.headset && S.headset.path === h.path;
      return '<label class="aa-pick' + (on ? ' on' : '') + '"><input type="radio" name="dkHeadset" value="' + esc(h.path) + '" data-name="' + esc(h.name) + '"' + (on ? ' checked' : '') + '><b>' + esc(h.name) + '</b><span>Found on this PC</span></label>';
    }).join('');
    var none = !(S.headset && S.headset.path);
    return '<div class="card"><p class="eyebrow">3. Your headset</p>' +
      '<p class="hint" style="margin:0 0 10px">Which program starts your headset? Dialed looks in your Start menu.</p>' +
      '<div class="aa-picks" role="radiogroup" aria-label="Headset program">' + picks +
      '<label class="aa-pick' + (none ? ' on' : '') + '"><input type="radio" name="dkHeadset" value=""' + (none ? ' checked' : '') + '><b>I do not use one</b><span>No headset buttons</span></label></div>' +
      '<p style="margin:12px 0 0"><button class="ghost" data-dk="pick">Choose another program</button></p>' +
      '<label class="checkrow" style="margin-top:12px"><input type="checkbox" id="dkSteamVr"' + (S.useSteamVr ? ' checked' : '') + (S.steamVr ? '' : ' disabled') + '> Add SteamVR buttons' + (S.steamVr ? '' : ' (SteamVR was not found on this PC)') + '</label></div>';
  }

  function profileRow(key, label, hint) {
    var when = (S.profiles || {})[key], inUse = S.currentMode === key;
    return '<tr><td><b>' + label + (inUse ? ' <span class="dk-tag">In use now</span>' : '') + '</b><span class="dk-sub">' + hint + '</span></td><td class="n">' + (when ? '<span class="dk-ok">Saved ' + esc(when) + '</span>' : 'Not saved') + '</td>' +
      '<td class="n"><button class="ghost" data-dk="profile" data-name="' + key + '"' + (S.iracingRunning ? ' disabled' : '') + '>' + (when ? 'Save again' : 'Save now') + '</button></td></tr>';
  }
  function iracingCard() {
    var L = S.launcher || {};
    return '<div class="card"><p class="eyebrow">4. Your iRacing settings</p>' +
      '<p class="hint" style="margin:0 0 10px">Set iRacing up the way you want for each mode, close the iRacing sim, then press Save. The buttons switch between these. Dialed keeps the set in use up to date with any change you make in iRacing or apply with Dialed, and backs up your current settings every time, in its usual backups folder.</p>' +
      (S.iracingRunning ? msg('bad', 'iRacing is open. Close it first: it writes its settings when it closes, so Dialed would save the old ones.') : '') +
      '<div class="scroll"><table class="dk-table">' + profileRow('driving', 'Driving', 'Your normal monitors, as you drive.') +
      profileRow('vr', 'VR', 'Your headset settings (iRacing\'s VR file). Dialed uses it as it is and keeps this copy up to date.') + profileRow('replay', 'Replay', 'Richer graphics, for the screens you keep on.') + '</table></div>' +
      (L.found ? '<p class="dk-ok" style="margin:12px 0 0">&#10003; iRacing launcher found.</p>' : msg('bad', 'Dialed could not find the iRacing launcher in its usual place, so it cannot open it for you. The settings and screens still switch.') + '<p style="margin:8px 0 0"><button class="ghost" data-dk="launcher">Choose the iRacing launcher</button></p>') +
      '<label class="checkrow" style="margin-top:12px"><input type="checkbox" id="dkOpenIr"' + (S.openIRacing !== false ? ' checked' : '') + '> Open the iRacing launcher after each switch, if it is not already open</label>' +
      '<p class="hint" style="margin:6px 0 0">These buttons close only the iRacing sim, never the launcher. If the launcher is already open they leave it alone. The launcher remembers its display mode, so choose OpenXR (or your headset\'s mode) in its menu once for VR, and Monitor for driving. Dialed cannot change that menu for you.</p>' +
      (note && note.where === 'profile' ? msg(note.kind, note.text) : '') + '</div>';
  }

  function buttonRows(list, picked) {
    var cap = capacity();
    return list.map(function (b) {
      var why = missing(b), on = has(picked, b.id), cover = coveredBy(b.id, picked), full = !on && !cover && picked.length >= cap, off = !!why || full || !!cover;
      return '<tr class="' + (off ? 'dk-off' : '') + '"><td><label class="dk-chk"' + (full && !why ? ' title="Your deck has no room for another button. Untick one first."' : cover ? ' title="Already covered by a one-press button."' : '') + '><input type="checkbox" data-btn="' + b.id + '"' + (on ? ' checked' : '') + (off ? ' disabled' : '') + '> <b>' + esc(title(b)) + '</b></label>' +
        '<span class="dk-sub">' + (why ? esc(why) : cover ? esc(byId(cover).title) + ' already does this. Untick ' + esc(byId(cover).title) + ' to use it on its own.' : full ? 'No room left on your deck. Untick another button to use this one.' : esc(b.what)) + '</span></td>' +
        '<td class="n"><button class="ghost" data-dk="try" data-verb="' + b.id + '"' + (why || busy[b.id] ? ' disabled' : '') + '>' + (busy[b.id] ? 'Working...' : 'Try it') + '</button></td></tr>';
    }).join('');
  }
  function buttonsCard() {
    var models = (S.models || []).map(function (m) { return '<option value="' + esc(m.id) + '"' + (m.id === S.model ? ' selected' : '') + '>' + esc(m.label) + (has((S.sd || {}).models, m.id) ? ' (found on this PC)' : '') + '</option>'; }).join('');
    var single = BUTTONS.filter(function (b) { return !b.combo; }), combo = BUTTONS.filter(function (b) { return b.combo; });
    var picked = pickedIds(), cap = capacity(), m = modelInfo(S.model), phone = /^VSD2\//.test(S.model || '');
    var avail = combo.filter(function (b) { return !missing(b); }), onCombo = avail.filter(function (b) { return has(picked, b.id); });
    var groupBox = '<input type="checkbox" data-group="combo" aria-label="Tick both one-press VR buttons"' + (avail.length && onCombo.length === avail.length ? ' checked' : '') + (onCombo.length && onCombo.length < avail.length ? ' data-indet="1"' : '') + (avail.length ? '' : ' disabled') + '>';
    var count = '<div class="dk-count' + (picked.length >= cap ? ' full' : '') + '"><b>' + esc(m ? m.label : 'Your Stream Deck') + ' has ' + cap + ' button' + (cap === 1 ? '' : 's') + '.</b> You have picked <b>' + picked.length + ' of ' + cap + '</b>' +
      (picked.length >= cap ? '. It is full, so untick one to pick another.' : '. ' + (cap - picked.length) + ' left.') + '</div>' + (S.coverNote ? msg('good', S.coverNote) : '');
    return '<div class="card"><p class="eyebrow">5. Your buttons</p>' +
      '<div class="row"><div class="field"><label for="dkModel">Which Stream Deck do you have?</label><select id="dkModel">' + models + '</select></div></div>' + count +
      (phone ? '<p class="hint" style="margin:0 0 10px">The free Stream Deck Mobile shows 6 buttons, and the paid one shows 15 or 32. Dialed reads how many your phone shows from Stream Deck itself. If you change the layout in the phone app, open Stream Deck once and this page updates.</p>' : '') +
      (smallDeck() ? '<p class="hint" style="margin:0 0 10px">This is a small deck, so Dialed starts you with the iRacing buttons and the one-press Start VR and Stop VR. The most useful buttons are picked first, and you can swap any of them.</p>' : '') +
      '<p class="hint" style="margin:0 0 10px">Tick the buttons you want. "Try it" runs a button now, so you know it works before it is on your deck.</p>' +
      '<div class="scroll"><table class="dk-table">' + buttonRows(single, picked) +
      '<tr class="dk-combo"><td colspan="2"><label class="dk-chk">' + groupBox + ' <b>Both one-press buttons: Start VR and Stop VR</b></label><span class="dk-sub">This box is only a shortcut, not a button of its own. It ticks the two buttons below, Start VR and Stop VR. Each does the whole job in one press, which suits a small deck or the Stream Deck Mobile phone app.</span></td></tr>' + buttonRows(combo, picked) + '</table></div>' + ranBanner() +
      (S.sd && S.sd.profileExists ? msg('bad', 'Stream Deck already has a "Dialed VR and iRacing" profile. Delete the old one in Stream Deck first (right-click it in the profile list), or you will end up with two.') : '') +
      (S.installProblem ? msg('bad', S.installProblem) : '') +
      '<p style="margin:14px 0 0"><button class="btn" data-dk="create"' + (busy.create || !sdOpen() || S.installProblem ? ' disabled' : '') + '>' + (busy.create ? 'Making it...' : 'Create my Stream Deck profile') + '</button></p>' +
      (sdOpen() ? '' : msg('bad', 'Open Stream Deck first (step 1). Dialed needs it open to hand it your profile.')) +
      (note && note.where === 'create' ? msg(note.kind, note.text) : '') + '</div>';
  }

  function ranBanner() {
    if (revertAt) return '<div class="aa-warn" id="dkRevert"><b>Do your screens look right?</b> Dialed puts them back in <span id="dkSecs">' + Math.max(0, Math.ceil((revertAt - Date.now()) / 1000)) + '</span> seconds unless you keep them. ' +
      '<p style="margin:10px 0 0"><button class="btn" data-dk="keep">Keep them</button> <button class="ghost" data-dk="putback">Put everything back now</button></p></div>';
    return note && note.where === 'try' ? msg(note.kind, note.text) : '';
  }

  // ---------- after the profile is made: a guided first test, ticked off as Dialed sees it happen ----------
  function seen(verb) {   // what the button did since this profile was made
    var r = P && P.results && P.results[verb];
    if (!r || !P.since || Date.parse(r.Time || r.time) < Date.parse(P.since)) return null;
    return { ok: (r.Ok !== undefined ? r.Ok : r.ok), message: r.Message || r.message || '' };
  }
  function testStep(done, title, detail, failed) {
    return '<li class="' + (done ? 'ok' : failed ? 'no' : '') + '"><b>' + title + '</b><span>' + detail + '</span></li>';
  }
  function madeCard() {
    if (!made) return '';
    var chosen = (made.buttons || S.buttons || []), on = has(chosen, 'vr-start') ? ['vr-start', 'START VR', 'vr-stop', 'STOP VR'] : has(chosen, 'vr-on') ? ['vr-on', 'VR ON', 'vr-off', 'VR OFF'] : null;
    var steps = testStep(!!(P && P.profileSeen), 'Add it to Stream Deck', P && P.profileSeen ? 'Stream Deck has your profile.' : 'Press "Open profile" (or double-click the file in the folder). Stream Deck adds it, and may ask which device to put it on. Dialed ticks this when it appears.');
    if (on) {
      var a = seen(on[0]), z = seen(on[2]);
      steps += testStep(a && a.ok, 'Press ' + on[1] + ' on your deck', a ? (a.ok ? 'Dialed saw it work.' : 'Dialed saw the press, but it did not work: ' + esc(a.message)) : 'Some of your screens turn off. If anything looks wrong, press "Put all my screens back" at the top.', a && !a.ok);
      steps += testStep(z && z.ok, 'Then press ' + on[3], z ? (z.ok ? 'Dialed saw it work. Your screens are back.' : 'Dialed saw the press, but it did not work: ' + esc(z.message)) : 'Your screens come back where you saved them.', z && !z.ok);
    } else steps += testStep(false, 'Press a button on your deck', 'Dialed will tell you here when it sees a press.');
    return '<div class="card aa-answer is-good"><p class="eyebrow">Your profile is ready</p><p class="aa-big" style="font-size:24px">Dialed VR and iRacing</p>' +
      '<ol class="aa-todo">' + steps + '</ol>' +
      (made.dropped ? msg('bad', made.dropped + ' button' + (made.dropped === 1 ? '' : 's') + ' did not fit on this deck. The most useful ones were kept.') : '') +
      '<p class="hint" style="margin:0 0 10px">The buttons keep working when Dialed is closed. If a button ever fails, Windows shows a small notice saying why. Moved Dialed, or changed a screen? Press Create again.</p>' +
      '<p class="aa-actions"><button class="btn" data-dk="import">Open profile</button> <button class="ghost" data-dk="folder">Show the folder</button></p></div>';
  }

  function render() {
    if (!S) { $('dkBody').innerHTML = '<p class="aa-none">Looking at your PC...</p>'; return; }
    var typing = document.activeElement && document.activeElement.id === 'dkModel';
    if (typing) return;
    $('dkBody').innerHTML = safeBar() + strip() + sdCard() + screensCard() + headsetCard() + iracingCard() + buttonsCard() + madeCard() +
      '<div class="card"><details class="aa-more"><summary>Remove the Dialed buttons</summary><div><p class="hint" style="margin:0 0 10px">Removes the Windows tasks and launcher files Dialed made. The Stream Deck profile itself is deleted in the Stream Deck app.</p><button class="ghost" data-dk="remove">Remove the Dialed buttons</button></div></details></div>';
    Array.prototype.forEach.call(document.querySelectorAll('#dkBody [data-indet]'), function (c) { c.indeterminate = true; });
    if (visible() && window.TunerUI) window.TunerUI.setState(S.hasLayout ? 'ready' : '', 'Stream Deck', S.hasLayout ? 'Screens saved' : 'Not set up yet');
  }

  // the deck Stream Deck already knows is the likeliest one, unless the player chose
  function preselectModel() {
    var known = (S.sd && S.sd.models) || [];
    if (!S.modelTouched && known.length && known.indexOf(S.model) < 0) { S.model = known[0]; save(); }
  }
  function refresh() { post({ type: 'deckState' }); }
  function startRevert() {
    stopRevert(); revertAt = Date.now() + 15000;
    revertTimer = setInterval(function () {
      var left = Math.ceil((revertAt - Date.now()) / 1000), el = $('dkSecs');
      if (el) el.textContent = Math.max(0, left);
      if (left <= 0) { stopRevert(); note = { where: 'try', kind: 'bad', text: 'You did not keep them, so Dialed is putting your screens back.' }; busy.restore = true; S.restoring = true; post({ type: 'deckRun', verb: 'vr-off' }); render(); }
    }, 500);
  }
  function stopRevert() { revertAt = 0; if (revertTimer) { clearInterval(revertTimer); revertTimer = null; } }

  // ---------- events ----------
  $('view-deck').addEventListener('click', function (e) {
    var b = e.target.closest('[data-dk]'); if (!b || !S) return;
    var act = b.getAttribute('data-dk');
    if (act === 'layout') { note = null; post({ type: 'deckSaveLayout' }); }
    else if (act === 'pick') post({ type: 'deckPick' });
    else if (act === 'launcher') post({ type: 'deckPickLauncher' });
    else if (act === 'profile') { note = null; post({ type: 'deckSaveProfile', name: b.getAttribute('data-name') }); }
    else if (act === 'try') {
      var id = b.getAttribute('data-verb');
      if (SCREEN_CHANGERS[id] && !window.confirm('This turns some of your screens off. Dialed puts them back unless you press Keep within 15 seconds. Carry on?')) return;
      if ((id === 'vr-start') && !window.confirm('This turns some of your screens off and opens your headset software and SteamVR. Press "Put all my screens back" at the top if anything looks wrong, or try Stop VR. Carry on?')) return;
      if (id === 'vr-stop' && !window.confirm('This closes SteamVR and your headset software, then turns every screen back on. Carry on?')) return;
      if (id.indexOf('iracing-') === 0 && !window.confirm('This closes the iRacing sim (not the launcher), switches its settings and your screens, and opens the launcher if it is not open. If your screens look wrong afterwards, press "Put all my screens back" at the top. Carry on?')) return;
      busy[id] = true; note = null; post({ type: 'deckRun', verb: id, tryit: !!SCREEN_CHANGERS[id] }); render();
    }
    else if (act === 'restore') { note = null; busy.restore = true; S.restoring = true; stopRevert(); post({ type: 'deckRun', verb: 'vr-off' }); render(); }
    else if (act === 'keep') { stopRevert(); post({ type: 'deckKeep' }); note = { where: 'try', kind: 'good', text: 'Kept.' }; render(); }
    else if (act === 'putback') { stopRevert(); note = null; busy.restore = true; S.restoring = true; post({ type: 'deckRun', verb: 'vr-off' }); render(); }
    else if (act === 'create') {
      var chosen = Array.prototype.map.call(document.querySelectorAll('#dkBody [data-btn]:checked'), function (c) { return c.getAttribute('data-btn'); });
      chosen = withoutCovered(chosen);
      if (!chosen.length) { note = { where: 'create', kind: 'bad', text: 'Tick at least one button.' }; render(); return; }
      S.buttons = chosen; S.touched = true; save(); busy.create = true; note = null; made = null; P = null; lastProgress = ''; post({ type: 'deckCreate', model: S.model, buttons: chosen }); render();
    }
    else if (act === 'download') post({ type: 'openUrl', url: 'https://www.elgato.com/us/en/s/downloads' });
    else if (act === 'mobile') post({ type: 'openUrl', url: MOBILE_PAGE });
    else if (act === 'opensd') post({ type: 'deckOpenSd' });
    else if (act === 'import') post({ type: 'deckOpen', path: made && made.path });
    else if (act === 'folder') post({ type: 'deckOpen', path: made && made.folder });
    else if (act === 'remove') { if (window.confirm('Remove the Dialed buttons from Windows?')) post({ type: 'deckRemove' }); }
  });
  $('view-deck').addEventListener('change', function (e) {
    var t = e.target;
    if (!S) return;
    if (t.getAttribute('data-keep')) {
      var k = t.getAttribute('data-keep'), base = k === 'driveKeep' && !(S.driveKeep || []).length ? (S.screens || []).map(function (x) { return x.id; }) : (S[k] || []), list = base.filter(function (x) { return x !== t.value; });
      if (t.checked) list.push(t.value);
      if (!list.length) { t.checked = true; note = { where: 'layout', kind: 'bad', text: 'Keep at least one screen on.' }; render(); return; }
      S[k] = list; save(); render();
    } else if (t.name === 'dkHeadset') { S.headset = { name: t.getAttribute('data-name') || '', path: t.value }; save(); render(); }
    else if (t.id === 'dkSteamVr') { S.useSteamVr = t.checked; save(); render(); }
    else if (t.id === 'dkOpenIr') { S.openIRacing = t.checked; save(); }
    else if (t.id === 'dkModel') {
      S.modelTouched = true; S.model = t.value;
      S.touched = true; S.buttons = pickedIds();   // a smaller deck keeps the most useful of what was picked
      save(); t.blur(); render();
    }
    else if (t.getAttribute('data-group')) {
      var combo = BUTTONS.filter(function (b) { return b.combo && !missing(b); }).map(function (b) { return b.id; });
      var now = pickedIds().filter(function (id) { return !has(combo, id); });
      var before = now.slice();
      if (t.checked) { combo.forEach(function (id) { if (now.length < capacity()) now.push(id); }); }
      var kept2 = withoutCovered(now), gone = before.filter(function (id) { return kept2.indexOf(id) < 0; });
      S.coverNote = gone.length ? 'Unticked ' + gone.map(function (id) { return byId(id).title; }).join(', ') + ', because Start VR and Stop VR already do that.' : '';
      S.touched = true; S.buttons = kept2; save(); render();
    }
    else if (t.getAttribute('data-btn')) {
      var ticked = Array.prototype.map.call(document.querySelectorAll('#dkBody [data-btn]:checked'), function (c) { return c.getAttribute('data-btn'); });
      var kept = withoutCovered(ticked), dropped = ticked.filter(function (id) { return kept.indexOf(id) < 0; });
      S.coverNote = dropped.length ? 'Unticked ' + dropped.map(function (id) { return byId(id).title; }).join(', ') + ', because the one-press button you picked already does that.' : '';
      S.touched = true; S.buttons = kept; save(); render();
    }
  });
  document.querySelector('.rail button[data-view="deck"]').addEventListener('click', function () { setTimeout(function () { refresh(); render(); }, 0); });
  // the software (every 3 s) and, once the profile is made, what has happened since (every 2 s)
  sdPoll = setInterval(function () { if (send && visible()) post({ type: 'deckSoftware' }); }, 3000);
  setInterval(function () { if (send && visible() && made) post({ type: 'deckProgress' }); }, 2000);

  window.TunerDeck = {
    ready: function (post_) { send = post_; document.querySelector('.rail button[data-view="deck"]').hidden = false; },
    message: function (m) {
      if (m.type === 'deckState') {
        var touched = S ? S.touched : false, picked = S ? S.modelTouched : false;
        S = m; S.buttons = (S.buttons || []).slice(); S.touched = touched || S.buttons.length > 0; S.modelTouched = picked;
        preselectModel(); render();
      } else if (m.type === 'deckSoftware') {
        if (S && JSON.stringify(S.sd) !== JSON.stringify(m.sd)) { S.sd = m.sd; preselectModel(); render(); }
      } else if (m.type === 'deckProgress') {
        var key = JSON.stringify(m); if (key === lastProgress) return;
        lastProgress = key; P = m; render();
      }
      else if (m.type === 'deckLayoutSaved') {
        note = m.ok ? { where: 'layout', kind: 'good', text: 'Saved. Your ' + m.count + ' screens are remembered.' } : { where: 'layout', kind: 'bad', text: m.message };
        refresh();
      } else if (m.type === 'deckProfileSaved') {
        note = m.ok ? { where: 'profile', kind: 'good', text: 'Saved your ' + m.name + ' settings.' } : { where: 'profile', kind: 'bad', text: m.message };
        refresh();
      } else if (m.type === 'deckPicked') { if (S) { S.headset = { name: m.name, path: m.path }; save(); render(); } }
      else if (m.type === 'deckLauncher') refresh();
      else if (m.type === 'deckRan') {
        delete busy[m.verb];
        if (m.verb === 'vr-off' && S && S.restoring) {
          S.restoring = false; delete busy.restore;
          note = m.ok ? { where: 'restore', kind: 'good', text: m.message || 'Done. Your screens are back.' } : { where: 'restore', kind: 'bad', text: m.message || 'That did not work. Press the Windows key + P and choose Extend.' };
          refresh(); return;
        }
        if (m.ok) {
          if (SCREEN_CHANGERS[m.verb]) { note = null; startRevert(); }
          else note = { where: 'try', kind: 'good', text: 'Done: ' + m.verb.replace(/-/g, ' ') + '.' + (m.verb.indexOf('iracing-') === 0 || m.verb === 'vr-start' ? ' If your screens look wrong, press "Put all my screens back" at the top.' : '') + (m.verb.indexOf('iracing-') === 0 && m.message ? ' ' + m.message : '') };
        } else note = { where: 'try', kind: 'bad', text: m.message || 'That did not work.' };
        refresh();
      } else if (m.type === 'deckCreated') {
        delete busy.create;
        if (m.ok) { made = m; made.buttons = S && S.buttons ? S.buttons.slice() : []; note = null; } else note = { where: 'create', kind: 'bad', text: m.message };
        render();
        if (m.ok) { var c = $('dkBody').querySelector('.aa-answer'); if (c && c.scrollIntoView) c.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      } else if (m.type === 'deckReverted') { stopRevert(); delete busy.restore; note = { where: 'restore', kind: 'good', text: 'You did not keep the change, so Dialed put your screens back.' }; refresh();
      } else if (m.type === 'deckRemoved') { made = null; P = null; note = { where: 'create', kind: 'good', text: 'The Dialed buttons were removed from Windows.' }; render(); }
    }
  };
})();
