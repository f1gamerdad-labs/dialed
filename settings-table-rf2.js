/* rFactor 2 settings table. THIS IS THE FILE TO UPDATE WHEN rFACTOR 2 PATCHES.

   Same fields as settings-table-lmu.js (rF2 and LMU keep their settings the same way). section: 'Graphic Options' is
   UserData\player\player.JSON, 'COMPONENTS' is UserData\Config_DX11.ini.

   CHECKED 2026-11-29 on Sean's PC (Steam build 15305357): each value was matched to the menu by saving choices in game and
   reading the files back, helped by the "Key#" descriptions rF2 writes (see notes\rf2-settings.md). rF2 saves on Apply and exit.
   The cpu/gpu/vram/visual numbers are DRAFT estimates and need checking against test captures.

   Left to the player: display mode, resolution, refresh rate, V-sync, FSAA, FXAA, motion blur, stabilize horizon, live TV
   displays and showroom. */
(function (root) {
  var G = 'Graphic Options', V = 'COMPONENTS';
  var FOUR = ['Low', 'Medium', 'High', 'Full'];
  var OFF_TO_ULTRA = ['Off', 'Low', 'Medium', 'High', 'Ultra'];

  root.SETTINGS_TABLE_RF2 = {
    testedAgainst: 'rFactor 2, Steam build 15305357 (menu choices matched to the game\'s own files)',
    updated: '2026-11-29',
    exact: true,
    settings: [
      // --- Shadows and reflections ---
      { section: G, key: 'Shadows', name: 'Shadows', cpu: 1, gpu: 3, vram: 1, visual: 3, levels: [0, 1, 2, 3, 4], labels: OFF_TO_ULTRA, min: 1 },
      { section: G, key: 'Shadow Blur', name: 'Shadow blur', cpu: 0, gpu: 2, vram: 0, visual: 1, levels: [0, 1, 2, 3], labels: ['Off', 'Fast', 'Optimal', 'Quality'] },
      { section: G, key: 'Road Reflections', name: 'Road reflections', cpu: 1, gpu: 2, vram: 0, visual: 1, levels: [0, 1, 2, 3, 4], labels: ['Off (SSR)', 'SSR low', 'SSR medium', 'SSR high', 'SSR ultra'] },
      { section: G, key: 'Environment Reflections', name: 'Environment reflections', cpu: 3, gpu: 3, vram: 1, visual: 2, levels: [0, 1, 2, 3, 4], labels: OFF_TO_ULTRA },

      // --- Cars (mostly processor). The menu runs from 6 to 105 in steps of 1 ---
      { section: G, key: 'Max Visible Vehicles', name: 'Visible vehicles', cpu: 3, gpu: 2, vram: 1, visual: 2, levels: [6, 8, 10, 12, 14, 16, 20, 24, 30, 40, 50, 60, 80, 105], min: 12, exact: false },
      { section: G, key: 'Opponent Detail', name: 'Opponent detail', cpu: 2, gpu: 2, vram: 2, visual: 2, levels: [0, 1, 2, 3], labels: FOUR },
      { section: G, key: 'Player Detail', name: 'Your car detail', cpu: 0, gpu: 2, vram: 2, visual: 3, levels: [0, 1, 2, 3], labels: FOUR, min: 2 },

      // --- World and effects ---
      { section: G, key: 'Track Detail', name: 'Circuit detail', cpu: 1, gpu: 2, vram: 1, visual: 2, levels: [0, 1, 2, 3], labels: FOUR, min: 1 },
      { section: G, key: 'Special FX', name: 'Special effects', cpu: 1, gpu: 2, vram: 0, visual: 2, levels: [0, 1, 2, 3, 4], labels: OFF_TO_ULTRA },
      { section: G, key: 'Soft Particles', name: 'Soft particles', cpu: 0, gpu: 1, vram: 0, visual: 1, levels: [0, 1, 2], labels: ['Off', 'Low', 'High'] },
      // 1 is Off in this one: 0 is never written
      { section: G, key: 'Rain FX Quality', name: 'Raindrops', cpu: 1, gpu: 2, vram: 0, visual: 1, levels: [1, 2, 3, 4, 5], labels: OFF_TO_ULTRA, min: 2 },
      { section: V, key: 'EPostProcessingSettings', name: 'Post effects', cpu: 0, gpu: 2, vram: 0, visual: 2, levels: [1, 2, 3, 4, 5], labels: ['None', 'Low', 'Medium', 'High', 'Ultra'] },

      // --- Textures ---
      { section: G, key: 'Texture Detail', name: 'Texture detail', cpu: 0, gpu: 1, vram: 3, visual: 2, levels: [0, 1, 2, 3], labels: FOUR, min: 1 },
      { section: G, key: 'Texture Filter', name: 'Texture filter', cpu: 0, gpu: 1, vram: 0, visual: 1, levels: [0, 1, 2, 3, 4, 5], labels: ['Bilinear', 'Trilinear', '2x anisotropic', '4x anisotropic', '8x anisotropic', '16x anisotropic'], min: 3 }
    ]
  };
  if (typeof module === 'object' && module.exports) module.exports = root.SETTINGS_TABLE_RF2;
})(typeof self !== 'undefined' ? self : this);
