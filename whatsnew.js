/* "What's new" window: shown once after Dialed updates to a new version, never to someone opening it for the first time (they get the tour).
   Edit ITEMS when a release has something worth telling people about. The window opens when version.json's number differs from the one last seen. */
(function (root) {
  'use strict';
  var KEY = 'dialed.whatsNewSeen';
  // The release these notes describe. Change it (and ITEMS) only when there is something new to tell people; small fixes in between do not reopen the window.
  var RELEASE = '1.3.0';
  var TITLE = 'What\'s new in Dialed';
  // The big banner at the top: set to null for a release with nothing to headline. `sim` picks the logo (read from the player's own Steam folder, so it is skipped if missing).
  var HERO = { sim: 'lmu', title: 'New: Le Mans Ultimate in VR', sub: 'The most requested feature since Dialed launched. Choose LMU and VR headset on the start screen, and Dialed tunes LMU for your headset while your monitor graphics stay as they are.' };
  var ITEMS = [
    ['Le Mans Ultimate in VR', 'Choose LMU and VR headset on the start screen. Dialed keeps your monitor and VR graphics apart and swaps them for you, so tuning one never changes the other. Keep LMU\'s window visible on your monitor while you capture. Tested on a Pimax Dream Air only, so please use Share my result after each round.'],
    ['Start LMU in VR', 'Starts LMU with Steam\'s OpenXR option. With a Pimax headset it waits for Pimax Home first, because Pimax closes a game that starts while Home is still loading.'],
    ['Better order for processor-limited PCs (iRacing)', 'Your shared results now cover 321 rounds. Object detail, night shadow maps and sky update rate come first when the processor is the limit. Static shadow resolution no longer does, because its gains did not hold up.'],
    ['Right frame rate on multi-screen setups', 'On some PCs the sim draws to a second window or screen at the same time, and mixing the two made the frame rate read far too low. Dialed now measures only the one you race on.'],
    ['Fairer results', 'A round only counts as better or worse when your 1% low moves by at least one whole frame per second. Dialed also tells you when your starting numbers have moved since the last round.'],
    ['Stuck at a low frame rate?', 'If you are still under 35 FPS after two rounds of small gains, Dialed says what will make a real difference instead of suggesting more single settings.'],
    ['Captures that explain themselves', 'If a capture records nothing, Dialed now says why. It also clears a leftover capture that used to block new ones until you restarted your PC.']
  ];

  // pure: should the window open?
  function shouldShow(seenVersion, current, tourSeen) {
    if (!current) return false;
    if (!tourSeen) return false;                 // a first-time user sees the tour, not a list of changes they never knew about
    return seenVersion !== current;
  }
  var api = { shouldShow: shouldShow, ITEMS: ITEMS };
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }
  if (typeof document === 'undefined') return;

  var $ = function (id) { return document.getElementById(id); };
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* shown again next time, which is harmless */ } }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  var version = null, newUser = get('dialed.tourSeen') !== '1';   // decided at load: someone who is about to see the tour must never get this window straight after it
  function open() {
    $('wnTitle').textContent = TITLE + (version ? ' (version ' + version + ')' : '');
    var hero = $('wnHero');
    if (hero) {
      hero.hidden = !HERO;
      if (HERO) {
        $('wnHeroT').textContent = HERO.title; $('wnHeroS').textContent = HERO.sub;
        var logo = root.TunerLogos && root.TunerLogos[HERO.sim], img = $('wnHeroLogo');
        if (logo) { img.src = logo; img.hidden = false; } else img.hidden = true;
      }
    }
    $('wnList').innerHTML = ITEMS.map(function (i) { return '<li><b>' + esc(i[0]) + '</b><span>' + esc(i[1]) + '</span></li>'; }).join('');
    $('whatsnew').hidden = false; $('wnOk').focus({ preventScroll: true }); $('wnList').parentNode.scrollTop = 0;
  }
  function close() { $('whatsnew').hidden = true; if (version) set(KEY, version); }
  function ready() { return (!$('tour') || $('tour').hidden) && (!$('intro') || $('intro').hidden); }
  function attempt(tries) {
    if (newUser) { if (version && !get(KEY)) set(KEY, version); return; }
    if (!ready() && tries < 20) { setTimeout(function () { attempt(tries + 1); }, 1500); return; }
    if (ready() && shouldShow(get(KEY), version, true)) open();
  }
  if ($('whatsnew')) {
    $('wnOk').addEventListener('click', close);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('whatsnew').hidden) close(); });
    version = RELEASE; setTimeout(function () { attempt(0); }, 3200);
    var link = document.querySelector('[data-whatsnew]'); if (link) { link.hidden = false; link.addEventListener('click', function () { if (version) open(); }); }
  }
  root.TunerWhatsNew = { open: open };
})(typeof self !== 'undefined' ? self : this);
