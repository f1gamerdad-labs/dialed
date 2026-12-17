using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Win32;

namespace TunerApp;

// ---------------------------------------------------------------------------------------------------------------------
// Stream Deck buttons: screens on and off for VR, opening and closing the headset software and SteamVR, and switching
// iRacing between driving, VR and replay. A button runs "Dialed.exe --deck <verb>" through a Windows scheduled task, so
// pressing it never shows the administrator prompt (which freezes a full-screen game). Dialed itself does not need to be open.
// ---------------------------------------------------------------------------------------------------------------------

sealed class DeckMonitor
{
    public string Id { get; set; } = ""; public string Name { get; set; } = "";
    public int X { get; set; } public int Y { get; set; } public int W { get; set; } public int H { get; set; } public int Hz { get; set; }
    public bool Primary { get; set; }
}

/// <summary>What the wizard remembers about this PC: the normal screen layout, which screens stay on, the headset program, and the saved iRacing settings.</summary>
sealed class DeckConfig
{
    public List<DeckMonitor> Normal { get; set; } = new();
    public List<string> VrKeep { get; set; } = new();
    public List<string> DriveKeep { get; set; } = new();   // empty means every screen
    public List<string> ReplayKeep { get; set; } = new();
    public string HeadsetName { get; set; } = "";
    public string HeadsetPath { get; set; } = "";
    public bool UseSteamVr { get; set; }
    public bool OpenIRacing { get; set; } = true;   // each iRacing button ends by opening iRacing
    public Dictionary<string, string> Profiles { get; set; } = new();   // "driving" | "vr" | "replay" -> when it was saved
    public string LayoutSaved { get; set; } = "";   // when the normal layout was saved, for the wizard to show
    public string Model { get; set; } = "20GBA9901";
    public List<string> Buttons { get; set; } = new();
    public string CurrentMode { get; set; } = "";   // "driving" or "replay": which saved set the live iRacing monitor file belongs to right now
    public string IRacingUiPath { get; set; } = "";   // the iRacing launcher, when it is not in its usual place
    public string ProfileCreated { get; set; } = "";   // when the Stream Deck profile was last made, for the guided test

    static string FilePath => Path.Combine(Paths.Data, "deck.json");
    public static string ProfilesDir => Path.Combine(Paths.Data, "deck");
    public static DeckConfig Load()
    {
        try { if (File.Exists(FilePath)) return JsonSerializer.Deserialize<DeckConfig>(File.ReadAllText(FilePath)) ?? new(); }
        catch (Exception ex) { Paths.Log_("stream deck settings unreadable: " + ex.Message); }
        return new();
    }
    public void Save()
    {
        Directory.CreateDirectory(Paths.Data);
        File.WriteAllText(FilePath, JsonSerializer.Serialize(this, new JsonSerializerOptions { WriteIndented = true }));
    }
}

/// <summary>Turns screens off and on using Windows' own display settings (the same calls the Display settings page uses). Nothing is installed.</summary>
static class Displays
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct DISPLAY_DEVICE
    {
        public int cb;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
        public int StateFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct DEVMODE
    {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
        public ushort dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra;
        public uint dmFields;
        public int dmPositionX, dmPositionY;
        public uint dmDisplayOrientation, dmDisplayFixedOutput;
        public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
        public ushort dmLogPixels;
        public uint dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency, dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight;
    }
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplayDevices(string? device, uint index, ref DISPLAY_DEVICE dd, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettings(string device, int mode, ref DEVMODE dm);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "ChangeDisplaySettingsExW")] static extern int ChangeDisplaySettingsEx(string device, ref DEVMODE dm, IntPtr hwnd, uint flags, IntPtr param);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "ChangeDisplaySettingsExW")] static extern int CommitDisplaySettings(string? device, IntPtr dm, IntPtr hwnd, uint flags, IntPtr param);
    [DllImport("user32.dll")] static extern int SetDisplayConfig(uint paths, IntPtr pathArray, uint modes, IntPtr modeArray, uint flags);

    const uint DM_POSITION = 0x20, DM_BITSPERPEL = 0x40000, DM_PELSWIDTH = 0x80000, DM_PELSHEIGHT = 0x100000, DM_DISPLAYFREQUENCY = 0x400000;
    const uint CDS_UPDATEREGISTRY = 1, CDS_SET_PRIMARY = 0x10, CDS_NORESET = 0x10000000;
    const uint SDC_TOPOLOGY_EXTEND = 0x4, SDC_APPLY = 0x80;

    public sealed record Screen(string Adapter, string Id, string Name, bool Attached, bool Primary, int X, int Y, int W, int H, int Hz)
    {
        public bool Headset => DeckChecks.IsHeadset(Name);
    }

    static DISPLAY_DEVICE NewDevice() => new() { cb = Marshal.SizeOf<DISPLAY_DEVICE>(), DeviceName = "", DeviceString = "", DeviceID = "", DeviceKey = "" };
    static DEVMODE NewMode() => new() { dmDeviceName = "", dmFormName = "", dmSize = (ushort)Marshal.SizeOf<DEVMODE>() };
    public static int ModeSize => Marshal.SizeOf<DEVMODE>();

    /// <summary>Every connected screen, on or off. The id is the screen's own address (which port and which model), so it survives Windows renumbering DISPLAY1, DISPLAY2.</summary>
    public static List<Screen> List()
    {
        var res = new List<Screen>();
        for (uint i = 0; ; i++)
        {
            var ad = NewDevice();
            if (!EnumDisplayDevices(null, i, ref ad, 0)) break;
            if ((ad.StateFlags & 0x8) != 0) continue;   // a mirroring driver, not a screen
            var mon = NewDevice();
            if (!EnumDisplayDevices(ad.DeviceName, 0, ref mon, 1) || string.IsNullOrEmpty(mon.DeviceID)) continue;
            bool attached = (ad.StateFlags & 1) != 0;
            var dm = NewMode();
            bool got = EnumDisplaySettings(ad.DeviceName, attached ? -1 : -2, ref dm);
            res.Add(new Screen(ad.DeviceName, mon.DeviceID, FriendlyName(mon.DeviceID, mon.DeviceString), attached, (ad.StateFlags & 4) != 0,
                got ? dm.dmPositionX : 0, got ? dm.dmPositionY : 0, got ? (int)dm.dmPelsWidth : 0, got ? (int)dm.dmPelsHeight : 0, got ? (int)dm.dmDisplayFrequency : 0));
        }
        return res;
    }

    /// <summary>The model name the screen reports about itself (EDID), for example "AG275QXN", or the generic name Windows gives.</summary>
    static string FriendlyName(string interfacePath, string fallback)
    {
        try
        {
            var p = interfacePath.Split('#');   // \\?\DISPLAY # AOC2790 # 5&1f2c&0&UID4355 # {guid}
            if (p.Length < 3) return fallback;
            using var key = Registry.LocalMachine.OpenSubKey($@"SYSTEM\CurrentControlSet\Enum\DISPLAY\{p[1]}\{p[2]}\Device Parameters");
            if (key?.GetValue("EDID") is byte[] edid && edid.Length >= 128)
                for (int o = 54; o <= 108; o += 18)
                    if (edid[o] == 0 && edid[o + 1] == 0 && edid[o + 3] == 0xFC)
                    {
                        var name = Encoding.ASCII.GetString(edid, o + 5, 13).Split('\n')[0].Trim();
                        if (name.Length > 0) return name;
                    }
            return p[1];
        }
        catch { return fallback; }
    }

    static string Why(int code) => code switch
    {
        0 => "ok", 1 => "Windows needs a restart", -1 => "Windows refused the change", -2 => "the screen does not support that mode", -3 => "the change could not be saved",
        -4 => "bad flags", -5 => "bad parameter", -6 => "the screens cannot be driven that way together", _ => "error " + code
    };

    static int Stage(string adapter, int x, int y, int w, int h, int hz, bool primary)
    {
        var dm = NewMode();
        dm.dmFields = DM_POSITION | DM_PELSWIDTH | DM_PELSHEIGHT | (w > 0 ? DM_BITSPERPEL : 0) | (hz > 0 ? DM_DISPLAYFREQUENCY : 0);
        dm.dmPositionX = x; dm.dmPositionY = y; dm.dmPelsWidth = (uint)w; dm.dmPelsHeight = (uint)h; dm.dmBitsPerPel = w > 0 ? 32u : 0u; dm.dmDisplayFrequency = (uint)hz;
        return ChangeDisplaySettingsEx(adapter, ref dm, IntPtr.Zero, CDS_UPDATEREGISTRY | CDS_NORESET | (primary ? CDS_SET_PRIMARY : 0), IntPtr.Zero);
    }
    static int Commit() => CommitDisplaySettings(null, IntPtr.Zero, IntPtr.Zero, 0, IntPtr.Zero);

    /// <summary>Windows' own "extend these displays": brings back every connected screen, wherever it was.</summary>
    static void ExtendAll() { try { SetDisplayConfig(0, IntPtr.Zero, 0, IntPtr.Zero, SDC_APPLY | SDC_TOPOLOGY_EXTEND); } catch (Exception ex) { Paths.Log_("extend all screens failed: " + ex.Message); } }

    /// <summary>Only the chosen screens stay on. Never turns every screen off, and puts everything back if the chosen ones do not come up.</summary>
    public static (bool ok, string message) Keep(IReadOnlyCollection<string> keepIds, List<DeckMonitor> normal)
    {
        try
        {
            var list = List();
            if (DeckChecks.IsSurround(list)) return (false, DeckChecks.SurroundMessage);
            // a headset that shows up as a screen is never turned off: that would break VR
            var keepSet = new HashSet<string>(keepIds); foreach (var h in list.Where(s => s.Headset)) keepSet.Add(h.Id);
            var keep = list.Where(s => keepSet.Contains(s.Id)).ToList();
            if (keep.Count == 0) return (false, "None of the screens you chose for this are connected, so nothing was changed.");
            if (keep.Any(s => !s.Attached)) { ExtendAll(); Thread.Sleep(1500); list = List(); keep = list.Where(s => keepSet.Contains(s.Id)).ToList(); }
            if (keep.Any(s => !s.Attached || s.W == 0)) return (false, "A screen you chose could not be switched on, so nothing was changed.");
            var first = keep.FirstOrDefault(s => s.Primary) ?? keep[0];
            int dx = first.X, dy = first.Y;
            foreach (var k in keep) { var r = Stage(k.Adapter, k.X - dx, k.Y - dy, k.W, k.H, k.Hz, k == first); if (r != 0) return Fail($"Could not keep {k.Name} on: {Why(r)}.", normal); }
            foreach (var s in list.Where(s => s.Attached && !keepSet.Contains(s.Id)))
            { var r = Stage(s.Adapter, 0, 0, 0, 0, 0, false); if (r != 0) return Fail($"Could not turn {s.Name} off: {Why(r)}.", normal); }
            var c = Commit();
            if (c != 0) return Fail("Windows did not apply the change: " + Why(c) + ".", normal);
            Thread.Sleep(1500);
            var now = List();
            if (keep.Any(k => !now.Any(n => n.Id == k.Id && n.Attached))) return Fail("The screens you chose did not stay on.", normal);
            return (true, "");
        }
        catch (Exception ex) { Paths.Log_("screens keep failed: " + ex); return Fail("Could not change the screens: " + ex.Message, normal); }
    }

    static (bool, string) Fail(string message, List<DeckMonitor> normal)
    {
        Paths.Log_("screens: " + message + " Putting every screen back.");
        Restore(normal);
        return (false, message + " Dialed put your screens back.");
    }

    /// <summary>Back to the saved normal layout: every screen on, in its saved place, size and refresh rate.</summary>
    public static (bool ok, string message) Restore(List<DeckMonitor> normal)
    {
        try
        {
            ExtendAll(); Thread.Sleep(1500);
            if (normal.Count == 0) return (true, "All your screens are on. (No layout was saved, so Windows chose where they sit.)");
            var list = List(); int missing = 0, bad = 0;
            foreach (var m in normal.OrderByDescending(m => m.Primary))
            {
                var s = list.FirstOrDefault(x => x.Id == m.Id);
                if (s == null) { missing++; continue; }
                if (Stage(s.Adapter, m.X, m.Y, m.W, m.H, m.Hz, m.Primary) != 0) bad++;
            }
            var c = Commit();
            if (c != 0) return (false, "Windows did not apply your saved layout: " + Why(c) + ". Your screens are on.");
            return (true, missing + bad == 0 ? "" : $"Your screens are on. {missing + bad} of {normal.Count} could not be put exactly where they were.");
        }
        catch (Exception ex) { Paths.Log_("screens restore failed: " + ex); return (false, "Could not restore the layout: " + ex.Message); }
    }

    /// <summary>The screens as they are right now, ready to save as "normal".</summary>
    public static List<DeckMonitor> Snapshot() => List().Where(s => s.Attached && s.W > 0).Select(s => new DeckMonitor
    { Id = s.Id, Name = s.Name, X = s.X, Y = s.Y, W = s.W, H = s.H, Hz = s.Hz, Primary = s.Primary }).ToList();
}

/// <summary>Finds headset software on this PC (through its Start menu shortcut) and SteamVR.</summary>
static class DeckSoftware
{
    static readonly (string name, string pattern)[] Known =
    {
        ("Pimax Play", @"^pimax"), ("Meta Quest Link", @"oculus|meta quest link|meta horizon"), ("Virtual Desktop Streamer", @"virtual desktop streamer"),
        ("VIVE Console", @"vive (console|hub)|vive business streaming"), ("Varjo Base", @"^varjo base"), ("HP Reverb / Mixed Reality", @"mixed reality portal"),
        ("Pico Connect", @"pico connect"), ("Steam Link / VR streaming", @"^steam link$"),
    };

    public sealed record Found(string Name, string Path);

    public static List<Found> Headsets()
    {
        var res = new List<Found>();
        try
        {
            var roots = new[] { Environment.GetFolderPath(Environment.SpecialFolder.CommonStartMenu), Environment.GetFolderPath(Environment.SpecialFolder.StartMenu) };
            var type = Type.GetTypeFromProgID("WScript.Shell");
            if (type == null) return res;
            dynamic? shell = Activator.CreateInstance(type);
            foreach (var root in roots.Where(Directory.Exists))
                foreach (var lnk in Directory.EnumerateFiles(Path.Combine(root, "Programs"), "*.lnk", SearchOption.AllDirectories))
                {
                    var label = Path.GetFileNameWithoutExtension(lnk);
                    var hit = Known.FirstOrDefault(k => System.Text.RegularExpressions.Regex.IsMatch(label, k.pattern, System.Text.RegularExpressions.RegexOptions.IgnoreCase));
                    if (hit.name == null) continue;
                    string target = "";
                    try { target = (string)shell!.CreateShortcut(lnk).TargetPath; } catch { /* a Windows app shortcut has no program file */ }
                    if (target.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) && File.Exists(target) && !res.Any(r => r.Path.Equals(target, StringComparison.OrdinalIgnoreCase)))
                        res.Add(new Found(label, target));
                }
        }
        catch (Exception ex) { Paths.Log_("headset search failed: " + ex.Message); }
        return res;
    }

    public sealed record StreamDeckApp(bool Installed, bool Running, string Path, string[] Models, string Version, string[] UnknownModels, bool ProfileExists);

    /// <summary>Is Elgato's Stream Deck software on this PC, is it open, and which kinds of deck has it met (a hardware deck or the phone app)?</summary>
    public static StreamDeckApp StreamDeck(string model = "")
    {
        bool running = false; string path = "";
        try
        {
            foreach (var p in Process.GetProcessesByName("StreamDeck"))
            {
                running = true;
                try { if (path.Length == 0) path = p.MainModule?.FileName ?? ""; } catch { /* an elevated copy cannot always be read */ }
                p.Dispose();
            }
            if (path.Length == 0)
                foreach (var pf in new[] { Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86) })
                {
                    var c = System.IO.Path.Combine(pf, "Elgato", "StreamDeck", "StreamDeck.exe");
                    if (File.Exists(c)) { path = c; break; }
                }
        }
        catch (Exception ex) { Paths.Log_("stream deck search failed: " + ex.Message); }
        string version = ""; try { if (path.Length > 0) version = FileVersionInfo.GetVersionInfo(path).FileVersion ?? ""; } catch { /* unreadable */ }
        var all = DeckProfile.AllModels();
        var usable = DeckProfile.All().Select(m => m.Id).ToHashSet();
        return new StreamDeckApp(running || path.Length > 0, running, path, all.Where(usable.Contains).ToArray(), version,
            all.Where(m => !usable.Contains(m)).ToArray(), DeckProfile.Installed(DeckProfile.ProfileName, model));
    }

    public static bool SteamVrInstalled()
    {
        try { return SimService.SteamLibraries().Any(l => Directory.Exists(Path.Combine(l, "steamapps", "common", "SteamVR"))); }
        catch { return false; }
    }

    public static string? IRacingUi(string custom = "")
    {
        if (custom.Length > 0 && File.Exists(custom)) return custom;
        foreach (var pf in new[] { Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) })
        {
            var p = Path.Combine(pf, "iRacing", "ui", "iRacingUI.exe");
            if (File.Exists(p)) return p;
        }
        return null;
    }

    /// <summary>Names of the programs running from a folder (a headset program starts several), so closing it closes them all.</summary>
    public static string[] ProgramsIn(string dir)
    {
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var prefix = dir.TrimEnd('\\') + "\\";
        foreach (var p in Process.GetProcesses())
        {
            try { var f = p.MainModule?.FileName; if (f != null && f.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) names.Add(p.ProcessName); }
            catch { /* a system process cannot be read, and is not ours */ }
            finally { p.Dispose(); }
        }
        return names.ToArray();
    }
}

static class DeckActions
{
    public static readonly string[] Verbs = { "vr-on", "vr-off", "headset-open", "headset-close", "steamvr-open", "steamvr-close", "iracing-driving", "iracing-vr", "iracing-replay", "vr-start", "vr-stop" };

    public static string Label(string verb) => verb switch
    {
        "vr-on" => "VR on", "vr-off" => "VR off", "headset-open" => "Open headset software", "headset-close" => "Close headset software", "steamvr-open" => "Open SteamVR",
        "steamvr-close" => "Close SteamVR", "iracing-driving" => "iRacing Driving", "iracing-vr" => "iRacing VR", "iracing-replay" => "iRacing Replay", "vr-start" => "Start VR", "vr-stop" => "Stop VR", _ => verb
    };
    static readonly string[] SteamVrPrograms = { "vrserver", "vrmonitor", "vrcompositor", "vrdashboard", "vrstartup", "vrwebhelper" };

    public static string ProfileFile(string name) => Path.Combine(DeckConfig.ProfilesDir, name + ".ini");
    static string LiveFile(string name) => name == "vr" ? "rendererDX11OpenXR.ini" : "rendererDX11Monitor.ini";

    public static async Task<(bool ok, string message)> RunAsync(string verb, DeckConfig? cfg = null)
    {
        cfg ??= DeckConfig.Load();
        Paths.Log_("stream deck button: " + verb);
        try
        {
            switch (verb)
            {
                case "vr-on": return Screens(cfg.VrKeep, cfg, "VR");
                case "vr-off": return Displays.Restore(cfg.Normal);
                case "vr-start": return await VrStartAsync(cfg);
                case "vr-stop": return await VrStopAsync(cfg);
                case "driving-screens": return DrivingScreens(cfg);
                case "replay-screens": return Screens(cfg.ReplayKeep, cfg, "Replay");
                case "headset-open": return HeadsetOpen(cfg);
                case "headset-close": return await HeadsetCloseAsync(cfg);
                case "steamvr-open": return SteamVrOpen();
                case "steamvr-close": return await SteamVrCloseAsync();
                case "iracing-driving": return await IRacingAsync("driving", cfg);
                case "iracing-vr": return await IRacingAsync("vr", cfg);
                case "iracing-replay": return await IRacingAsync("replay", cfg);
                default: return (false, "Unknown button: " + verb);
            }
        }
        catch (Exception ex) { Paths.Log_("stream deck button failed: " + ex); return (false, ex.Message); }
    }

    static (bool, string) HeadsetOpen(DeckConfig cfg)
    {
        if (!File.Exists(cfg.HeadsetPath)) return (false, "Your headset program was not found. Choose it again in Dialed.");
        return Unelevated.OpenTarget(cfg.HeadsetPath) ? (true, "") : (false, "Could not start " + cfg.HeadsetName + ".");
    }
    static async Task<(bool, string)> HeadsetCloseAsync(DeckConfig cfg)
    {
        if (!File.Exists(cfg.HeadsetPath)) return (false, "Your headset program was not found. Choose it again in Dialed.");
        var names = DeckSoftware.ProgramsIn(Path.GetDirectoryName(cfg.HeadsetPath)!);
        return await SimService.CloseProcessesAsync(names, cfg.HeadsetName, () => names.Any(n => Process.GetProcessesByName(n).Length > 0), 15000, 6000);
    }
    static (bool, string) SteamVrOpen() => Unelevated.OpenTarget("steam://rungameid/250820") ? (true, "") : (false, "Could not start SteamVR through Steam.");
    static async Task<(bool, string)> SteamVrCloseAsync()
    {
        bool Open() => SteamVrPrograms.Any(n => Process.GetProcessesByName(n).Length > 0);
        var polite = await SimService.CloseProcessesAsync(SteamVrPrograms, "SteamVR", Open, 8000, 6000);
        if (polite.ok) return polite;
        // SteamVR's own helper windows (vrwebhelper) ignore a polite close, and nothing is lost by ending them once the rest has shut down
        foreach (var p in SteamVrPrograms.SelectMany(n => Process.GetProcessesByName(n))) { try { p.Kill(true); } catch { /* already gone */ } }
        await Task.Delay(1500);
        return Open() ? polite : (true, "");
    }

    /// <summary>One press to start VR: the VR screens, then the headset software, then SteamVR (each only if it is set up).</summary>
    static async Task<(bool, string)> VrStartAsync(DeckConfig cfg)
    {
        var screens = Screens(cfg.VrKeep, cfg, "VR");
        if (!screens.Item1) return screens;
        var problems = new List<string>();
        if (File.Exists(cfg.HeadsetPath)) { var r = HeadsetOpen(cfg); if (!r.Item1) problems.Add(r.Item2); await Task.Delay(2000); }
        if (cfg.UseSteamVr) { var r = SteamVrOpen(); if (!r.Item1) problems.Add(r.Item2); }
        return problems.Count == 0 ? (true, "") : (false, string.Join(" ", problems));
    }

    /// <summary>One press to stop VR: SteamVR and the headset software close first, and then every screen comes back, even if one of them would not close.</summary>
    static async Task<(bool, string)> VrStopAsync(DeckConfig cfg)
    {
        var problems = new List<string>();
        if (cfg.UseSteamVr) { var r = await SteamVrCloseAsync(); if (!r.Item1) problems.Add(r.Item2); }
        if (File.Exists(cfg.HeadsetPath)) { var r = await HeadsetCloseAsync(cfg); if (!r.Item1) problems.Add(r.Item2); }
        var back = Displays.Restore(cfg.Normal);
        if (!back.ok) problems.Add(back.message);
        return problems.Count == 0 ? (true, "") : (false, string.Join(" ", problems));
    }

    /// <summary>The screens for driving: every screen in the saved layout unless the player chose fewer.</summary>
    static (bool, string) DrivingScreens(DeckConfig cfg)
    {
        var all = cfg.Normal.Select(m => m.Id).ToHashSet();
        var keep = cfg.DriveKeep.Where(all.Contains).ToList();
        if (keep.Count == 0 || keep.Count == all.Count) return Displays.Restore(cfg.Normal);
        // bring everything back first, so a screen that was off for VR is on, then turn off the ones driving does not use
        var back = Displays.Restore(cfg.Normal);
        if (!back.ok && back.message.Length > 0 && !back.message.StartsWith("Your screens are on")) return back;
        return Screens(keep, cfg, "driving");
    }

    static (bool, string) Screens(List<string> keep, DeckConfig cfg, string what)
    {
        if (keep.Count == 0) return (false, $"You have not chosen which screens stay on for {what}. Open Dialed, Stream Deck.");
        if (cfg.Normal.Count == 0) return (false, "Dialed has not saved your normal screen layout yet. Open Dialed, Stream Deck.");
        return Displays.Keep(keep, cfg.Normal);
    }

    static bool SameFile(string a, string b) => File.Exists(a) && File.Exists(b) && File.ReadAllBytes(a).AsSpan().SequenceEqual(File.ReadAllBytes(b));
    static string Stamp() => DateTime.Now.ToString("d MMM HH:mm");

    static string? IniValue(string[] lines, string key)
    {
        var line = lines.FirstOrDefault(l => l.StartsWith(key + "=", StringComparison.OrdinalIgnoreCase));
        return line?.Substring(key.Length + 1).Split(';')[0].Trim();
    }

    /// <summary>True when the live monitor file no longer describes the screens the saved set was made for: a different number of screens or window size, or angled side screens that are now flat.
    /// iRacing writes a file like that when it starts without all the screens, or its settings are reset.</summary>
    static bool ScreenSetupChanged(string live, string saved)
    {
        var now = File.ReadAllLines(live); var was = File.ReadAllLines(saved);
        if (new[] { "NumMonitors", "windowedWidth", "windowedHeight" }.Any(k => IniValue(was, k) is { } v && IniValue(now, k) != v)) return true;
        double Angle(string[] l) => double.TryParse(IniValue(l, "ScreenAngles"), NumberStyles.Float, CultureInfo.InvariantCulture, out var a) ? a : 0;
        return Angle(was) > 0 && Angle(now) == 0;
    }

    /// <summary>Keeps one earlier copy of a saved set before it is written over.</summary>
    public static void KeepPrevious(string set)
    {
        if (File.Exists(set)) File.Copy(set, Path.ChangeExtension(set, ".previous.ini"), true);
    }

    /// <summary>Switches the live iRacing settings file (the monitor file for driving and replay, the VR file for VR) to a saved set. Before it does, whatever the player changed since
    /// the last switch is kept: the live file is copied back into the set it belongs to, so a change made in iRacing, or applied by Dialed, is never lost to an older saved set.
    /// The exception is a monitor file whose screen setup no longer matches: the saved set stays as it was, and keptSaved is told which one.
    /// The VR file is always the player's own, so it is kept as it is. The file that was there is backed up first. Returns the backup's path.</summary>
    public static string ApplySavedSet(string mode, DeckConfig cfg, string docs, string backups, string sets, Action<string>? keptSaved = null)
    {
        var live = Path.Combine(docs, LiveFile(mode));
        string Saved(string m) => Path.Combine(sets, m + ".ini");
        Directory.CreateDirectory(sets);
        var inUse = mode == "vr" ? "vr" : (cfg.CurrentMode is "driving" or "replay" ? cfg.CurrentMode : "");
        if (inUse.Length > 0 && File.Exists(live) && File.Exists(Saved(inUse)) && !SameFile(live, Saved(inUse)))
        {
            if (inUse != "vr" && ScreenSetupChanged(live, Saved(inUse))) keptSaved?.Invoke(inUse);
            else { KeepPrevious(Saved(inUse)); File.Copy(live, Saved(inUse), true); cfg.Profiles[inUse] = Stamp(); }
        }
        var backup = "";
        if (File.Exists(live))
        {
            Directory.CreateDirectory(backups);
            backup = Backup.NewPath(backups, Path.GetFileNameWithoutExtension(live), ".ini");
            File.Copy(live, backup);
        }
        if (mode != "vr") { File.Copy(Saved(mode), live, true); cfg.CurrentMode = mode; }
        else if (!File.Exists(live) && File.Exists(Saved("vr"))) File.Copy(Saved("vr"), live);
        return backup;
    }

    /// <summary>Closes the iRacing SIM politely (never iRacing's launcher), backs up the live settings file, puts the saved settings in, sets the screens, and opens the launcher if it is not already open.</summary>
    static async Task<(bool, string)> IRacingAsync(string mode, DeckConfig cfg)
    {
        var sim = SimService.IRacing;
        var saved = ProfileFile(mode);
        if (!File.Exists(saved)) return (false, $"No {mode} settings are saved yet. Open Dialed, Stream Deck, and save them.");
        var closed = await SimService.CloseAsync(sim);
        if (!closed.ok) return (false, closed.message);
        var note = "";
        ApplySavedSet(mode, cfg, Paths.IRacingDocs, Paths.Backups, DeckConfig.ProfilesDir, kept =>
        {
            note = $"iRacing's screen setup had changed since your {kept} settings were saved, so Dialed did not save over them. The changed file is in Dialed's backups.";
            Paths.Log_("stream deck: " + note);
        });
        try { cfg.Save(); } catch (Exception ex) { Paths.Log_("stream deck: could not remember the iRacing mode: " + ex.Message); }
        var screens = mode == "driving" ? DrivingScreens(cfg) : mode == "vr" ? Screens(cfg.VrKeep, cfg, "VR") : Screens(cfg.ReplayKeep, cfg, "Replay");
        if (!screens.Item1) return (false, "iRacing's settings were switched, but the screens: " + screens.Item2);
        if (cfg.OpenIRacing)
        {
            var ui = DeckSoftware.IRacingUi(cfg.IRacingUiPath);
            if (ui == null) Paths.Log_("stream deck: iRacing's launcher was not found, so it was not opened");
            else if (Process.GetProcessesByName("iRacingUI").Length == 0) Unelevated.OpenTarget(ui);
        }
        return (true, note);
    }
}

/// <summary>One scheduled task per button. A task set to run with the highest rights starts without the administrator prompt.</summary>
static class DeckTasks
{
    public static string Name(string verb) => @"Dialed\" + verb;

    static (int code, string output) Schtasks(string args)
    {
        using var p = Process.Start(new ProcessStartInfo("schtasks.exe", args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true })!;
        var text = p.StandardOutput.ReadToEnd() + p.StandardError.ReadToEnd();
        p.WaitForExit(20000);
        return (p.ExitCode, text.Trim());
    }

    public static string Xml(string verb, string exe, string sid, string extra = "") => $@"<?xml version=""1.0"" encoding=""UTF-16""?>
<Task version=""1.2"" xmlns=""http://schemas.microsoft.com/windows/2004/02/mit/task"">
  <RegistrationInfo><Description>Dialed Stream Deck button: {verb}</Description></RegistrationInfo>
  <Principals><Principal id=""Author""><UserId>{sid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>Parallel</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate><StartWhenAvailable>false</StartWhenAvailable><AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled><Hidden>false</Hidden><ExecutionTimeLimit>PT3M</ExecutionTimeLimit><Priority>5</Priority>
  </Settings>
  <Actions Context=""Author""><Exec><Command>{System.Security.SecurityElement.Escape(exe)}</Command><Arguments>--deck {verb}{System.Security.SecurityElement.Escape(extra)}</Arguments></Exec></Actions>
</Task>";

    public static string Arguments(string verb) => $"--deck {verb}" + (Paths.DataOverride is { } own ? $" --data=\"{own}\"" : "");

    /// <summary>The program and arguments a button's task runs now, or null when there is no such task.</summary>
    public static (string command, string arguments)? Current(string verb)
    {
        var (code, text) = Schtasks($"/query /xml /tn \"{Name(verb)}\"");
        if (code != 0) return null;
        try
        {
            var doc = new System.Xml.XmlDocument(); doc.LoadXml(text.TrimStart('\uFEFF'));
            var ns = new System.Xml.XmlNamespaceManager(doc.NameTable); ns.AddNamespace("t", "http://schemas.microsoft.com/windows/2004/02/mit/task");
            return (doc.SelectSingleNode("//t:Exec/t:Command", ns)?.InnerText ?? "", System.Net.WebUtility.HtmlDecode(doc.SelectSingleNode("//t:Exec/t:Arguments", ns)?.InnerText ?? ""));
        }
        catch { return null; }
    }

    /// <summary>Called when Dialed starts: if the buttons were set up for another copy of Dialed (it moved, or was reinstalled somewhere else), point them at this one.</summary>
    public static void KeepCurrent(DeckConfig cfg, string exe)
    {
        try
        {
            if (cfg.Buttons.Count == 0 || DeckChecks.InstallProblem(exe, Paths.DataOverride != null).Length > 0) return;
            var stale = cfg.Buttons.Any(v => Current(v) is not { } c || !c.command.Equals(exe, StringComparison.OrdinalIgnoreCase) || c.arguments != Arguments(v));
            if (!stale) return;
            var r = Install(cfg.Buttons, exe);
            Paths.Log_("stream deck: the buttons pointed at another copy of Dialed, " + (r.ok ? "now they point here" : "and could not be updated: " + r.message));
        }
        catch (Exception ex) { Paths.Log_("stream deck: could not check the buttons: " + ex.Message); }
    }

    public static (bool ok, string message) Install(IEnumerable<string> verbs, string exe)
    {
        var problem = DeckChecks.InstallProblem(exe, Paths.DataOverride != null);
        if (problem.Length > 0) return (false, problem);
        var sid = System.Security.Principal.WindowsIdentity.GetCurrent().User?.Value ?? "";
        var tmp = Path.Combine(Path.GetTempPath(), "dialed-deck-task.xml");
        try
        {
            foreach (var v in verbs)
            {
                // a copy started with its own data folder (a test copy) must give its buttons the same folder, or they would not find the saved setup
                File.WriteAllText(tmp, Xml(v, exe, sid, Arguments(v).Substring(("--deck " + v).Length)), Encoding.Unicode);
                var (code, text) = Schtasks($"/create /tn \"{Name(v)}\" /xml \"{tmp}\" /f");
                if (code != 0) { Paths.Log_($"scheduled task {v} failed: {text}"); return (false, $"Windows would not set up the {v} button: {text}"); }
            }
            return (true, "");
        }
        finally { try { File.Delete(tmp); } catch { /* temp file */ } }
    }

    public static void RemoveAll() { foreach (var v in DeckActions.Verbs) Schtasks($"/delete /tn \"{Name(v)}\" /f"); }
    public static bool Exists(string verb) => Schtasks($"/query /tn \"{Name(verb)}\"").code == 0;
}

/// <summary>Writes a Stream Deck profile (.streamDeckProfile) with the chosen buttons placed for the chosen model, each button running its task through a small launcher file.</summary>
static class DeckProfile
{
    public sealed record Model(string Id, string Label, int Cols, int Rows);
    public static readonly Model[] Models =
    {
        new("20GBA9901", "Stream Deck, 15 keys", 5, 3), new("20GAI9901", "Stream Deck Mini, 6 keys", 3, 2),
        new("20GAT9901", "Stream Deck XL, 32 keys", 8, 4), new("VSD2/WiFi", "Stream Deck Mobile, the phone app", 3, 2),
    };

    /// <summary>The key grid Stream Deck itself uses for a deck: the biggest column and row in the profiles it has made for that deck. A phone can show 6, 15 or 32 keys, so this is read, not assumed.</summary>
    public static (int cols, int rows)? GridFromProfiles(string model)
    {
        try
        {
            int maxC = -1, maxR = -1;
            if (!Directory.Exists(ProfilesRoot)) return null;
            foreach (var top in Directory.EnumerateDirectories(ProfilesRoot, "*.sdProfile"))
            {
                JsonNode? m = null; try { m = JsonNode.Parse(File.ReadAllText(Path.Combine(top, "manifest.json"))); } catch { continue; }
                if (m?["Device"]?["Model"]?.GetValue<string>() != model) continue;
                foreach (var page in Directory.EnumerateFiles(Path.Combine(top, "Profiles"), "manifest.json", SearchOption.AllDirectories))
                {
                    JsonNode? p = null; try { p = JsonNode.Parse(File.ReadAllText(page)); } catch { continue; }
                    if (p?["Controllers"]?[0]?["Actions"] is not JsonObject acts) continue;
                    foreach (var k in acts)
                    {
                        var parts = k.Key.Split(',');
                        if (parts.Length == 2 && int.TryParse(parts[0], out var c) && int.TryParse(parts[1], out var r)) { maxC = Math.Max(maxC, c); maxR = Math.Max(maxR, r); }
                    }
                }
            }
            return maxC >= 0 ? (maxC + 1, maxR + 1) : null;
        }
        catch { return null; }
    }

    /// <summary>Every deck the player can choose: the ones Dialed knows, and any other deck Stream Deck has set up here, with its layout read from Stream Deck.</summary>
    public static List<Model> All()
    {
        var list = new List<Model>();
        foreach (var m in Models)
        {
            var g = GridFromProfiles(m.Id);
            list.Add(g is { } r ? m with { Cols = r.cols, Rows = r.rows } : m);
        }
        foreach (var id in AllModels().Where(id => list.All(m => m.Id != id)))
        {
            var g = GridFromProfiles(id);
            if (g is { } r) list.Add(new Model(id, id.StartsWith("VSD2/", StringComparison.Ordinal) ? "Stream Deck Mobile, the phone app (" + id + ")" : "Your Stream Deck (" + id + ")", r.cols, r.rows));
        }
        return list;
    }
    public const string ProfileName = "Dialed VR and iRacing";
    // best first when a small deck cannot hold everything. A small deck (a Mini, the phone app) gets the one-press VR buttons early; a big one has room for the separate ones.
    static readonly string[] Order = { "iracing-driving", "iracing-vr", "iracing-replay", "vr-on", "vr-off", "steamvr-open", "steamvr-close", "headset-open", "headset-close", "vr-start", "vr-stop" };
    static readonly string[] SmallOrder = { "iracing-driving", "iracing-vr", "iracing-replay", "vr-start", "vr-stop", "vr-off", "vr-on", "steamvr-open", "steamvr-close", "headset-open", "headset-close" };
    public static string[] OrderFor(Model m) => m.Cols * m.Rows <= 8 ? SmallOrder : Order;
    /// <summary>Start VR and Stop VR already do these, so a deck never gets both (the wizard does not let you pick both, and this keeps it so for any profile).</summary>
    public static readonly Dictionary<string, string[]> Covers = new()
    {
        ["vr-start"] = new[] { "vr-on", "steamvr-open", "headset-open" }, ["vr-stop"] = new[] { "vr-off", "steamvr-close", "headset-close" },
    };
    public static List<string> WithoutCovered(IEnumerable<string> verbs) { var l = verbs.ToList(); return l.Where(v => !Covers.Any(c => l.Contains(c.Key) && c.Value.Contains(v))).ToList(); }

    public static string Title(string verb, string headset) => verb switch
    {
        "vr-on" => "VR\nON", "vr-off" => "VR\nOFF", "steamvr-open" => "Open\nSteamVR", "steamvr-close" => "Close\nSteamVR",
        "headset-open" => "Open\n" + Short(headset), "headset-close" => "Close\n" + Short(headset),
        "iracing-driving" => "iRacing\nDriving", "iracing-vr" => "iRacing\nVR", "iracing-replay" => "iRacing\nReplay", "vr-start" => "START\nVR", "vr-stop" => "STOP\nVR", _ => verb
    };
    static string Short(string name) { var n = string.IsNullOrWhiteSpace(name) ? "headset" : name.Trim(); return n.Length > 11 ? n[..11].TrimEnd() : n; }

    /// <summary>The id Stream Deck gave this PC's deck, found in a profile it already made for the same model, so the import goes to the connected deck.</summary>
    static string DeviceUuid(string model)
    {
        try
        {
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Elgato", "StreamDeck", "ProfilesV3");
            foreach (var f in Directory.EnumerateFiles(dir, "manifest.json", SearchOption.AllDirectories).Where(f => Path.GetFileName(Path.GetDirectoryName(f))!.EndsWith(".sdProfile")))
            {
                var d = JsonNode.Parse(File.ReadAllText(f))?["Device"];
                if (d?["Model"]?.GetValue<string>() == model && d["UUID"]?.GetValue<string>() is { Length: > 0 } u) return u;
            }
        }
        catch { /* no Stream Deck app data: a blank id is fine */ }
        return "";
    }

    static string ProfilesRoot => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Elgato", "StreamDeck", "ProfilesV3");
    static IEnumerable<(JsonNode node, string file)> TopManifests()
    {
        if (!Directory.Exists(ProfilesRoot)) yield break;
        foreach (var f in Directory.EnumerateFiles(ProfilesRoot, "manifest.json", SearchOption.AllDirectories).Where(f => Path.GetFileName(Path.GetDirectoryName(f))!.EndsWith(".sdProfile")))
        {
            JsonNode? n = null; try { n = JsonNode.Parse(File.ReadAllText(f)); } catch { /* being written */ }
            if (n != null) yield return (n, f);
        }
    }

    /// <summary>Every kind of deck Stream Deck has already set up on this PC, including ones Dialed does not know yet.</summary>
    public static string[] AllModels()
    {
        try { return TopManifests().Select(t => t.node["Device"]?["Model"]?.GetValue<string>() ?? "").Where(m => m.Length > 0).Distinct().ToArray(); }
        catch { return Array.Empty<string>(); }
    }

    /// <summary>The decks Dialed knows, from the ones Stream Deck has set up, so the right one can be preselected.</summary>
    public static string[] KnownModels() => All().Select(m => m.Id).Where(id => AllModels().Contains(id)).ToArray();

    /// <summary>Has Stream Deck got a profile with this name for this kind of deck? With "since", only one it made after that moment, which is how an import is confirmed. Without it,
    /// any such profile, which is how a second copy is warned about. (Your 15-key deck's profile is no sign that the phone has one.)</summary>
    public static bool Installed(string name, string model, DateTime? since = null)
    {
        try
        {
            return TopManifests().Any(t => t.node["Name"]?.GetValue<string>() is { } n && (n == name || n.StartsWith(name + " ", StringComparison.Ordinal))
                && t.node["Device"]?["Model"]?.GetValue<string>() == model && (since == null || File.GetLastWriteTime(t.file) >= since.Value.AddSeconds(-2)));
        }
        catch { return false; }
    }

    static byte[] Icon(string title, bool wide)
    {
        using var bmp = new Bitmap(144, 144);
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias; g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
            g.Clear(Color.FromArgb(18, 10, 34));
            using (var br = new LinearGradientBrush(new Rectangle(0, 0, 144, 144), Color.FromArgb(255, 138, 31), Color.FromArgb(155, 77, 255), 45f))
            using (var pen = new Pen(br, 10)) g.DrawRectangle(pen, 5, 5, 134, 134);
            var lines = title.Split('\n');
            using var big = new Font("Segoe UI", lines.Any(l => l.Length > 8) ? 20f : 24f, FontStyle.Bold, GraphicsUnit.Pixel);
            using var fmt = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
            g.DrawString(string.Join("\n", lines), big, Brushes.White, new RectangleF(8, 8, 128, 128), fmt);
        }
        using var ms = new MemoryStream(); bmp.Save(ms, ImageFormat.Png); return ms.ToArray();
    }

    /// <summary>Returns the profile's full path, and how many of the chosen buttons did not fit on a small deck.</summary>
    public static (string path, int dropped) Create(string modelId, IEnumerable<string> verbs, string launcherDir, string headsetName, string outDir)
    {
        var model = All().First(m => m.Id == modelId);
        var chosen = OrderFor(model).Where(WithoutCovered(verbs).Contains).ToList();
        string name = ProfileName;
        int room = model.Cols * model.Rows, dropped = Math.Max(0, chosen.Count - room);
        chosen = chosen.Take(room).ToList();
        string top = Guid.NewGuid().ToString().ToUpperInvariant(), page = Guid.NewGuid().ToString().ToUpperInvariant(), home = Guid.NewGuid().ToString().ToUpperInvariant();
        Directory.CreateDirectory(outDir);
        var safeModel = string.Concat(model.Id.Select(c => Path.GetInvalidFileNameChars().Contains(c) ? '-' : c));   // the phone's model is "VSD2/WiFi"
        var path = Path.Combine(outDir, $"{name} ({safeModel}).streamDeckProfile");
        if (File.Exists(path)) File.Delete(path);

        var actions = new JsonObject();
        var images = new Dictionary<string, byte[]>();
        for (int i = 0; i < chosen.Count; i++)
        {
            var verb = chosen[i]; var title = Title(verb, headsetName);
            string img = "K" + i.ToString("00") + ".png";
            images["Images/" + img] = Icon(title, false);
            actions[$"{i % model.Cols},{i / model.Cols}"] = new JsonObject
            {
                ["ActionID"] = Guid.NewGuid().ToString(), ["LinkedTitle"] = true, ["Name"] = "Open",
                ["Plugin"] = new JsonObject { ["Name"] = "Open", ["UUID"] = "com.elgato.streamdeck.system.open", ["Version"] = "1.0" },
                ["Resources"] = null, ["Settings"] = new JsonObject { ["path"] = Path.Combine(launcherDir, verb + ".bat") },
                ["State"] = 0,
                ["States"] = new JsonArray(new JsonObject { ["Image"] = "Images/" + img, ["Title"] = "", ["ShowTitle"] = false }),
                ["UUID"] = "com.elgato.streamdeck.system.open",
            };
        }
        var pageManifest = new JsonObject { ["Controllers"] = new JsonArray(new JsonObject { ["Actions"] = actions, ["Type"] = "Keypad" }), ["Icon"] = "", ["Name"] = "" };
        var homeManifest = new JsonObject { ["Controllers"] = new JsonArray(new JsonObject { ["Actions"] = null, ["Type"] = "Keypad" }), ["Icon"] = "", ["Name"] = "" };
        var topManifest = new JsonObject
        {
            ["Device"] = new JsonObject { ["Model"] = model.Id, ["UUID"] = DeviceUuid(model.Id) }, ["Name"] = name,
            ["Pages"] = new JsonObject { ["Current"] = page.ToLowerInvariant(), ["Default"] = home.ToLowerInvariant(), ["Pages"] = new JsonArray(page.ToLowerInvariant()) },
            ["Version"] = "3.0",
        };
        var package = new JsonObject
        {
            ["AppVersion"] = "7.4.2.22730", ["DeviceModel"] = model.Id, ["DeviceSettings"] = null, ["FormatVersion"] = 1, ["OSType"] = "Windows",
            ["OSVersion"] = Environment.OSVersion.Version.ToString(), ["RequiredPlugins"] = new JsonArray(),
        };

        using (var zip = ZipFile.Open(path, ZipArchiveMode.Create))
        {
            void Text(string entry, string text) { var e = zip.CreateEntry(entry); using var w = new StreamWriter(e.Open(), new UTF8Encoding(false)); w.Write(text); }
            void Bytes(string entry, byte[] data) { var e = zip.CreateEntry(entry); using var s = e.Open(); s.Write(data); }
            string root = $"Profiles/{top}.sdProfile/";
            Text("package.json", package.ToJsonString());
            zip.CreateEntry(root);
            Text(root + "manifest.json", topManifest.ToJsonString());
            zip.CreateEntry(root + "Profiles/");
            zip.CreateEntry(root + $"Profiles/{home}/"); zip.CreateEntry(root + $"Profiles/{home}/Images/");
            Text(root + $"Profiles/{home}/manifest.json", homeManifest.ToJsonString());
            zip.CreateEntry(root + $"Profiles/{page}/"); zip.CreateEntry(root + $"Profiles/{page}/Images/");
            Text(root + $"Profiles/{page}/manifest.json", pageManifest.ToJsonString());
            foreach (var kv in images) Bytes(root + $"Profiles/{page}/" + kv.Key, kv.Value);
        }
        return (path, dropped);
    }

    /// <summary>Where the button files go. Stream Deck's Open action is happiest with a plain path, with no spaces and no user folder, so the shared ProgramData folder comes first
    /// (Dialed runs as administrator and can write there); Documents is the fallback.</summary>
    public static string LauncherDir()
    {
        foreach (var d in new[] { Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Dialed", "StreamDeck"), Path.Combine(Paths.DialedDocs, "StreamDeck", "buttons") })
        {
            try { Directory.CreateDirectory(d); var probe = Path.Combine(d, ".probe"); File.WriteAllText(probe, "x"); File.Delete(probe); return d; }
            catch { /* not writable here, try the next place */ }
        }
        return Path.Combine(Paths.DialedDocs, "StreamDeck", "buttons");
    }

    /// <summary>One .bat per button, each asking Windows to run that button's task.</summary>
    public static string WriteLaunchers(IEnumerable<string> verbs, string dir)
    {
        Directory.CreateDirectory(dir);
        foreach (var v in verbs) File.WriteAllText(Path.Combine(dir, v + ".bat"), $"@echo off\r\nschtasks /run /tn \"{DeckTasks.Name(v)}\" >nul 2>&1\r\n");
        return dir;
    }
}
