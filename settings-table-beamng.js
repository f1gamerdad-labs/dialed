/* BeamNG.drive settings table. THIS IS THE FILE TO UPDATE WHEN BEAMNG PATCHES.

   Same fields as settings-table-lmu.js. Every setting lives in BeamNG.drive\current\settings\settings.json (section 'BeamNG').
   BeamNG stores most quality levels as words; core.js turns them into numbers (0 = lowest) and back, using the lists below.

   CHECKED 2026-11-28 against BeamNG.drive 0.40.6 on Sean's PC (see notes\beamng-settings.md):
   - Level lists: lua\ge\extensions\core\settings\graphic.lua (getModes). Presets: settingsPresets.json.
   - cpu/gpu/vram: the game's own option tooltips (en-US main.translation.json): None / Minor / Moderate / Major = 0 / 1 / 2 / 3.
     Tire marks is rated lighter than the tooltip's "Major" GPU, because it is only a limit on how many marks are kept.
     Reflection update rate, specular occlusion, screen space reflections and plate skipping are estimates where the tooltip is silent.
   - visual is an estimate.
   - DEFAULTS: settings\defaults.json. BeamNG only saves values that differ from these, so a key missing from the file is at its default.
   NOT IN THE TABLE ON PURPOSE: display, resolution, resolution scaling, anti-aliasing and upscaling, V-sync, frame limits, motion blur. */
(function (root) {
  var S = 'BeamNG';
  var DYN = ['Disabled', 'Lowest', 'Low', 'Normal', 'High', 'Ultra'];
  var WORDS = {
    GraphicMeshQuality: ['Lowest', 'Low', 'Normal', 'High', 'Ultra'],
    GraphicTerrainQuality: ['Lowest', 'Low', 'Normal', 'High'],
    GraphicTextureQuality: ['Lowest', 'Low', 'Normal'],
    GraphicLightingQuality: ['Lowest', 'Low', 'High', 'Ultra'],
    GraphicShadowsQuality: DYN,
    GraphicClusteredQuality: ['Lowest', 'Low', 'Normal', 'High', 'Ultra'],
    GraphicCloudsQuality: ['Disabled', 'Low', 'Normal', 'High'],
    GraphicDynReflectionQuality: DYN,
    GraphicDynMirrorsQuality: DYN,
    PostFXSSAOGeneralQuality: ['Off', 'Normal', 'High'],
    PostFXSSRQuality: ['Off', 'Low', 'Medium', 'High']
  };
  // what the game's menu calls each level
  var SHADOWS = ['None', 'Lowest', 'Low', 'Normal', 'High', 'Ultra'];
  var OFFDYN = ['Off', 'Lowest', 'Low', 'Normal', 'High', 'Ultra'];

  function pct(v) { return Math.round(v * 100) + '%'; }
  function num(v) { return String(v).replace(/\B(?=(\d{3})+$)/g, ','); }
  // cost = [cpu, gpu, vram, visual]
  function R(key, name, cost, levels, labels, extra) {
    var s = { section: S, key: key, name: name, cpu: cost[0], gpu: cost[1], vram: cost[2], visual: cost[3], levels: levels, labels: labels, plainLabels: true };
    for (var k in extra || {}) s[k] = extra[k];
    return s;
  }
  function W(key, name, cost, labels, extra) { return R(key, name, cost, WORDS[key].map(function (_, i) { return i; }), labels || WORDS[key], extra); }
  function B(key, name, cost, extra) { return R(key, name, cost, [0, 1], ['Off', 'On'], extra); }

  root.SETTINGS_TABLE_BEAMNG = {
    testedAgainst: 'BeamNG.drive 0.40.6 (levels, defaults and GPU/VRAM/CPU ratings from the game\'s own files)',
    updated: '2026-11-28',
    words: WORDS,
    // true/false settings, so a line added to the file is written the way the game writes it
    bools: ['PostFXSSAOGeneralEnabled', 'PostFXSSREnabled', 'PostFXSpecularOcclusionEnabled', 'lastSplitCastersEnabled', 'vehicleShadowEnabled',
      'PostFXScreenSpaceShadowsEnabled', 'PostFXDOFGeneralEnabled', 'SkipGenerateLicencePlate', 'fpsLimitEnabled'],
    // the game's value when a key is not in settings.json
    defaults: {
      GraphicAnisotropic: 4, GraphicGrassDensity: 0.5, GraphicMaxDecalCount: 4000, GraphicClusteredQuality: 'Normal', GraphicCloudsQuality: 'Normal',
      GraphicDynReflectionQuality: 'Disabled', GraphicDynReflectionFacesPerupdate: 1, GraphicDynMirrorsQuality: 'Normal',
      PostFXSSAOGeneralQuality: 'Normal', PostFXSSRQuality: 'Off', PostFXSpecularOcclusionEnabled: false, lastSplitCastersEnabled: false,
      vehicleShadowEnabled: false, PostFXScreenSpaceShadowsEnabled: true, PostFXDOFGeneralEnabled: false, fpsLimitEnabled: false, fpsLimit: 60
    },
    // keys the game's overall quality presets own: changing one makes the preset "Custom"
    presetKeys: ['GraphicMeshQuality', 'GraphicTerrainQuality', 'GraphicTextureQuality', 'GraphicLightingQuality', 'GraphicShadowsQuality',
      'lastSplitCastersEnabled', 'vehicleShadowEnabled', 'GraphicMaxDecalCount', 'GraphicAnisotropic', 'GraphicGrassDensity',
      'GraphicDynReflectionQuality', 'GraphicDynMirrorsQuality', 'GraphicCloudsQuality', 'GraphicClusteredQuality', 'PostFXSSAOGeneralQuality',
      'PostFXScreenSpaceShadowsEnabled', 'PostFXSpecularOcclusionEnabled', 'PostFXSSREnabled', 'PostFXSSRQuality', 'SkipGenerateLicencePlate'],
    exact: true,
    settings: [
      W('GraphicMeshQuality', 'Mesh quality', [2, 3, 0, 2], null, { min: 1 }),
      W('GraphicClusteredQuality', 'Local lights quality', [3, 3, 2, 2], null, { min: 1 }),
      W('GraphicLightingQuality', 'Lighting quality', [2, 3, 1, 3], null, { min: 1, noRaise: true }),          // Lowest also switches off temporal anti-aliasing
      W('GraphicShadowsQuality', 'Shadows resolution', [1, 3, 3, 3], SHADOWS, { min: 2, noRaise: true }),
      W('GraphicTerrainQuality', 'Terrain quality', [0, 2, 1, 2], null, { min: 1 }),
      W('GraphicTextureQuality', 'Texture quality', [0, 1, 3, 2], null, { min: 1 }),
      R('GraphicAnisotropic', 'Anisotropic filtering', [0, 1, 0, 1], [0, 2, 4, 8, 16], ['Off', 'x2', 'x4', 'x8', 'x16'], { min: 4 }),
      R('GraphicGrassDensity', 'Grass density', [0, 2, 2, 2], [0, 0.25, 0.5, 0.75, 1], ['0%', '25%', '50%', '75%', '100%'], { min: 0.25, exact: false, fmt: pct }),
      R('GraphicMaxDecalCount', 'Tire marks amount', [1, 1, 0, 1], [500, 2000, 3000, 4000, 6000, 8000, 10000, 15000, 20000],
        ['500', '2,000', '3,000', '4,000', '6,000', '8,000', '10,000', '15,000', '20,000'], { min: 2000, exact: false, fmt: num, noRaise: true }),
      W('GraphicCloudsQuality', 'Clouds quality', [0, 3, 1, 2], ['None', 'Low', 'Normal', 'High'], { min: 1 }),
      W('GraphicDynReflectionQuality', 'Dynamic reflections', [3, 3, 2, 2], OFFDYN, { min: 1, noRaise: true }),
      R('GraphicDynReflectionFacesPerupdate', 'Dynamic reflections update rate', [3, 2, 2, 1], [1, 2, 3, 4, 5, 6], ['1', '2', '3', '4', '5', '6'], { noRaise: true }),
      W('GraphicDynMirrorsQuality', 'Dynamic mirrors', [2, 2, 2, 3], OFFDYN, { min: 2 }),
      W('PostFXSSRQuality', 'Screen space reflections', [0, 2, 1, 2]),
      W('PostFXSSAOGeneralQuality', 'Ambient occlusion', [0, 2, 1, 2]),
      B('PostFXSpecularOcclusionEnabled', 'Specular occlusion', [0, 1, 0, 1], { noRaise: true }),
      B('PostFXScreenSpaceShadowsEnabled', 'Screen space shadows', [0, 1, 1, 2]),
      B('lastSplitCastersEnabled', 'Extended shadows', [3, 2, 1, 1], { noRaise: true }),
      B('vehicleShadowEnabled', 'Dedicated vehicle shadow', [1, 1, 3, 2], { noRaise: true }),
      B('PostFXDOFGeneralEnabled', 'Depth of field', [0, 1, 0, 0], { noRaise: true }),
      // listed in quality order: skipping the plates (1) is the cheaper choice
      R('SkipGenerateLicencePlate', 'Skip generation of license plates', [1, 0, 1, 0], [1, 0], ['On', 'Off'], { noRaise: true })
    ]
  };
  if (typeof module === 'object' && module.exports) module.exports = root.SETTINGS_TABLE_BEAMNG;
})(typeof self !== 'undefined' ? self : this);
