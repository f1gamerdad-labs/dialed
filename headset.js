/* Dialed - the headset software's own frame figures, shown next to a VR capture.
   The Windows app reads them for the capture's seconds (HeadsetLog in app\LmuVr.cs). Only Pimax so far: its runtime log has about one line a
   second for each program drawing to the headset, e.g.
     [26-12-20 17:34:02.104][23020][info][PSRV] 26584 Normal rendering fps:(a:35.984196,c:71.999129) Missed:(a:0,c:0,bl:0) Stale:(a:0) Discard:(a:0) GPU: 28% CPU: 24%
   a = frames the game delivered that second, c = frames the headset showed (motion smoothing fills the difference).
   Normally these are shown for comparison only: the verdict comes from the capture (PresentMon). LMU in OpenXR is measured through its
   desktop mirror window, which it presents once per headset frame, but only while that window can be seen: covered or minimised, it gets a
   few frames a second. Then capture() builds the capture from these lines instead, one figure a second (core.secondsCapture). */
(function (root) {
  var LINE = /\]\[PSRV\]\s+(\d+)\s+(\w+)\s+rendering fps:\(a:([\d.]+),c:([\d.]+)\)(?:\s+Missed:\(a:(\d+),c:(\d+)(?:,bl:(\d+))?\))?(?:.*?GPU:\s*(\d+)%)?(?:.*?CPU:\s*(\d+)%)?/;

  function parse(lines) {
    var out = [];
    (lines || []).forEach(function (l) {
      var m = LINE.exec(l);
      if (!m) return;
      out.push({ pid: +m[1], state: m[2], app: parseFloat(m[3]), shown: parseFloat(m[4]), missedApp: +(m[5] || 0), missedShown: +(m[6] || 0),
        gpu: m[8] !== undefined ? +m[8] : NaN, cpu: m[9] !== undefined ? +m[9] : NaN });
    });
    return out;
  }

  function avg(a) { return a.length ? a.reduce(function (s, x) { return s + x; }, 0) / a.length : NaN; }

  function summarise(lines) {
    var s = parse(lines);
    if (!s.length) return null;
    var app = s.map(function (x) { return x.app; }), gpu = s.map(function (x) { return x.gpu; }).filter(function (x) { return !isNaN(x); });
    return {
      seconds: s.length,
      appAvg: avg(app),
      appLow: Math.min.apply(null, app),
      shownAvg: avg(s.map(function (x) { return x.shown; })),
      missed: s.reduce(function (t, x) { return t + x.missedApp; }, 0),
      warnings: s.filter(function (x) { return x.state !== 'Normal'; }).length,
      gpuAvg: gpu.length ? avg(gpu) : NaN
    };
  }

  // The capture to analyse from what the Windows app sent back: PresentMon's frames (text) and the headset software's lines for the same
  // seconds (headset: { source, lines }, or null). The headset log stands in when it covers at least 30 seconds and PresentMon either has too
  // few frames or ran at under half the game's rate in the log: then the window PresentMon measures was hardly updating.
  // opts.vrMirror: this sim is in VR and measured through its desktop mirror window; opts.simName names it in messages;
  // opts.window: { hiddenSeconds, seconds, reason } when the Windows app saw the game's window covered or minimised during the capture.
  var MIN_SECONDS = 30;
  // Why the window was hardly updating, as far as the Windows app could tell, e.g. " (it was covered by Dialed for 58 of 60 seconds)".
  function windowWhy(w) { return w && w.hiddenSeconds > 0 ? ' (it was ' + w.reason + ' for ' + w.hiddenSeconds + ' of ' + w.seconds + ' seconds)' : ''; }
  function keepInView(sim) { return 'Move Dialed and other windows off ' + sim + '\'s window on the monitor, or click ' + sim + ', then capture again.'; }
  function capture(core, text, name, headset, opts) {
    opts = opts || {};
    var s = headset && headset.lines ? parse(headset.lines) : [], src = (headset && headset.source) || 'headset', sim = opts.simName || 'the game';
    var cap = null, err = null;
    try { cap = core.parseCapture(text, name); } catch (e) { err = e; }
    if (s.length >= MIN_SECONDS) {
      var logAvg = avg(s.map(function (x) { return x.app; }));
      var capAvg = cap ? 1000 * cap.ft.length / cap.ft.reduce(function (t, x) { return t + x; }, 0) : NaN;
      if (!cap || capAvg < logAvg / 2)
        return core.secondsCapture(name, s.map(function (x) { return x.app; }), { headset: headset, source: src, mirrorFrames: cap ? cap.ft.length : (err && err.frames) || 0, window: opts.window || null, simName: sim });
      return cap;
    }
    if (cap) return cap;
    if (err && err.tooFew && opts.vrMirror)
      throw new Error('This capture got only ' + err.frames + ' frames from ' + sim + '. In VR, Dialed measures ' + sim + ' through its window on the monitor, and ' + sim +
        ' hardly updates that window while it cannot be seen' + windowWhy(opts.window) + '. ' + keepInView(sim) +
        (s.length ? ' (The ' + src + ' log had only ' + s.length + ' seconds of ' + sim + ' for this capture, too few to stand in.)' : ''));
    throw err;
  }

  // Pimax's own "missed" count and GPU figure are kept in summarise() but not shown: at a chosen half rate the runtime counts every frame the
  // game leaves to motion smoothing as missed, and its GPU figure did not match PresentMon's in the 20 Dec tests.
  function sentence(h) {
    var t = 'game ' + h.appAvg.toFixed(1) + ' fps on average (lowest second ' + h.appLow.toFixed(1) + '), headset showing ' + h.shownAvg.toFixed(1);
    t += h.warnings ? ', ' + h.warnings + ' of ' + h.seconds + ' seconds flagged by the headset software' : ' over ' + h.seconds + ' seconds, none flagged by the headset software';
    return t;
  }

  // One line for the results page, from the captures that carry headset figures. Empty when none do.
  function line(caps) {
    var bySec = (caps || []).filter(function (c) { return c && c.perSecond && c.headset && c.headset.lines; });
    if (bySec.length) {   // the figures above came from this log: say so, and what it cannot show
      var all = summarise([].concat.apply([], bySec.map(function (c) { return c.headset.lines; })));
      var c0 = bySec[0], sim = c0.simName || 'the game';
      return 'Measured from the ' + (c0.headset.source || 'headset') + ' runtime log, one figure a second: ' + sim + '\'s window on the monitor was hardly updating during this capture' + windowWhy(c0.window) +
        ', so the capture could not count its frames. The headset showed ' + all.shownAvg.toFixed(1) + ' fps on average' + (all.warnings ? ', and the headset software flagged ' + all.warnings + ' of ' + all.seconds + ' seconds' : '') +
        '. Stutters shorter than a second do not show in these figures. Keep ' + sim + '\'s window in view next time (move Dialed off it, or click ' + sim + ') and the capture counts every frame.';
    }
    var withH = (caps || []).filter(function (c) { return c && c.headset && c.headset.lines; })
      .map(function (c) { return { name: c.name, src: c.headset.source || 'headset', h: summarise(c.headset.lines) }; })
      .filter(function (x) { return x.h; });
    if (!withH.length) return '';
    var src = withH[0].src;
    var body = withH.length === 1 ? sentence(withH[0].h) : withH.map(function (x) { return x.name + ': ' + sentence(x.h); }).join('; ');
    return src + ' runtime log for the same seconds: ' + body + '. For comparison only; the verdict comes from the capture.';
  }

  var api = { parse: parse, summarise: summarise, line: line, capture: capture, windowWhy: windowWhy, MIN_SECONDS: MIN_SECONDS };
  root.TunerHeadset = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
