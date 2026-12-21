/* The sims this app supports. Each profile says where a sim keeps its settings, how to read and safely change them,
   which process to capture, and which settings table to use. Everything else (capture, diagnosis, priorities, rounds,
   history, backups) is shared. To add a sim: add a profile here and a settings table for it. */
(function (root) {
  var isNode = typeof module === 'object' && module.exports;
  var core = isNode ? require('./core.js') : root.TunerCore;
  var tIR = isNode ? require('./settings-table.js') : root.SETTINGS_TABLE;
  var tLMU = isNode ? require('./settings-table-lmu.js') : root.SETTINGS_TABLE_LMU;
  var tAMS2 = isNode ? require('./settings-table-ams2.js') : root.SETTINGS_TABLE_AMS2;
  var tAC = isNode ? require('./settings-table-ac.js') : root.SETTINGS_TABLE_AC;
  var tACC = isNode ? require('./settings-table-acc.js') : root.SETTINGS_TABLE_ACC;
  var tBEAMNG = isNode ? require('./settings-table-beamng.js') : root.SETTINGS_TABLE_BEAMNG;
  var tRF2 = isNode ? require('./settings-table-rf2.js') : root.SETTINGS_TABLE_RF2;
  var tPMR = isNode ? require('./settings-table-pmr.js') : root.SETTINGS_TABLE_PMR;
  var tRR = isNode ? require('./settings-table-raceroom.js') : root.SETTINGS_TABLE_RACEROOM;
  var tEVO = isNode ? require('./settings-table-evo.js') : root.SETTINGS_TABLE_EVO;
  var tACR = isNode ? require('./settings-table-acrally.js') : root.SETTINGS_TABLE_ACRALLY;
  var tIRVR = isNode ? require('./settings-table-iracing-vr.js') : root.SETTINGS_TABLE_IRACING_VR;
  var tLMUVR = isNode ? require('./settings-table-lmu-vr.js') : root.SETTINGS_TABLE_LMU_VR;

  // ---------- iRacing ----------
  var iracing = {
    id: 'iracing', name: 'iRacing', short: 'iRacing',
    process: 'iRacingSim64DX11.exe',
    steamAppId: null,
    table: tIR,
    vrTable: tIRVR,   // used while the OpenXR file is the one loaded
    files: [{
      id: 'main', name: 'rendererDX11Monitor.ini', label: 'iRacing graphics file',
      hint: 'Found in Documents\\iRacing. Use the file that was active when you made the captures.',
      sections: ['Graphics Options', 'Replay Graphics', 'OpenXR'],
      match: function (n) { return /^renderer.*\.ini$/i.test(n) && !/OpenVR/i.test(n) && (iracing.vrEnabled || !/OpenXR/i.test(n)); },
      parse: function (t) { return core.parseIni(t); },
      patch: function (t, changes, section) { return core.patchIni(t, changes, section); }
    }],
    modes: [
      { id: 'driving', label: 'Driving', section: 'Graphics Options', hint: 'Capture while driving on track. Changes go to your normal driving settings.' },
      { id: 'replay', label: 'Replay', section: 'Replay Graphics', hint: 'Capture while a replay is playing. Changes go to the replay settings only, so your driving settings stay as they are.' }
    ],
    // VR (switched on by the Windows app): the OpenXR file can be chosen; the OpenVR file never can.
    vrEnabled: false,
    isVrFile: function (n) { return /OpenVR/i.test(n) || (!iracing.vrEnabled && /OpenXR/i.test(n)); },
    isVrActiveFile: function (n) { return iracing.vrEnabled && /OpenXR/i.test(n); },
    note: '<b>Driving and replays are separate in iRacing.</b> Pick Driving or Replay below: changes only affect the one you pick, and your other settings stay as they are.',
    scopeLine: function (mode) { return 'These changes go to your ' + (mode.id === 'replay' ? 'replay' : 'driving') + ' settings only.'; },
    scopeOf: function (c) { return c.section === 'Replay Graphics' ? 'Changes your replay settings' : 'Changes your driving settings'; },
    capInfo: null, // core's default is iRacing's
    scenarios: [
      '<b>Daytona road course</b> with a full multiclass field, at dusk or night: lots of cars, lights and long sight lines.',
      '<b>Porsche 911 GT3 Cup in the rain</b> on a track with rain enabled: spray, wet reflections and a tight pack.',
      '<b>Hockenheim</b> race start with a full grid: the stadium section with grandstands is one of the heaviest spots.',
      '<b>Long Beach</b> street circuit: walls, grandstands and crowds close to the track.',
      'Use an <b>AI race or a busy hosted session</b>, not Test Drive: an empty track hides most of the load. For Replay, capture the start of a busy race replay.'
    ],
    captureHint: 'Capture 60 seconds on track with a full field, same track and car each time. On a long track, choose 120 or 150 seconds so the capture covers a whole lap.',
    requiredFiles: ['main']
  };

  // ---------- Le Mans Ultimate ----------
  function lmuCapInfo(ini) {
    var g = ini['Graphic Options'] || {}, v = ini['COMPONENTS'] || {};
    var cap = parseFloat(g['Max Framerate']); cap = cap > 0 ? cap : NaN;
    var refresh = parseFloat(v['VideoRefreshRate']);
    if (parseFloat(v['VSyncMode']) > 0 && refresh > 0) cap = isFinite(cap) ? Math.min(cap, refresh) : refresh;
    return { cap: cap, refresh: refresh };
  }
  // LMU in VR: advice for things Dialed does not change (it never changes the headset software). d is the diagnosis.
  function lmuVrNotes(ini, d) {
    var out = [], g = (ini && ini['Graphic Options']) || {};
    if (d && d.limiter === 'cap' && d.gpuHeadroom && d.vram === 'ok')
      out.push('You are holding your headset target with graphics card time to spare, and graphics memory is not full. In VR the best use of that is a sharper image: raise the per-app resolution or image quality for LMU one step in your headset software (in Pimax Play: Settings, Image/Performance, Custom application configuration), then capture again.');
    if (g['VR Enable Hidden Area Mask'] !== undefined && parseFloat(g['VR Enable Hidden Area Mask']) === 0)
      out.push('VR hidden area mask is off in LMU. LMU says turning it on may improve VR performance, because it skips the parts of the image the lenses never show. It is in Settings.JSON as "VR Enable Hidden Area Mask"; Dialed leaves it to you.');
    return out;
  }
  var lmu = {
    id: 'lmu', name: 'Le Mans Ultimate', short: 'LMU',
    process: 'Le Mans Ultimate.exe',
    steamAppId: '2399420',
    table: tLMU,
    vrTable: tLMUVR,  // used while Config_DX11_VR.ini is the video file loaded
    files: [
      {
        id: 'video', name: 'Config_DX11.ini', label: 'LMU video settings', rel: 'UserData\\Config_DX11.ini',
        hint: 'In the LMU folder under UserData. (Not the _VR one.)',
        sections: ['COMPONENTS'],
        match: function (n) { return /^Config_DX11\.ini$/i.test(n) || (lmu.vrEnabled && /^Config_DX11_VR\.ini$/i.test(n)); },
        parse: function (t) { return core.parseLmuIni(t); },
        patch: function (t, changes, section) { return core.patchLmuIni(t, changes, section); }
      },
      {
        id: 'graphics', name: 'Settings.JSON', label: 'LMU graphics options', rel: 'UserData\\player\\Settings.JSON',
        hint: 'In the LMU folder under UserData\\player.',
        sections: ['Graphic Options'],
        match: function (n) { return /^Settings\.json$/i.test(n); },
        parse: function (t) { return core.parseLmuJson(t); },
        patch: function (t, changes, section) { return core.patchLmuJson(t, changes, section); }
      }
    ],
    modes: [{ id: 'driving', label: 'Driving', section: 'Graphic Options', hint: 'Capture while driving on track. The changes also apply to replays, because LMU uses one set of graphics settings for both.' }],
    // VR (switched on by the Windows app, since 1.3.0): Config_DX11_VR.ini takes the video file's place, and the Windows app swaps LMU's shared
    // Graphic Options between a monitor set and a VR set (app\LmuVr.cs), so tuning one never changes the other.
    vrEnabled: false,
    isVrFile: function (n) { return /_VR/i.test(n) && !(lmu.vrEnabled && /^Config_DX11_VR\.ini$/i.test(n)); },
    isVrActiveFile: function (n) { return lmu.vrEnabled && /^Config_DX11_VR\.ini$/i.test(n); },
    // In OpenXR LMU presents its desktop mirror window once per headset frame, so PresentMon measures it through that window, but LMU hardly
    // updates a window that cannot be seen (20 Dec: 32 frames in 60 s with Dialed over it, every frame with it in view)
    vrMirror: true,
    vrFileName: 'Config_DX11_VR.ini',
    // names only the files the ticked changes write: video keys (COMPONENTS) go to Config_DX11_VR.ini, Graphic Options to the VR graphics set
    vrScopeLine: function (changes) {
      var video = (changes || []).some(function (c) { return c && c.section === 'COMPONENTS'; });
      var set = (changes || []).some(function (c) { return c && c.section !== 'COMPONENTS'; });
      return 'These changes go to ' + (video && set ? 'LMU\'s VR video file (Config_DX11_VR.ini) and your VR graphics set'
        : video ? 'LMU\'s VR video file (Config_DX11_VR.ini)' : 'your VR graphics set') + '. Your monitor graphics stay as they are.';
    },
    // shown on the start screen in place of the general VR note (index.html #startVrNote) when LMU and VR are chosen
    vrStartNote: '<b>LMU in VR:</b> Dialed keeps your monitor and VR graphics apart and swaps them for you, because LMU shares one set of graphics options between the two. ' +
      'Keep LMU\'s window visible on your monitor while you capture. Tested on a Pimax Dream Air only: other headsets should work, but the results can\'t be guaranteed. ' +
      'Please use Share my result after each round.',
    vrNotes: lmuVrNotes,
    note: '<b>Driving and replays use the same settings in LMU.</b> Unlike iRacing, LMU has no separate replay graphics, so every change you apply affects both. ' +
      'A few settings only matter in replays or the garage (for example Replay Extra Visible Vehicles); this tool leaves those alone.',
    scopeLine: function () { return 'LMU has one set of graphics settings, so every change below applies to both driving and replays.'; },
    scopeOf: function (c) { return c.scope === 'replay' ? 'Changes replays only' : 'Changes driving and replays'; },
    capInfo: lmuCapInfo,
    scenarios: [
      '<b>Le Mans at night in the rain</b> with a full Hypercar, LMP2 and GT3 AI grid: the heaviest test LMU has.',
      '<b>Spa-Francorchamps race start in the rain</b> with a full field.',
      '<b>Bahrain at night</b> with a full grid: floodlights and lots of cars in view.',
      'Capture the <b>first lap</b> each time, from the same grid slot.'
    ],
    captureHint: 'Capture 60 seconds on track with a full field, same track and car each time. On a long track, choose 120 or 150 seconds so the capture covers a whole lap.',
    requiredFiles: ['video', 'graphics']
  };

  // ---------- Automobilista 2 ----------
  function ams2CapInfo(ini) {
    var g = ini['GraphicConfigData'] || {};
    var refresh = parseFloat(g.RefreshRate), cap = NaN;
    if (parseFloat(g.Vsync) > 0 && refresh > 0) cap = refresh; // AMS2 has no frame limiter in this file; V-sync is the only cap
    return { cap: cap, refresh: refresh };
  }
  var ams2 = {
    id: 'ams2', name: 'Automobilista 2', short: 'AMS2',
    process: 'AMS2.exe',
    steamAppId: '1066890',
    table: tAMS2,
    files: [{
      id: 'main', name: 'graphicsconfigdx11.xml', label: 'AMS2 graphics file', rel: 'graphicsconfigdx11.xml',
      hint: 'In Documents\\Automobilista 2. (Not the openvr, oculus or starvr ones.)',
      sections: ['GraphicConfigData'],
      match: function (n) { return /^graphicsconfigdx11\.xml$/i.test(n); },
      parse: function (t) { return core.parseAms2Xml(t); },
      patch: function (t, changes) { return core.patchAms2Xml(t, changes); }
    }],
    modes: [{ id: 'driving', label: 'Driving', section: 'GraphicConfigData', hint: 'Capture while driving on track. AMS2 uses the same graphics settings for replays.' }],
    isVrFile: function (n) { return /vr|oculus/i.test(n); },
    note: '<b>Driving and replays use the same settings in AMS2.</b> There is one graphics file, so every change applies to both. ' +
      'AMS2 only reads that file when it starts, so restart the game after you apply changes. ' +
      'A few options (grass, particle density, pit crew and the Visual FX page) are stored somewhere else, so Dialed leaves them alone.',
    scopeLine: function () { return 'AMS2 has one set of graphics settings, so every change below applies to both driving and replays.'; },
    scopeOf: function () { return 'Changes driving and replays'; },
    capInfo: ams2CapInfo,
    scenarios: [
      '<b>Interlagos race start in the rain</b> with a full grid.',
      '<b>Nürburgring Nordschleife</b> with a full field: long, tree-lined and very busy.',
      '<b>Daytona at night</b> with a full multiclass grid.',
      'Capture the <b>first lap</b> each time, from the same grid slot.'
    ],
    captureHint: 'Capture 60 seconds on track with a full grid, same track and car each time. On a long track, choose 120 or 150 seconds so the capture covers a whole lap.',
    requiredFiles: ['main']
  };

  // ---------- Assetto Corsa (the original) ----------
  function acCapInfo(ini) {
    var v = ini['VIDEO'] || {};
    var refresh = parseFloat(v.REFRESH), cap = NaN, ms = parseFloat(v.FPS_CAP_MS);
    if (ms > 0) cap = 1000 / ms;                                      // the in-file frame limit is a number of milliseconds per frame
    if (parseFloat(v.VSYNC) > 0 && refresh > 0) cap = isFinite(cap) ? Math.min(cap, refresh) : refresh;
    return { cap: cap, refresh: refresh };
  }
  // Custom Shaders Patch (CSP): a page of its settings is two files. The defaults sit in the game folder (read-only); a player's changes are
  // the only things in a small override file in Documents (which may not exist yet). Their sections are named "<page>:<SECTION>" so that
  // [BASIC] in one page is never confused with [BASIC] in another, or with the base game's own sections.
  var CSP_PAGES = ['graphics_adjustments', 'lighting_fx', 'extra_fx', 'smart_shadows', 'particles_fx', 'reflections_fx', 'rain_fx', 'grass_fx', 'skidmarks_fx', 'smart_mirror', 'general'];
  function cspSections(page) {
    var out = [];
    tAC.settings.forEach(function (s) { if (s.section.indexOf(page + ':') === 0 && out.indexOf(s.section) < 0) out.push(s.section); });
    return out;
  }
  var cspFiles = [];
  CSP_PAGES.forEach(function (page) {
    cspFiles.push({
      id: 'csp_' + page, name: page + '.ini', label: 'CSP ' + page, rel: 'cfg\\extension\\' + page + '.ini', optional: true,
      hint: 'In Documents\\Assetto Corsa\\cfg\\extension. It only exists once a Custom Shaders Patch setting has been changed.',
      sections: cspSections(page), match: function () { return false; },
      parse: function (t) { return core.parseIni(t); },
      patch: function (t, changes, section) { return core.patchIniUpsert(t, changes, section); }
    });
    cspFiles.push({
      id: 'cspdef_' + page, name: page + '.ini (CSP defaults)', label: 'CSP defaults for ' + page, optional: true, readOnly: true,
      hint: 'In the game folder under extension\\config. Read only.',
      sections: [], match: function () { return false; },
      parse: function (t) { return core.parseIni(t); },
      patch: function (t) { return t; }
    });
  });
  // What a setting is right now: the game's own default with the player's override laid over it. Without the defaults file, CSP is not
  // installed (or is not a build this table knows), so none of its settings exist and none are suggested.
  function acMergeParse(texts) {
    var ini = {}, main = ac.files[0];
    if (texts[main.id] !== undefined) { var p = main.parse(texts[main.id]); Object.keys(p).forEach(function (sec) { ini[sec] = p[sec]; }); }
    CSP_PAGES.forEach(function (page) {
      var def = texts['cspdef_' + page];
      if (def === undefined) return;
      var d = core.parseIni(def), u = core.parseIni(texts['csp_' + page] || '');
      Object.keys(d).forEach(function (sec) {
        var o = {};
        Object.keys(d[sec]).forEach(function (k) { o[k] = d[sec][k]; });
        if (u[sec]) Object.keys(u[sec]).forEach(function (k) { o[k] = u[sec][k]; });
        ini[page + ':' + sec] = o;
      });
      Object.keys(u).forEach(function (sec) {
        if (d[sec]) return;
        var o = {}; Object.keys(u[sec]).forEach(function (k) { o[k] = u[sec][k]; }); ini[page + ':' + sec] = o;
      });
    });
    return ini;
  }
  var ac = {
    id: 'ac', name: 'Assetto Corsa', short: 'AC',
    process: 'acs.exe',
    launcher: 'Content Manager',   // keeps its own copy of the settings and writes it back, so it is closed with the game when changes are applied
    steamAppId: '244210',
    table: tAC,
    files: [{
      id: 'main', name: 'video.ini', label: 'AC video settings', rel: 'cfg\\video.ini',
      hint: 'In Documents\\Assetto Corsa\\cfg.',
      sections: ['VIDEO', 'EFFECTS', 'POST_PROCESS', 'CUBEMAP', 'MIRROR', 'ASSETTOCORSA'],
      match: function (n) { return /^video\.ini$/i.test(n); },
      parse: function (t) { return core.parseIni(t); },
      patch: function (t, changes, section) { return core.patchIni(t, changes, section); }
    }],
    modes: [{ id: 'driving', label: 'Driving', section: 'VIDEO', hint: 'Capture while driving on track. AC uses the same graphics settings for replays.' }],
    isVrFile: function (n) { return /oculus|openvr|vr\.ini/i.test(n); },
    note: '<b>Driving and replays use the same settings in AC.</b> There is one video file, so every change applies to both. ' +
      'It works the same whether you start AC from Steam or through Content Manager. AC reads this file when it starts, so restart the game after you apply changes. ' +
      '<b>If you use Custom Shaders Patch</b>, Dialed also adjusts its performance settings (lighting, shadows, Extra FX, particles, mirrors, rain, grass and more). It only ever writes the values it changes into CSP\'s own small override files in Documents\\Assetto Corsa\\cfg\\extension, never into the CSP install, and it only touches features you have switched on. ' +
      'Weather mods such as Pure, and the CSP settings that are not about performance, are left alone.',
    scopeLine: function () { return 'AC has one set of video settings, so every change below applies to both driving and replays.'; },
    scopeOf: function () { return 'Changes driving and replays'; },
    capInfo: acCapInfo,
    scenarios: [
      '<b>Nürburgring Nordschleife</b> with a full AI grid: long, tree-lined and very busy.',
      '<b>Monza race start</b> with a full grid: the whole field bunched into the first chicane.',
      '<b>Spa-Francorchamps race start</b> with a full grid, ideally in the rain if you use a weather mod.',
      'Use an <b>AI race</b>, not practice: an empty track hides most of the load.'
    ],
    captureHint: 'Capture 60 seconds on track with a full grid, same track and car each time. On a long track, choose 120 or 150 seconds so the capture covers a whole lap.',
    requiredFiles: ['main'],
    extraFiles: cspFiles, mergeParse: acMergeParse
  };

  // ---------- sims that are listed but not switched on yet ----------
  function soon(id, name, short, reason) { return { id: id, name: name, short: short, comingSoon: true, reason: reason }; }
  // ---------- Assetto Corsa Competizione ----------
  // ACC keeps each setting in up to three places, and which one the game reads at launch depends on the setting:
  //   - the seven Unreal Engine quality groups (view distance, anti-aliasing, shadows, post-processing, textures, effects, foliage) and the resolution
  //     scale are read from GameUserSettings.ini ([ScalabilityGroups] sg.*; a missing line means Epic);
  //   - the settings that also appear in the "graphicOptions" block (mirrors, car LOD, fog, bloom, ...) are read from that block;
  //   - customGraphicOptions is the saved Custom preset, which the game loads only when the player selects Custom in the menu.
  // Dialed writes all of them, and reads the ACTIVE values (what the game runs at launch), not the stored Custom preset.
  var ACC_SG = { resolutionQuality: 'sg.ResolutionQuality', viewDistanceQuality: 'sg.ViewDistanceQuality', antiAliasingQuality: 'sg.AntiAliasingQuality',
    shadowQuality: 'sg.ShadowQuality', postProcessQuality: 'sg.PostProcessQuality', textureQuality: 'sg.TextureQuality', effectsQuality: 'sg.EffectsQuality', foliageQuality: 'sg.FoliageQuality' };
  var ACC_SHARED = ['shadowDistanceQuality', 'contactShadows', 'mirrorQualityLevel', 'mirrorDistance', 'mirrorsResolution', 'maxCarsVisible', 'materialsQuality',
    'bloomQuality', 'volumetricFog', 'foliageLodQuality', 'carLODSet', 'isMBlurEnabled', 'advancedSharpenFilter'];
  function accMergeParse(texts) {
    var ini = texts.main !== undefined ? core.parseAccJson(texts.main) : {};
    var eff = {}, cust = ini.customGraphicOptions || {}, act = ini.graphicOptions || {};
    Object.keys(cust).forEach(function (k) { eff[k] = cust[k]; });
    ACC_SHARED.forEach(function (k) { if (act[k] !== undefined) eff[k] = act[k]; });
    if (texts.engine !== undefined) {
      var sg = (core.parseIni(texts.engine) || {}).ScalabilityGroups || {};
      Object.keys(ACC_SG).forEach(function (k) {
        var v = sg[ACC_SG[k]];
        if (k === 'resolutionQuality') { if (v !== undefined && isFinite(parseFloat(v))) eff[k] = String(Math.round(parseFloat(v))); }
        else eff[k] = v !== undefined && isFinite(parseFloat(v)) ? String(Math.round(parseFloat(v))) : '3';   // no line: the game's own default, Epic
      });
      ini.ScalabilityGroups = sg;
    }
    ini.customGraphicOptions = eff;
    return ini;
  }
  // one change to a table setting becomes up to three writes (see above)
  function accExpand(changes) {
    var out = changes.slice();
    changes.forEach(function (c) {
      if (c.section !== 'customGraphicOptions') return;
      if (ACC_SHARED.indexOf(c.key) >= 0) out.push({ section: 'graphicOptions', key: c.key, to: c.to });
      if (ACC_SG[c.key]) out.push({ section: 'ScalabilityGroups', key: ACC_SG[c.key], to: c.key === 'resolutionQuality' ? Number(c.to).toFixed(6) : c.to });
    });
    return out;
  }
  function accCapInfo(ini) {
    var g = ini['customGraphicOptions'] || {};
    var cap = parseFloat(g.frameLimit);
    return { cap: cap > 0 ? cap : NaN, refresh: NaN }; // the refresh rate and V-sync are not in this file
  }
  var acc = {
    id: 'acc', name: 'Assetto Corsa Competizione', short: 'ACC',
    process: 'AC2-Win64-Shipping.exe',
    steamAppId: '805550',
    table: tACC,
    files: [{
      id: 'main', name: 'menuSettings.json', label: 'ACC settings file', rel: 'Config\\menuSettings.json',
      hint: 'In Documents\\Assetto Corsa Competizione\\Config.',
      sections: ['customGraphicOptions', 'graphicOptions'],
      match: function (n) { return /^menuSettings\.json$/i.test(n); },
      parse: function (t) { return core.parseAccJson(t); },
      patch: function (t, changes, section) { return core.patchAccJson(t, changes, section); }
    }, {
      id: 'engine', name: 'GameUserSettings.ini', label: 'ACC engine settings', rel: '', optional: true,
      hint: 'In %LOCALAPPDATA%\\AC2\\Saved\\Config\\WindowsNoEditor. The Unreal Engine file the game reads its quality groups from at launch.',
      sections: ['ScalabilityGroups'], match: function () { return false; },
      parse: function (t) { return core.parseIni(t); },
      patch: function (t, changes, section) { return core.patchIniUpsert(t, changes, section); }
    }],
    mergeParse: accMergeParse, expandChanges: accExpand,
    modes: [{ id: 'driving', label: 'Driving', section: 'customGraphicOptions', hint: 'Capture while driving on track. ACC uses the same graphics settings for replays.' }],
    isVrFile: function () { return false; },
    note: '<b>Dialed changes the settings ACC runs with.</b> ACC keeps each setting in more than one place (its menu file, its active settings and the Unreal Engine file), ' +
      'and Dialed writes all of them, so the changes are there the next time you start ACC. It closes ACC first, because the game rewrites these files when it exits. ' +
      'Resolution scale only counts while DLSS and FSR are off. Dialed leaves upscaling (DLSS and FSR), anti-aliasing type, V-sync and the frame limit to you.',
    scopeLine: function () { return 'ACC has one set of graphics settings, so every change below applies to both driving and replays.'; },
    scopeOf: function () { return 'Changes driving and replays'; },
    capInfo: accCapInfo,
    scenarios: [
      '<b>Spa-Francorchamps race start in heavy rain</b> with a full AI grid: the classic ACC stress test.',
      '<b>Nürburgring at night</b> with a full grid.',
      '<b>Monza race start</b>: the whole field bunched into turn 1.',
      'Capture the <b>first lap</b> each time, from the same grid slot.'
    ],
    captureHint: 'Capture 60 seconds on track with a full grid, same track and car each time. On a long track, choose 120 or 150 seconds so the capture covers a whole lap.',
    displayTip: function (ini) {
      var g = ini['graphicOptions'] || {};
      return g.useFullscreen === '1' ? 'ACC is in Fullscreen mode. A full-screen game disappears whenever you click another monitor, which makes using Dialed awkward. In ACC, Options, Video, turn Fullscreen off (windowed) and use the borderless or maximised window option: it looks the same and keeps your frame rate.' : null;
    },
    requiredFiles: ['main']
  };
  // ---------- Assetto Corsa EVO ----------
  var acevo = {
    id: 'acevo', name: 'Assetto Corsa EVO', short: 'EVO',
    process: 'AssettoCorsaEVO.exe',
    steamAppId: '3058630',
    table: tEVO,
    files: [{
      id: 'main', name: 'video.videosettings', label: 'AC EVO video settings', rel: 'video.videosettings',
      hint: 'In Saved Games\\ACE. A binary file: Dialed only changes the settings it has checked.',
      sections: ['EVO'],
      match: function (n) { return /^video\.videosettings$/i.test(n); },
      // d12.1 is the Gameplay framerate limit (0 = Off), read only so the frame cap is known
      parse: function (t) { return core.parseEvoProto(t, tEVO.settings.map(function (s) { return s.key; }).concat(['d12.1'])); },
      patch: function (t, changes) { return core.patchEvoProto(t, changes); }
    }],
    modes: [{ id: 'driving', label: 'Driving', section: 'EVO', hint: 'Capture while driving on track. AC EVO uses the same graphics settings for replays.' }],
    isVrFile: function () { return false; },
    note: '<b>AC EVO is still early access</b>, and it keeps its video settings in a binary file. Dialed reads 23 of its graphics settings, ' +
      'from supersampling and anti-aliasing to shadows, reflections, clouds and mirrors, and only ever lowers a setting, one step at a time. ' +
      'Upscaling (DLSS and FSR3), resolution, frame-rate limits and V-sync are left to you. AC EVO only reads its settings when you apply them in the game or restart it, ' +
      'so Dialed closes it before applying. If an AC EVO update changes the file, Dialed finds nothing it recognises and offers no changes.',
    scopeLine: function () { return 'AC EVO has one set of graphics settings, so every change below applies to both driving and replays.'; },
    scopeOf: function () { return 'Changes driving and replays'; },
    // the Gameplay framerate limit (Settings, Video, Display) is d12.1 in the file; 0 (absent) means Off. Confirmed 23 Nov 2026: 60 -> 144 -> Off.
    capInfo: function (ini) { var v = parseFloat(((ini && ini.EVO) || {})['d12.1']); return { cap: v > 0 ? v : NaN, refresh: NaN }; },
    scenarios: [
      '<b>A race start with a full grid</b> on the busiest track you have, in <b>rain or at dusk</b> if you can.',
      'Capture the <b>first lap</b> each time, from the same grid slot.'
    ],
    captureHint: 'Capture 60 seconds on track with a full grid, same track and car each time. On a long track, choose 120 or 150 seconds so the capture covers a whole lap.',
    requiredFiles: ['main']
  };
  // ---------- RaceRoom Racing Experience ----------
  var raceroom = {
    id: 'raceroom', name: 'RaceRoom', short: 'RaceRoom',
    process: 'RRRE64.exe',
    steamAppId: '211500',
    table: tRR,
    files: [{
      id: 'main', name: 'graphics_options.xml', label: 'RaceRoom graphics file', rel: 'UserData\\graphics_options.xml',
      hint: 'In Documents\\My Games\\SimBin\\RaceRoom Racing Experience\\UserData.',
      sections: ['RaceRoom'],
      match: function (n) { return /^graphics_options\.xml$/i.test(n); },
      parse: function (t) { return core.parseRaceRoomXml(t); },
      patch: function (t, changes) { return core.patchRaceRoomXml(t, changes); }
    }],
    modes: [{ id: 'driving', label: 'Driving', section: 'RaceRoom', hint: 'Capture while driving on track. RaceRoom uses the same graphics settings for replays.' }],
    isVrFile: function () { return false; },
    note: '<b>RaceRoom has one set of graphics settings,</b> so every change applies to both driving and replays. ' +
      'The settings it can change are the ones on the High Impact, Visual Effects, Track, Car and Cockpit pages. ' +
      'Some of the numbers (such as which value means Low) have only been checked at a few positions, so every suggestion is shown as low confidence: change a few at a time and capture again. ' +
      'If your PC has spare capacity, Dialed can suggest turning up Shadows, Car reflection quality, Track level of detail and Particle detail by one step. ' +
      'RaceRoom rewrites this file when it closes, so Dialed closes it before applying.',
    scopeLine: function () { return 'RaceRoom has one set of graphics settings, so every change below applies to both driving and replays.'; },
    scopeOf: function () { return 'Changes driving and replays'; },
    capInfo: function (ini) {
      var g = ini['RaceRoom'] || {}, refresh = parseFloat(g.screenRefreshRate);
      return { cap: parseFloat(g.enableVSync) > 0 && refresh > 0 ? refresh : NaN, refresh: refresh }; // V-sync is the only cap in this file
    },
    scenarios: [
      '<b>Nürburgring Nordschleife</b> or <b>Spa</b> race start with a full grid, in <b>rain</b> if you can.',
      '<b>Hockenheim</b> race start with a full grid: the stadium section is one of the heaviest spots.',
      'Capture the <b>first lap</b> each time, from the same grid slot.'
    ],
    captureHint: 'Capture 60 seconds on track with a full grid, same track and car each time. On a long track, choose 120 or 150 seconds so the capture covers a whole lap.',
    displayTip: function (ini) {
      var g = ini['RaceRoom'] || {};
      return g.windowMode === '1' ? 'RaceRoom is in Full Screen mode. A full-screen game disappears whenever you click another monitor, which makes using Dialed awkward. In RaceRoom, Graphics, Display, set Display Mode to Borderless Windowed: it looks the same and keeps your frame rate.' : null;
    },
    requiredFiles: ['main']
  };
  // ---------- Project Motor Racing ----------
  var pmr = {
    id: 'pmr', name: 'Project Motor Racing', short: 'PMR',
    process: 'ProjectMotorRacingGame.exe',
    steamAppId: '299970',
    table: tPMR,
    files: [{
      id: 'main', name: 'settings.xml', label: 'PMR settings file', rel: 'savegame1\\settings.xml',
      hint: 'In Documents\\My Games\\ProjectMotorRacing\\savegame1.',
      sections: ['PMR'],
      match: function (n) { return /^settings\.xml$/i.test(n); },
      parse: function (t) { return core.parsePmrXml(t); },
      patch: function (t, changes) { return core.patchPmrXml(t, changes); }
    }],
    modes: [{ id: 'driving', label: 'Driving', section: 'PMR', hint: 'Capture while driving on track. PMR uses the same graphics settings for replays.' }],
    isVrFile: function () { return false; },
    note: '<b>Dialed changes the settings on PMR\'s Advanced Graphics page,</b> only ever lowering one, one step at a time. ' +
      'Resolution, display mode, V-sync, frame limits, anti-aliasing, upscaling and frame generation are left to you. ' +
      'Applying sets the hardware profile to Custom, and Dialed closes the game first.',
    // a named hardware profile would put its own values back, so any change also selects Custom (position 6)
    expandChanges: function (changes) { return changes.length ? changes.concat([{ section: 'PMR', key: 'SettingsVideoGraphicsHardwareProfile', to: 6 }]) : changes; },
    scopeLine: function () { return 'PMR has one set of graphics settings, so every change below applies to both driving and replays.'; },
    scopeOf: function () { return 'Changes driving and replays'; },
    // the frame-rate limit is stored as a menu position; the menu has no "off"
    capInfo: function (ini) {
      var i = parseFloat(((ini && ini.PMR) || {}).SettingsVideoDisplayFrameRateLimit);
      return { cap: [30, 60, 90, 120, 144, 180][i - 1] || NaN, refresh: NaN };
    },
    scenarios: [
      '<b>A race start with a full grid</b> in <b>rain or at dusk</b>, on the busiest track you have.',
      'Capture the <b>first lap</b> each time, from the same grid slot.'
    ],
    captureHint: 'Capture 60 seconds on track with a full grid, same track and car each time. On a long track, choose 120 or 150 seconds so the capture covers a whole lap.',
    requiredFiles: ['main']
  };
  // ---------- BeamNG.drive ----------
  function beamngCapInfo(ini) {
    var g = ini['BeamNG'] || {};
    var cap = parseFloat(g.fpsLimitEnabled) > 0 ? parseFloat(g.fpsLimit) : NaN;
    return { cap: cap > 0 ? cap : NaN, refresh: NaN }; // the refresh-rate key in this file is not reliable, so the target falls back to the user's own
  }
  var beamng = {
    id: 'beamng', name: 'BeamNG.drive', short: 'BeamNG',
    process: 'BeamNG.drive.x64.exe',
    steamAppId: '284160',
    table: tBEAMNG,
    files: [{
      id: 'main', name: 'settings.json', label: 'BeamNG settings file', rel: 'BeamNG.drive\\current\\settings\\settings.json',
      hint: 'In %LOCALAPPDATA%\\BeamNG\\BeamNG.drive\\current\\settings. (Not the one in the cloud folder.)',
      sections: ['BeamNG'],
      match: function (n) { return /^settings\.json$/i.test(n); },
      parse: function (t) { return core.parseBeamngJson(t, tBEAMNG); },
      patch: function (t, changes) { return core.patchBeamngJson(t, changes, tBEAMNG); }
    }],
    modes: [{ id: 'driving', label: 'Driving', section: 'BeamNG', hint: 'Capture while driving, ideally on a busy map with traffic. BeamNG uses the same graphics settings for replays.' }],
    isVrFile: function () { return false; },
    note: '<b>BeamNG uses one set of graphics settings.</b> The levels and the processor/graphics-card/memory cost of each setting come from BeamNG\'s own option descriptions. ' +
      'Applying a change sets BeamNG\'s overall quality preset to Custom, the same as changing a setting in the game. Your display, resolution, anti-aliasing and upscaling, V-sync, frame limits and motion blur are never touched. Dialed never raises Lighting or Shadows.',
    scopeLine: function () { return 'BeamNG has one set of graphics settings, so every change below applies everywhere in the game.'; },
    scopeOf: function () { return 'Changes the whole game'; },
    // ambient occlusion and screen space reflections each have an on/off switch beside the quality word
    expandChanges: function (changes) {
      var pair = { PostFXSSAOGeneralQuality: 'PostFXSSAOGeneralEnabled', PostFXSSRQuality: 'PostFXSSREnabled' }, out = changes.slice();
      changes.forEach(function (c) { if (pair[c.key]) out.push({ section: 'BeamNG', key: pair[c.key], to: c.to > 0 ? 1 : 0 }); });
      return out;
    },
    capInfo: beamngCapInfo,
    scenarios: [
      '<b>West Coast, USA</b> downtown with <b>traffic switched on</b>: lots of AI cars, buildings and lights.',
      '<b>Italy</b> through the towns with traffic switched on.',
      'Drive the <b>same route at the same speed</b> each capture, with the same amount of traffic.'
    ],
    captureHint: 'Capture 60 seconds (or 120 to 150 for a longer route) driving the same route each time, on a busy map with traffic if you can.',
    displayTip: function (ini) {
      var g = ini['BeamNG'] || {};
      return g.GraphicDisplayModes === 'Fullscreen' ? 'BeamNG is in Fullscreen mode. A full-screen game disappears whenever you click another monitor, which makes using Dialed awkward. In BeamNG, Options, Graphics, set Display Mode to Borderless: it looks the same and keeps your frame rate.' : null;
    },
    requiredFiles: ['main']
  };

  // ---------- Assetto Corsa Rally ----------
  var ACR_KEYS = tACR.settings.map(function (s) { return s.key; });
  var acrally = {
    id: 'acrally', name: 'Assetto Corsa Rally', short: 'AC Rally',
    process: 'acr.exe',
    steamAppId: '3917090',
    table: tACR,
    files: [{
      id: 'main', name: 'PlayerDataSaveSlot.sav', label: 'AC Rally player save', rel: 'Saved\\SaveGames\\PlayerDataSaveSlot.sav',
      hint: 'In %LOCALAPPDATA%\\acr\\Saved\\SaveGames. A binary save file: Dialed only changes the graphics quality values.',
      sections: ['ACR'],
      match: function (n) { return /^PlayerDataSaveSlot\.sav$/i.test(n); },
      parse: function (t) { return core.parseAcrSave(t, ACR_KEYS, tACR.presets); },
      patch: function (t, changes) { return core.patchAcrSave(t, changes, ACR_KEYS, tACR.presets); }
    }],
    modes: [{ id: 'driving', label: 'Driving', section: 'ACR', hint: 'Capture while driving a stage. AC Rally uses the same graphics settings for replays.' }],
    isVrFile: function () { return false; },
    note: '<b>AC Rally support is new,</b> and the game is still early access. Dialed reads the 15 settings on the Graphic quality page and only ever lowers one, one step at a time. ' +
      'Upscaling, resolution scale, sharpness, frame generation, V-sync and the frame limiter are left to you. AC Rally keeps these in its player save, so Dialed closes the game before applying, ' +
      'and restoring a backup puts back that whole file, including your last car and stage choices. Applying under a named graphics preset changes the preset to Custom, as the game does, keeping that preset\'s resolution scale.',
    scopeLine: function () { return 'AC Rally has one set of graphics settings, so every change below applies to both driving and replays.'; },
    scopeOf: function () { return 'Changes driving and replays'; },
    capInfo: function (ini) { var v = parseFloat(((ini && ini.ACRINFO) || {}).frameLimit); return { cap: v > 0 ? v : NaN, refresh: NaN }; },
    displayTip: function (ini) {
      var info = (ini && ini.ACRINFO) || {};
      if (!info.preset || info.preset === 'Custom' || tACR.presets[info.preset]) return null;
      return 'Your AC Rally graphics preset is not Custom, so Dialed cannot see the settings in use and suggests no changes. In AC Rally, open Graphics, change any one Graphic quality setting (and change it back if you like) so the preset reads Custom, then press Back to apply.';
    },
    scenarios: [
      '<b>The same stage, car and weather every time</b>: pick a stage with trees, crowds and villages.',
      '<b>Rain or dusk</b> if you can: the heaviest conditions.',
      'Capture from the <b>start line</b> each time and drive it the same way.'
    ],
    captureHint: 'Capture 60 seconds of driving from the start line, same stage and car each time. Choose 120 or 150 seconds if you want more of the stage covered.',
    requiredFiles: ['main']
  };

  // ---------- rFactor 2: two files, kept the same way as Le Mans Ultimate (same engine family) ----------
  var rf2 = {
    id: 'rf2', name: 'rFactor 2', short: 'rF2',
    process: 'rFactor2.exe',
    steamAppId: '365960',
    table: tRF2,
    files: [
      {
        id: 'video', name: 'Config_DX11.ini', label: 'rF2 video settings', rel: 'UserData\\Config_DX11.ini',
        hint: 'In the rFactor 2 folder under UserData. (Not the _VR one.)',
        sections: ['COMPONENTS'],
        match: function (n) { return /^Config_DX11\.ini$/i.test(n); },
        parse: function (t) { return core.parseLmuIni(t); },
        patch: function (t, changes, section) { return core.patchLmuIni(t, changes, section); }
      },
      {
        id: 'graphics', name: 'player.JSON', label: 'rF2 graphics options', rel: 'UserData\\player\\player.JSON',
        hint: 'In the rFactor 2 folder under UserData\\player.',
        sections: ['Graphic Options'],
        match: function (n) { return /^player\.json$/i.test(n); },
        parse: function (t) { return core.parseLmuJson(t); },
        patch: function (t, changes, section) { return core.patchLmuJson(t, changes, section); }
      }
    ],
    modes: [{ id: 'driving', label: 'Driving', section: 'Graphic Options', hint: 'Capture while driving on track. rF2 uses the same graphics settings for replays.' }],
    isVrFile: function (n) { return /_VR/i.test(n); },
    note: '<b>rF2 uses one set of graphics settings for driving and replays.</b> Display mode, resolution, refresh rate, V-sync, FSAA, FXAA, motion blur, stabilize horizon, live TV displays and the showroom are never touched.',
    scopeLine: function () { return 'rF2 has one set of graphics settings, so every change below applies to both driving and replays.'; },
    scopeOf: function () { return 'Changes driving and replays'; },
    capInfo: lmuCapInfo,
    scenarios: [
      '<b>A full grid at a busy circuit</b>, capturing the first lap from the same grid slot.',
      '<b>Rain or night</b> if your content supports it: the heaviest conditions.',
      'Use the <b>same track, car and AI field</b> every time.'
    ],
    captureHint: 'Capture 60 seconds on track with a full field, same track and car each time. On a long track, choose 120 or 150 seconds so the capture covers a whole lap.',
    requiredFiles: ['video', 'graphics']
  };

  // Planned but not built yet: a tile only, with no settings table or files.
  var PLANNED = 'It is planned, and arrives in a later update.';
  var ats = soon('ats', 'American Truck Simulator', 'ATS', PLANNED);

  var SIMS = { iracing: iracing, lmu: lmu, ams2: ams2, ac: ac, acc: acc, acevo: acevo, raceroom: raceroom, pmr: pmr, beamng: beamng, acrally: acrally, ats: ats, rf2: rf2 };
  var ORDER = ['iracing', 'lmu', 'ams2', 'ac', 'acc', 'acevo', 'raceroom', 'pmr', 'beamng', 'acrally', 'ats', 'rf2'];

  // First release: only these sims are switched on. The others are built and tested but shown as "Coming soon" until they ship as fast follows.
  // To release one, add its id here (the picker, capture following and the website all read comingSoon).
  var LIVE = ['iracing', 'lmu', 'ams2', 'ac', 'acc', 'acevo', 'raceroom', 'pmr', 'acrally', 'beamng', 'rf2'];
  ORDER.forEach(function (id) {
    if (LIVE.indexOf(id) < 0) { SIMS[id].comingSoon = true; SIMS[id].reason = SIMS[id].reason || 'It is built and being tested, and arrives in a fast follow update.'; }
  });

  // ---------- helpers shared by the page and the tests ----------
  // texts: { fileId: text }  ->  one settings object with every file's sections merged.
  function parseAll(sim, texts) {
    if (sim.mergeParse) return sim.mergeParse(texts);   // a sim whose settings come from layered files (defaults and overrides)
    var ini = {};
    sim.files.forEach(function (f) {
      if (texts[f.id] === undefined) return;
      var parsed = f.parse(texts[f.id]);
      Object.keys(parsed).forEach(function (sec) { ini[sec] = parsed[sec]; });
    });
    return ini;
  }

  // Applies recommended changes to whichever files they belong to. Returns { fileId: newText } for files that changed.
  function applyChanges(sim, texts, changes) {
    var out = {};
    if (sim.expandChanges) changes = sim.expandChanges(changes);   // a setting that lives in several places is written to each
    sim.files.concat(sim.extraFiles || []).forEach(function (f) {
      var text = texts[f.id], touched = false;
      if (text === undefined && f.optional && !f.readOnly) text = '';   // an override file that does not exist yet starts empty
      if (text === undefined) return;
      f.sections.forEach(function (sec) {
        var mine = changes.filter(function (c) { return c.section === sec; });
        if (mine.length) { text = f.patch(text, mine, sec); touched = true; }
      });
      if (touched) out[f.id] = text;
    });
    return out;
  }

  function fileFor(sim, name) {
    for (var i = 0; i < sim.files.length; i++) if (sim.files[i].match(name)) return sim.files[i];
    return null;
  }

  var api = { SIMS: SIMS, ORDER: ORDER, parseAll: parseAll, applyChanges: applyChanges, fileFor: fileFor };
  if (isNode) module.exports = api; else root.TunerSims = api;
})(typeof self !== 'undefined' ? self : this);
