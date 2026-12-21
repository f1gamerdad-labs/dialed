/* Dialed - Le Mans Ultimate VR settings table.
   Used while LMU is tuned for VR: the video file is UserData\Config_DX11_VR.ini (same format as Config_DX11.ini), and the Graphic Options
   in player\Settings.JSON are the VR graphics set, which the Windows app swaps in and out (LmuSets in app\LmuVr.cs), so the monitor set never changes.

   It starts from the LMU table (same keys) and then:
     - puts the settings that mattered most in the headset tests first, in this order (from the 20 Dec 2026 tests on a Pimax Dream Air with an
       8 GB card: graphics memory was the ceiling, and MSAA, shadows, reflections, opponent detail, visible cars and textures were the levers):
       MSAA, shadows, environment reflections, road reflections, opponent car detail, visible cars, texture detail,
     - never lowers MSAA below 2x (Off looked "very pixelated" in the headset) and never raises it,
     - never lowers render scale below 0.8 (the headset software's own resolution setting is the better control),
     - keeps motion blur never raised, as on a monitor.
   Never touched (not in this table): upscaling and its sharpness, the VR mirror, resolution and window settings, and the VR-only keys in
   Settings.JSON (VR HUD and menu depth and size, IPD scale, projection mode, hidden area mask). */
(function (root) {
  var isNode = typeof module === 'object' && module.exports;
  var flat = isNode ? require('./settings-table-lmu.js') : root.SETTINGS_TABLE_LMU;

  var ORDER = { 'MSAA': 1, 'Shadows': 2, 'Environment Reflections': 3, 'Road Reflections': 4, 'Opponent Detail': 5, 'Max Visible Vehicles': 6, 'Texture Detail': 7 };

  var settings = flat.settings.map(function (s) {
    var c = {}; Object.keys(s).forEach(function (k) { c[k] = s[k]; });
    delete c.proven; delete c.proof; delete c.weak;   // any shared-results ranking comes from monitor rounds only
    if (ORDER[c.key]) c.order = ORDER[c.key];
    if (c.key === 'MSAA') { c.min = 2; c.noRaise = true; }
    if (c.key === 'RenderScale') c.min = 0.8;
    return c;
  });

  var table = {
    testedAgainst: '',            // no "Settings table" line, as for LMU on a monitor
    updated: '2026-12-20',
    vr: true,
    ordered: true,               // core.recommend puts settings with an "order" first, in that order
    orderWhy: 'This was one of the first settings to lower in Dialed\'s LMU VR tests.',
    // The order came from headset tests where graphics memory and the graphics card were the ceiling. With the processor as the limit (traffic
    // on a full grid, 20 Dec: the graphics card busy 14 ms of a 40 ms frame), the usual estimates rank the settings instead: visible cars first.
    orderFor: ['gpu', 'vram'],
    orderNote: 'The processor is the limit here, so these are ranked by how much they take off the processor: fewer visible cars and lower opponent detail come first. The VR order from Dialed\'s headset tests is for when the graphics card or its memory is the limit.',
    settings: settings
  };
  root.SETTINGS_TABLE_LMU_VR = table;
  if (isNode) module.exports = table;
})(typeof self !== 'undefined' ? self : this);
