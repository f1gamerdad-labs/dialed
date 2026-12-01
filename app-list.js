/* The programs App Analyser knows about. THIS IS THE FILE TO UPDATE to add an app or fix a process name.
   match: process names without ".exe", "*" allowed. noChildren: do not count programs it starts (Steam starts games).
   keep: shown, but never part of a test (it cannot sensibly be closed). unverified: process name is a guess, so it is
   only listed when actually seen running. Programs that are not here can be added by the player on the screen. */
(function (root) {
  var O = 'Overlays', A = 'Other apps', C = 'Coaching software';
  var WHEEL = 'Your wheel or pedals may need it, so do not close it for a test';
  var HEADSET = 'Your headset needs it, so do not close it for a test';
  var COOLING = 'It may be running your fans or clocks, so leave it on';
  var list = [
    { section: O, name: 'RaceLab', match: ['RacelabApps', 'racelab_vr'] },
    { section: O, name: 'iOverlay', match: ['iOverlay'] },
    { section: O, name: 'Kapps', match: ['Kapps'] },
    { section: O, name: 'SDK Gaming Live HUD', match: ['SDK Gaming Live HUD'] },
    { section: O, name: 'Edge Overlays', match: ['Edge Overlays'] },
    { section: O, name: 'Raptor Racing Overlay', match: ['RaptoRacing Overlay'] },
    { section: O, name: 'SimHub', match: ['SimHubWPF', 'SimHub.Subprocess*'] },
    { section: O, name: 'irdashies', match: ['irdashies'] },
    { section: O, name: 'Marble Trace', match: ['marble-trace'] },
    { section: O, name: 'OpenKneeboard', match: ['OpenKneeboardApp'] },

    { section: A, name: 'Garage 61 telemetry', match: ['garage61*'] },
    { section: A, name: 'Stream Deck', match: ['StreamDeck'] },
    { section: A, name: 'Discord', match: ['Discord'] },
    { section: A, name: "Marvin's Awesome iRacing App", match: ['MarvinsAIRA*'] },
    { section: A, name: 'Trading Paints', match: ['Trading Paints', 'TP Updater'] },
    { section: A, name: 'OBS', match: ['obs64'] },
    { section: A, name: 'Steam', match: ['steam', 'steamwebhelper', 'steamservice'], noChildren: true, keep: true },
    { section: A, name: 'Chrome', match: ['chrome'] },
    { section: A, name: 'Dropbox', match: ['Dropbox*'] },
    { section: A, name: 'Crew Chief', match: ['CrewChiefV4'] },
    { section: A, name: 'iRacing Live Timing', match: ['iRacingLiveTiming'] },
    { section: A, name: 'Xbox app', match: ['XboxPcApp*', 'XboxGameBar*', 'GameBar*'], keep: true },
    { section: A, name: 'NVIDIA app', match: ['NVIDIA App', 'NVIDIA Overlay', 'nvcontainer', 'NVIDIA Share'], keep: true },
    { section: A, name: 'NVIDIA Broadcast', match: ['NVIDIA Broadcast'] },
    { section: A, name: 'irSidekick', match: ['irSidekickLivery'] },
    { section: A, name: 'NextLevelXR', match: ['NextLevelXR-Control'] },
    { section: A, name: 'Zero to Apex', match: ['ams2-career'] },
    { section: A, name: 'Elgato Camera Hub', match: ['Camera Hub'] },
    { section: A, name: 'TT RGB Plus', match: ['TTRGBPlus'] },
    { section: A, name: 'Google Drive', match: ['GoogleDriveFS'] },
    { section: A, name: 'Claude', match: ['claude'] },
    { section: A, name: 'Pit Wall', match: ['Pit Wall'] },
    { section: A, name: 'TiRST', match: ['TiRST'] },
    { section: A, name: 'Setup Engineer', match: ['Setup Engineer'] },
    { section: A, name: 'Full Grip Vision', match: ['full-grip-vision'] },
    { section: A, name: 'NLSG CC', match: ['NLSG-CC'] },
    // needed to drive, or looking after the PC: shown, never part of a test. why: what the screen says about it
    { section: A, name: 'Fanatec', match: ['FanatecService'], keep: true, why: WHEEL },
    { section: A, name: 'Pimax Play', match: ['PimaxHome', 'PVRGuardian', 'platform_runtime_*'], keep: true, why: HEADSET },
    { section: A, name: 'iRacing service', match: ['iRacingService64'], keep: true, why: 'iRacing needs it, so do not close it for a test' },
    { section: A, name: 'MSI Afterburner', match: ['MSIAfterburner'], keep: true, why: COOLING },
    { section: A, name: 'Fan Control', match: ['FanControl', 'FanControl.Service'], keep: true, why: COOLING },

    { section: C, name: 'TrackPro', match: ['trackpro*'] },
    { section: C, name: 'Coach Dave Delta', match: ['Coach Dave*'] },
    { section: C, name: 'trophi.ai', match: ['trophi.ai', 'trophi.ai.launcher'] },
    { section: C, name: 'Track Titan', match: ['TrackTitanDesktopApplication'] },
    { section: C, name: 'HotLap.ai', match: ['hotlapai', 'hotlap-agent', 'hotlap-agent-tray'] },
    { section: C, name: 'GO FAST', match: ['GOFast.App', 'GoFast.Vr'] },
    { section: C, name: 'AI Motor', match: ['AiMotor*'] },
    { section: C, name: 'Grid-and-Go', match: ['GridAndGo*', 'Grid-and-Go*', 'Grid and Go*'], unverified: true },
    { section: C, name: 'VRS', match: ['VrsOne*', 'virtualcoach*'] }
  ];
  root.TUNER_APP_LIST = list;
  if (typeof module === 'object' && module.exports) module.exports = list;
})(typeof self !== 'undefined' ? self : this);
