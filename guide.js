/* Makes the screens easier to follow, without changing what any of them does: a "how it works" strip, one "next step"
   box that always says what to do now, plain-English explanations, and the less-used boxes folded away.
   It only rearranges what is already on the page (every id stays), and loads last. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var app = window.TunerApp;
  if (!app || !$('view-setup')) return;
  var KEY = 'dialed.folds';
  var folds = {};
  try { folds = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { /* defaults */ }
  function remember(id, open) { folds[id] = open; try { localStorage.setItem(KEY, JSON.stringify(folds)); } catch (e) { /* this session only */ } }
  function el(tag, cls, html) { var n = document.createElement(tag); if (cls) n.className = cls; if (html !== undefined) n.innerHTML = html; return n; }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  // a <details> whose open or closed state is remembered
  function details(id, title, open) {
    var d = el('details', 'g-fold'), s = el('summary');
    s.innerHTML = title;
    d.appendChild(s);
    d.open = folds[id] !== undefined ? folds[id] : !!open;
    d.addEventListener('toggle', function () { remember(id, d.open); });
    return d;
  }
  function moveInto(d, nodes) { var body = el('div', 'g-body'); nodes.forEach(function (n) { if (n) body.appendChild(n); }); d.appendChild(body); return d; }
  // fold a whole card: its small heading becomes the line you click
  function foldCard(card, id, hint, open) {
    if (!card) return;
    var head = card.querySelector(':scope > .eyebrow');
    if (!head) return;
    var d = details(id, '<span class="eyebrow">' + head.innerHTML + '</span>' + (hint ? '<span class="g-hint">' + hint + '</span>' : ''), open);
    // the badge count is filled in by id, so keep the real element rather than a copy
    var live = head.querySelector('[id]');
    if (live) { var s = d.querySelector('summary .eyebrow'); s.innerHTML = ''; while (head.firstChild) s.appendChild(head.firstChild); }
    head.remove();
    moveInto(d, Array.prototype.slice.call(card.childNodes));
    card.appendChild(d);
    card.classList.add('g-folded');
  }
  function steps(list) {
    return el('ol', 'aa-how', list.map(function (s, i) { return '<li><i>' + (i + 1) + '</i><b>' + s[0] + '</b><span>' + s[1] + '</span></li>'; }).join(''));
  }
  var WORDS = '<dl class="aa-words">' +
    '<dt>Average FPS</dt><dd>Frames drawn each second, on average. Higher is better.</dd>' +
    '<dt>1% low FPS</dt><dd>Your frame rate in the slowest moments, which is what you feel as hesitation. Higher is better.</dd>' +
    '<dt>What is limiting you</dt><dd>The part of your PC holding the frame rate back: processor, graphics card or your own frame rate limit.</dd>' +
    '<dt>Graphics memory</dt><dd>How full your graphics card\'s own memory got. Nearly full causes stutter.</dd>' +
    '<dt>Stutters</dt><dd>Sudden single frames that take far longer than the rest. Fewer is better.</dd>' +
    '<dt>Gain and Look</dt><dd>Gain is how much load a change takes off. Look is how much you will notice it. A lot of gain and little look is the best kind.</dd></dl>';

  // ---------- Graphics setup ----------
  var setup = $('view-setup'), first = $('simNote');
  setup.insertBefore(steps([['Capture your frame rate', 'Race as usual and press the hotkey. Three captures are best.'],
    ['Say what you want', 'Smoothness, balanced or eye candy. Then press Analyse.'],
    ['Apply and check', 'Try a few changes, capture again, keep what helps.']]), first);
  var next = el('div', 'g-next');
  next.id = 'gNext';
  next.setAttribute('role', 'status');
  setup.insertBefore(next, first);

  // what the sim's note says matters, but not on every visit
  var noteFold = details('simNote', 'How Dialed handles this sim\'s settings', false);
  setup.insertBefore(noteFold, first);
  noteFold.appendChild(first);
  noteFold.classList.add('g-note');

  foldCard($('testCard'), 'testCard', 'Which track and conditions to use', true);

  var cap = $('appPanel');
  if (cap) {
    var warn = cap.querySelector('.reminder'), busy = $('busyNow');
    var short = el('div', 'reminder', '<b>Close other programs before you capture</b>, especially browsers, recording tools and overlays. ');
    short.appendChild(busy);
    var after = cap.querySelectorAll('.reminder')[1], hint = after ? after.nextElementSibling : null, folders = $('openCaps') ? $('openCaps').parentNode : null;
    var why = el('p', 'hint', 'That means OBS, Chrome and other browsers, Discord, overlays, and anything in the small icons by the clock. Background programs are the most common cause of stutter and they skew your results. (To measure what one of them costs, use App Analyser.)');
    cap.insertBefore(short, warn);
    warn.remove();
    cap.appendChild(moveInto(details('capHelp', 'How capturing works, and where your files are', false), [why, after, hint, folders]));
  }
  foldCard($('prefsCard'), 'prefsCard', 'Optional: helps Dialed fit its advice to how you race', false);
  foldCard($('profCard'), 'profCard', 'Optional: save settings under a name and switch between them', false);

  // ---------- Results ----------
  var results = $('results'), sum = $('sumCard');
  var todo = el('div', 'g-next');
  todo.id = 'gResult';
  results.insertBefore(todo, results.firstChild);
  sum.appendChild(moveInto(details('words', 'What do these numbers mean?', false), [el('div', '', WORDS)]));

  // ---------- History ----------
  var empty = $('historyEmpty');
  var go = el('p', '', '<button class="ghost" data-g="setup">Go to Graphics setup</button>');
  go.style.margin = '14px 0 0';
  empty.appendChild(go);
  foldCard($('tidyCard'), 'tidyCard', 'Optional: gather loose backup files', false);
  foldCard($('badgeCard'), 'badgeCard', 'Earned as you tune', false);

  // ---------- About: the long row of buttons, grouped ----------
  var about = document.querySelector('#view-about .card.about'), row = about && about.querySelector('p:last-child');
  if (row) {
    var groups = [['Learn', ['[data-tour]', '[data-whatsnew]', '[data-intro]']], ['Help and ideas', ['[data-report]', '[data-suggest]']],
      ['Options', ['#shortcutBtn', '[data-autoshare]', '[data-cele]']], ['Keep in touch', ['[data-news]', '[data-tip]']]];
    var grid = el('div', 'g-groups');
    groups.forEach(function (g) {
      var col = el('div', 'g-group', '<h4>' + g[0] + '</h4>');
      g[1].forEach(function (q) { var b = row.querySelector(q); if (b) col.appendChild(b); });
      grid.appendChild(col);
    });
    about.insertBefore(grid, row);
    row.className = 'g-rest';   // keeps the shortcut message, and any button added later
  }
  [['updatesCard', 'about-updates'], ['appearCard', 'about-appear'], ['trayCard', 'about-tray']].forEach(function (c) {
    var card = $(c[0]), long = card && card.querySelector(':scope > p.hint');
    if (!long) return;
    var d = moveInto(details(c[1], 'More about this', false), []);
    card.insertBefore(d, long);
    d.querySelector('.g-body').appendChild(long);
  });

  // ---------- the next step ----------
  function sim() { return app.state.sim; }
  function hotkey() { return (window.TunerHost && window.TunerHost.hotkeyText) || 'the capture hotkey'; }
  function box(title, text, button) {
    return '<div><span class="g-label">Your next step</span><b>' + title + '</b><p>' + text + '</p></div>' + (button || '');
  }
  function button(act, label) { return '<button class="g-go" data-g="' + act + '">' + label + '</button>'; }
  function nextStep() {
    var s = app.state, n = s.caps.length, host = window.TunerHost;
    var windows = !!(window.chrome && window.chrome.webview);
    if (host && host.phase === 'countdown') return box('Get ready', 'Recording is about to start. Get back in the car.');
    if (host && host.phase === 'recording') return box('Recording now', 'Keep driving until you hear the end sound.');
    if (!s.ini) return box('Dialed needs your ' + esc(s.sim.name) + (s.sim.files.length > 1 ? ' settings files' : ' settings file'),
      windows ? 'Start the game once so it creates them, or drop them into the box below.' : 'Drop ' + (s.sim.files.length > 1 ? 'them' : 'it') + ' into the box below.', button('file', 'Show me where'));
    if (!n) return windows ? box('Take your first capture', 'Start ' + esc(s.sim.name) + ', get on track with a full field, then press <b>' + esc(hotkey()) + '</b>.', button('capture', 'Capture settings'))
      : box('Add your captures', 'Drop your PresentMon files into the box below.', button('captures', 'Show me where'));
    var done = $('results') && !$('results').hidden;
    if (n < 3 && !done) return box(n + (n === 1 ? ' capture' : ' captures') + ' ready', 'One or two more give firmer advice. Use the same track, car and field.', button('analyse', 'Analyse now'));
    return done ? box('Your results are ready', 'See what to change, or capture again to compare.', button('results', 'See results'))
      : box(n + ' captures ready', 'Choose what you want most below, then analyse.', button('analyse', 'Analyse my settings'));
  }
  function resultStep() {
    var apply = $('apply'), none = !$('noChanges').hidden;
    if (none) return box('Nothing needs changing for this goal', 'Choose a different priority in Graphics setup if you want more suggestions.', button('setup', 'Graphics setup'));
    if (!apply || apply.disabled || $('changesCard').hidden) return box('Read your results', 'Your numbers are below.');
    return box('Try the changes that are ticked', 'They are listed best first. Your old settings are backed up, so you can always go back.', button('changes', 'Show me the changes'));
  }
  var last = { next: '', result: '' };
  function update() {
    var a = nextStep();
    if (a !== last.next) { next.innerHTML = a; last.next = a; }
    if (!results.hidden) { var b = resultStep(); if (b !== last.result) { todo.innerHTML = b; last.result = b; } }
    chip();
  }
  // the little status box in the sidebar, for the screens that have no capture status of their own
  function chip() {
    var ui = window.TunerUI;
    if (!ui || (window.TunerHost && window.TunerHost.phase)) return;
    if (!$('view-pc').hidden) ui.setState('', 'PC check', 'Reads only, changes nothing');
    else if (!$('view-history').hidden) { var r = app.Store.load().length; ui.setState(r ? 'ready' : '', r ? r + (r === 1 ? ' round saved' : ' rounds saved') : 'No rounds yet', 'All sims'); }
    else if (!$('view-about').hidden) ui.setState('', 'About Dialed', 'Everything runs on your PC');
  }

  function scrollTo(id) { var t = $(id); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-g]') : null;
    if (!b) return;
    var act = b.getAttribute('data-g');
    if (act === 'analyse') $('run').click();
    else if (act === 'file') scrollTo('iniPanel');
    else if (act === 'capture') scrollTo('appPanel');
    else if (act === 'captures') scrollTo('capCard');
    else if (act === 'changes') scrollTo('changesCard');
    else if (act === 'results') window.TunerUI.show('results');
    else if (act === 'setup') window.TunerUI.show('setup');
  });

  window.TunerGuide = { update: update };
  // results appear and captures arrive from several places, so look again after anything the player or the program does
  document.addEventListener('change', update);
  new MutationObserver(function () { setTimeout(update, 0); }).observe($('results'), { attributes: true, attributeFilter: ['hidden'] });
  setInterval(update, 1000);
  update();
})();
