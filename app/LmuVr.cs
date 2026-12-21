using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace TunerApp;

/// <summary>
/// Le Mans Ultimate in VR. LMU keeps its VR video settings in a file of their own (Config_DX11_VR.ini),
/// but the "Graphic Options" block in UserData\player\Settings.JSON is shared by VR and the monitor. So Dialed keeps two saved
/// graphics sets, Monitor and VR, and swaps them: tuning one never changes the other.
/// A set holds only the graphics settings Dialed knows (the Graphic Options keys in its LMU table, plus the frame cap). HUD, seat, FOV,
/// mirrors, controls and the VR HUD and menu sizes are never in a set, so they stay shared and are never swapped.
/// </summary>
static class LmuSets
{
    public const string Monitor = "monitor", Vr = "vr";

    /// <summary>The Graphic Options keys in settings-table-lmu.js, plus Max Framerate. Keep in step with that table.</summary>
    public static readonly string[] Keys =
    {
        "Shadows", "Shadow Blur", "Screen Space Ambient Occlusion", "Headlights On Cars", "Max Visible Vehicles", "Opponent Detail", "Player Detail",
        "Pitcrew Detail Level", "Live TV Displays", "Track Detail", "Special FX", "Soft Particles", "Environment Reflections", "Road Reflections",
        "Rain FX Quality", "Transparency AA", "Motion blur", "Wind and Crowd Motion", "Texture Detail", "Texture Filter", "Max Framerate",
    };

    // Latin-1 round-trips every byte, so a byte order mark, line endings and accented names elsewhere in the file are kept exactly.
    // Read and written as bytes: File.ReadAllText would honour a UTF-8 byte order mark and decode as UTF-8 whatever encoding it is given.
    static readonly Encoding Enc = Encoding.Latin1;
    static string ReadText(string path) => Enc.GetString(File.ReadAllBytes(path));
    const string ValuePattern = @"true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|""(?:[^""\\]|\\.)*""";
    static readonly Regex ValueOnly = new("^(?:" + ValuePattern + ")$", RegexOptions.Compiled);
    static Regex KeyRx(string key) => new("\"" + Regex.Escape(key) + "\"\\s*:\\s*(?<v>" + ValuePattern + ")");

    public static string DefaultDir => Path.Combine(Paths.Data, "lmu-sets");

    // ---------- the Graphic Options block ----------
    /// <summary>The Graphic Options object, from its "{" to the matching "}". Braces inside strings are skipped. Throws if it is missing or appears twice.</summary>
    public static (int open, int close) FindBlock(string text)
    {
        const string name = "\"Graphic Options\"";
        var k = text.IndexOf(name, StringComparison.Ordinal);
        if (k < 0) throw new InvalidDataException("LMU's Settings.JSON has no \"Graphic Options\" section.");
        if (text.IndexOf(name, k + 1, StringComparison.Ordinal) >= 0) throw new InvalidDataException("\"Graphic Options\" appears more than once in Settings.JSON.");
        var i = k + name.Length;
        while (i < text.Length && char.IsWhiteSpace(text[i])) i++;
        if (i >= text.Length || text[i] != ':') throw new InvalidDataException("\"Graphic Options\" in Settings.JSON is not followed by its settings.");
        i++;
        while (i < text.Length && char.IsWhiteSpace(text[i])) i++;
        if (i >= text.Length || text[i] != '{') throw new InvalidDataException("\"Graphic Options\" in Settings.JSON is not a block of settings.");
        int open = i, depth = 0; bool inStr = false, esc = false;
        for (; i < text.Length; i++)
        {
            var c = text[i];
            if (inStr) { if (esc) esc = false; else if (c == '\\') esc = true; else if (c == '"') inStr = false; continue; }
            if (c == '"') inStr = true;
            else if (c == '{') depth++;
            else if (c == '}' && --depth == 0) return (open, i);
        }
        throw new InvalidDataException("The \"Graphic Options\" block in Settings.JSON is not closed.");
    }

    /// <summary>The set's keys as they are in the file now, each value exactly as written ("2", "true", "0.0").</summary>
    public static Dictionary<string, string> Read(string text)
    {
        var (open, close) = FindBlock(text);
        var block = text.Substring(open, close - open + 1);
        var values = new Dictionary<string, string>();
        foreach (var key in Keys) { var m = KeyRx(key).Match(block); if (m.Success) values[key] = m.Groups["v"].Value; }
        return values;
    }

    /// <summary>Puts the values into the Graphic Options block. Every other byte of the file stays as it was. A key the file does not have is not added.
    /// Throws if the file was valid JSON and the result would not be.</summary>
    public static string Write(string text, IReadOnlyDictionary<string, string> values)
    {
        var (open, close) = FindBlock(text);
        var block = text.Substring(open, close - open + 1);
        foreach (var (key, value) in values)
        {
            if (Array.IndexOf(Keys, key) < 0 || !ValueOnly.IsMatch(value)) throw new InvalidDataException($"The saved value for {key} is not a setting value.");
            var m = KeyRx(key).Match(block);
            if (!m.Success) continue;
            var v = m.Groups["v"];
            block = block.Substring(0, v.Index) + value + block.Substring(v.Index + v.Length);
        }
        var result = text.Substring(0, open) + block + text.Substring(close + 1);
        if (ValidJson(text) && !ValidJson(result)) throw new InvalidDataException("The change would not leave Settings.JSON as valid JSON, so nothing was written.");
        return result;
    }

    /// <summary>Latin-1 text read from disk, checked as the UTF-8 JSON it really is.</summary>
    public static bool ValidJson(string latin1Text)
    {
        try
        {
            var bytes = Enc.GetBytes(latin1Text);
            var start = bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF ? 3 : 0;
            using var _ = JsonDocument.Parse(bytes.AsMemory(start));
            return true;
        }
        catch (JsonException) { return false; }
    }

    // ---------- saved sets ----------
    sealed class SavedSet { public string Saved { get; set; } = ""; public Dictionary<string, string> Values { get; set; } = new(); }
    sealed class SetState { public string? InPlace { get; set; } public string Switched { get; set; } = ""; }

    static string SetFile(string dir, string mode) => Path.Combine(dir, mode + ".json");
    static string StateFile(string dir) => Path.Combine(dir, "state.json");

    /// <summary>A saved set, or null if there is none. A set whose values are not plain setting values is treated as damaged and refused.</summary>
    public static Dictionary<string, string>? LoadSet(string dir, string mode)
    {
        var f = SetFile(dir, mode);
        if (!File.Exists(f)) return null;
        var s = JsonSerializer.Deserialize<SavedSet>(File.ReadAllText(f)) ?? throw new InvalidDataException($"The saved {Label(mode)} set is empty.");
        if (s.Values.Count == 0 || s.Values.Any(kv => Array.IndexOf(Keys, kv.Key) < 0 || !ValueOnly.IsMatch(kv.Value)))
            throw new InvalidDataException($"The saved {Label(mode)} graphics set is damaged, so nothing was changed. Its file is {f}.");
        return s.Values;
    }

    static void SaveSet(string dir, string mode, Dictionary<string, string> values)
    {
        Directory.CreateDirectory(dir);
        var f = SetFile(dir, mode);
        if (File.Exists(f)) File.Copy(f, Path.Combine(dir, mode + ".previous.json"), true);   // one earlier copy, as the iRacing buttons keep
        var tmp = f + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(new SavedSet { Saved = DateTime.Now.ToString("s"), Values = values }, new JsonSerializerOptions { WriteIndented = true }));
        File.Move(tmp, f, true);
    }

    /// <summary>Which set Dialed last put into LMU: "monitor", "vr", or null if it never has.</summary>
    public static string? InPlace(string dir)
    {
        try
        {
            var f = StateFile(dir);
            var s = File.Exists(f) ? JsonSerializer.Deserialize<SetState>(File.ReadAllText(f)) : null;
            return s?.InPlace is Monitor or Vr ? s.InPlace : null;
        }
        catch (Exception ex) { Paths.Log_("lmu sets: state unreadable: " + ex.Message); return null; }
    }

    /// <summary>When Dialed last swapped the sets or was told which set is in LMU.</summary>
    static DateTime? Switched(string dir)
    {
        try
        {
            var f = StateFile(dir);
            var s = File.Exists(f) ? JsonSerializer.Deserialize<SetState>(File.ReadAllText(f)) : null;
            return s != null && DateTime.TryParse(s.Switched, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var at) ? at : null;
        }
        catch { return null; }
    }

    static void SetInPlace(string dir, string mode)
    {
        Directory.CreateDirectory(dir);
        File.WriteAllText(StateFile(dir), JsonSerializer.Serialize(new SetState { InPlace = mode, Switched = DateTime.Now.ToString("o") }));   // to the millisecond: compared with LMU's log times
    }

    public static string Label(string mode) => mode == Vr ? "VR" : "monitor";

    // ---------- how LMU was last started ----------
    /// <summary>"vr" if LMU's newest trace log shows it was started with +VR or +XR, "monitor" if it was started without, null if there is no trace to read.</summary>
    public static string? LastRunMode(string userData) => LastRun(userData).mode;

    /// <summary>How LMU was last started, and when that session last wrote its log.</summary>
    public static (string? mode, DateTime at) LastRun(string userData)
    {
        try
        {
            var dir = Path.Combine(userData, "Log");
            if (!Directory.Exists(dir)) return (null, default);
            // trace.txt is the newest session (LMU also keeps a dated copy, trace_<date>.txt, of each one)
            var t = new DirectoryInfo(dir).GetFiles("trace*.txt").OrderByDescending(f => f.LastWriteTimeUtc).FirstOrDefault();
            if (t == null) return (null, default);
            using var fs = new FileStream(t.FullName, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var sr = new StreamReader(fs, Enc);
            for (int n = 0; n < 80 && sr.ReadLine() is { } line; n++)
            {
                var i = line.IndexOf("Command line:", StringComparison.OrdinalIgnoreCase);
                if (i < 0) continue;
                var args = line.Substring(i);
                return (args.Contains("+VR", StringComparison.OrdinalIgnoreCase) || args.Contains("+XR", StringComparison.OrdinalIgnoreCase) ? Vr : Monitor, t.LastWriteTime);
            }
            return (null, t.LastWriteTime);
        }
        catch (Exception ex) { Paths.Log_("lmu sets: trace unreadable: " + ex.Message); return (null, default); }
    }

    static bool Same(Dictionary<string, string> a, Dictionary<string, string> b) => a.Count == b.Count && a.All(kv => b.TryGetValue(kv.Key, out var v) && v == kv.Value);

    // ---------- switching ----------
    public sealed record Result(bool Ok, string Message, string? Backup = null, bool SavedBack = false, bool Seeded = false);

    /// <summary>
    /// The player says which graphics are in LMU now (the first time, or when Dialed's record is wrong, for example after another tool swapped them).
    /// Those graphics are saved as that set (the set's previous copy is kept), and Dialed records that set as the one in LMU. The file is not changed.
    /// </summary>
    public static Result Claim(string mode, string settingsPath, string setsDir)
    {
        if (mode != Monitor && mode != Vr) return new(false, "Unknown graphics set.");
        if (!File.Exists(settingsPath)) return new(false, "LMU's Settings.JSON was not found. Start LMU once so it creates it.");
        try
        {
            var live = Read(ReadText(settingsPath));
            if (live.Count == 0) return new(false, "None of the graphics settings Dialed swaps were found in LMU's Settings.JSON.");
            SaveSet(setsDir, mode, live);
            SetInPlace(setsDir, mode);
            Paths.Log_($"lmu sets: the player says the graphics in LMU are the {Label(mode)} set");
            return new(true, $"Saved. The graphics in LMU now are kept as your {Label(mode)} graphics.");
        }
        catch (Exception ex) when (ex is InvalidDataException or IOException or UnauthorizedAccessException or JsonException)
        {
            Paths.Log_("lmu sets: claim failed: " + ex.Message);
            return new(false, ex.Message);
        }
    }

    /// <summary>
    /// Puts the Monitor or VR set into Settings.JSON. LMU must be closed (the caller checks). The player must first have said which graphics
    /// are in LMU (Claim): Dialed never guesses, because another tool may have swapped them. Steps:
    /// 1. Back up Settings.JSON into Dialed's LMU backups folder.
    /// 2. Save back: the live values go into the set Dialed last put in, so changes made in the game are kept, but only when LMU's newest trace
    ///    says it was last run in that same mode. If they disagree (LMU was started in VR from Steam while the monitor set was in, say), nothing is
    ///    saved back, so a stray launch can never overwrite a set.
    /// 3. A set that does not exist yet starts as a copy of the current graphics.
    /// 4. Write the set's values into the Graphic Options block only, and check the file is still valid JSON.
    /// </summary>
    public static Result Switch(string to, string settingsPath, string userData, string backupsDir, string setsDir)
    {
        if (to != Monitor && to != Vr) return new(false, "Unknown graphics set.");
        if (!File.Exists(settingsPath)) return new(false, "LMU's Settings.JSON was not found. Start LMU once so it creates it.");
        try
        {
            var text = ReadText(settingsPath);
            var live = Read(text);
            if (live.Count == 0) return new(false, "None of the graphics settings Dialed swaps were found in LMU's Settings.JSON, so nothing was changed.");
            var from = InPlace(setsDir);
            if (from == null) return new(false, "First tell Dialed whether the graphics in LMU now are your monitor or your VR graphics.");
            var ran = LastRunMode(userData);
            var fromSet = LoadSet(setsDir, from);
            var target = to == from ? null : LoadSet(setsDir, to);   // read before anything is written, so a damaged set stops the switch
            bool savedBack = false, seeded = false;
            if (fromSet == null) { SaveSet(setsDir, from, live); seeded = true; }
            else if (ran == from && !Same(live, fromSet)) { SaveSet(setsDir, from, live); savedBack = true; }
            else if (ran != from && !Same(live, fromSet)) Paths.Log_($"lmu sets: not saving the live graphics into the {Label(from)} set (Dialed put that set in, but LMU was last run {(ran == null ? "in an unknown mode" : "in " + Label(ran))})");
            if (to == from) { SetInPlace(setsDir, to); return new(true, $"Your {Label(to)} graphics are already in LMU.", null, savedBack, seeded); }
            if (target == null) { target = new Dictionary<string, string>(live); SaveSet(setsDir, to, target); seeded = true; }

            var next = Write(text, target);
            Directory.CreateDirectory(backupsDir);
            var backup = Backup.NewPath(backupsDir, Path.GetFileNameWithoutExtension(settingsPath), Path.GetExtension(settingsPath));
            File.Copy(settingsPath, backup, overwrite: false);
            if (next != text)
            {
                var tmp = settingsPath + ".tuner-tmp";
                File.WriteAllBytes(tmp, Enc.GetBytes(next));
                File.Move(tmp, settingsPath, overwrite: true);
            }
            SetInPlace(setsDir, to);
            Paths.Log_($"lmu sets: {Label(to)} set in (saved back: {savedBack}, new set: {seeded}, last run: {ran ?? "unknown"})");
            return new(true, $"Your {Label(to)} graphics are now in LMU.", backup, savedBack, seeded);
        }
        catch (Exception ex) when (ex is InvalidDataException or IOException or UnauthorizedAccessException or JsonException)
        {
            Paths.Log_("lmu sets: switch failed: " + ex.Message);
            return new(false, ex.Message);
        }
    }

    /// <summary>After Dialed writes Settings.JSON (a round, a profile), the set that is in LMU follows, so a refused save-back can never lose Dialed's own change.</summary>
    public static void Follow(string settingsPath, string setsDir)
    {
        var state = InPlace(setsDir);
        if (state == null || !File.Exists(settingsPath) || !File.Exists(SetFile(setsDir, state))) return;
        var live = Read(ReadText(settingsPath));
        if (live.Count > 0) SaveSet(setsDir, state, live);
    }

    /// <summary>Null when a write in this mode is safe. Otherwise why not: the other mode's set is in LMU, so the change would land in the wrong set.</summary>
    public static string? Guard(bool vr, string setsDir)
    {
        var state = InPlace(setsDir);
        if (vr && state != Vr) return "Your VR graphics are not in LMU yet, so this change would also change your monitor graphics. Press \"Use my VR graphics\" on the Graphics setup page first.";
        if (!vr && state == Vr) return "Your VR graphics are in LMU right now, so this change would land in your VR set. Press \"Use my monitor graphics\" on the Graphics setup page first, or choose VR headset on the start screen.";
        return null;
    }

    public static object Status(string? settingsPath, string? userData, string setsDir)
    {
        Dictionary<string, string>? live = null;
        try { if (settingsPath != null && File.Exists(settingsPath)) live = Read(ReadText(settingsPath)); } catch { /* shown as unknown */ }
        bool Has(string m) => File.Exists(SetFile(setsDir, m));
        string? Saved(string m) { try { return Has(m) ? JsonSerializer.Deserialize<SavedSet>(File.ReadAllText(SetFile(setsDir, m)))?.Saved : null; } catch { return null; } }
        var (ran, ranAt) = userData == null ? (null, default) : LastRun(userData);
        var switched = Switched(setsDir);
        // has LMU run since Dialed last swapped the sets (or was told which set is in)? Only then does the last start's mode matter for the next swap
        return new { inPlace = InPlace(setsDir), hasMonitor = Has(Monitor), hasVr = Has(Vr), monitorSaved = Saved(Monitor), vrSaved = Saved(Vr),
            lastRun = ran, ranSinceSwitch = ran != null && (switched == null || ranAt > switched), found = live != null };
    }

    // ---------- the real LMU folder ----------
    static string? LiveSettings() => SimService.FilePath(SimService.Lmu, SimService.Lmu.Files[1]);
    static string? LiveUserData() { var r = SimService.Root(SimService.Lmu); return r == null ? null : Path.Combine(r, "UserData"); }

    public static object StatusLive() => Status(LiveSettings(), LiveUserData(), DefaultDir);
    public static string? GuardLive(bool vr) => Guard(vr, DefaultDir);
    public static void FollowLive() { try { if (LiveSettings() is { } p) Follow(p, DefaultDir); } catch (Exception ex) { Paths.Log_("lmu sets: follow failed: " + ex.Message); } }
    public static Result ClaimLive(string mode)
    {
        var settings = LiveSettings();
        if (settings == null) return new(false, "Le Mans Ultimate's folder was not found.");
        if (SimService.Holds(SimService.Lmu)) return new(false, "Close Le Mans Ultimate first. It rewrites its settings when it exits.");
        return Claim(mode, settings, DefaultDir);
    }
    public static Result SwitchLive(string to)
    {
        var settings = LiveSettings(); var userData = LiveUserData(); var backups = SimService.BackupsDir(SimService.Lmu);
        if (settings == null || userData == null || backups == null) return new(false, "Le Mans Ultimate's folder was not found.");
        if (SimService.Holds(SimService.Lmu)) return new(false, "Close Le Mans Ultimate first. It rewrites its settings when it exits and would undo the switch.");
        return Switch(to, settings, userData, backups, DefaultDir);
    }
}

/// <summary>
/// The headset runtime's own frame figures for the game, for the same seconds as a capture. Only Pimax so far: its runtime log
/// (%LOCALAPPDATA%\Pimax\runtime\pvr_srv_log_*.txt) writes a line about once a second for each program drawing to the headset:
/// [yy-mm-dd hh:mm:ss.mmm][thread][info][PSRV] &lt;pid&gt; Normal rendering fps:(a:..,c:..) Missed:(a:..,c:..,bl:..) Stale:(a:..) Discard:(a:..) GPU: x% CPU: y%
/// Only those lines are read (the log's end-of-session summaries include loading screens). Needs no administrator rights.
/// </summary>
static class HeadsetLog
{
    static readonly Regex PimaxLine = new(@"^\[(?<ts>\d{2}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})\]\[[^\]]*\]\[[^\]]*\]\[PSRV\]\s+(?<pid>\d+)\s+\w+\s+rendering fps:", RegexOptions.Compiled);
    public static string PimaxDir => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Pimax", "runtime");

    /// <summary>The Pimax lines for this process between start and end, or null when there are none (no Pimax, or the game was not in the headset).</summary>
    public static object? Pimax(int pid, DateTime start, DateTime end, string? dir = null)
    {
        dir ??= PimaxDir;
        if (!Directory.Exists(dir)) return null;
        var file = new DirectoryInfo(dir).GetFiles("pvr_srv_log_*.txt").OrderByDescending(f => f.LastWriteTime).FirstOrDefault();
        if (file == null || file.LastWriteTime < start) return null;
        var want = pid.ToString(CultureInfo.InvariantCulture);
        var lines = new List<string>();
        using var fs = new FileStream(file.FullName, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        using var sr = new StreamReader(fs, Encoding.UTF8);
        while (sr.ReadLine() is { } line)
        {
            var m = PimaxLine.Match(line);
            if (!m.Success || m.Groups["pid"].Value != want) continue;
            if (!DateTime.TryParseExact(m.Groups["ts"].Value, "yy-MM-dd HH:mm:ss.fff", CultureInfo.InvariantCulture, DateTimeStyles.None, out var at)) continue;
            if (at >= start && at <= end && lines.Count < 2000) lines.Add(line);
        }
        return lines.Count == 0 ? null : new { source = "Pimax", lines = lines.ToArray() };
    }
}

/// <summary>
/// Pimax closes a game that connects while Pimax Home is still starting: on 20 Dec, with Pimax Play opened 9 s before LMU, Pimax Home came up
/// 28 s later, took the headset back and its runtime log says "client &lt;pid&gt; quit timeout, force terminate it". Started while Pimax was
/// already sitting in Home, LMU ran fine. So "Start LMU in VR" waits until Home has settled. Dialed only reads process start times; it never
/// opens, closes or changes the headset software.
/// </summary>
static class PimaxStartup
{
    public static readonly TimeSpan HomeSettle = TimeSpan.FromSeconds(11);   // Home up for 8 s, then 3 s more (what Sean's own switch script does)
    public static readonly TimeSpan MaxWait = TimeSpan.FromSeconds(75);      // from Pimax Play opening; some setups never show Home

    /// <summary>How long to wait before starting a VR game; zero means start now.</summary>
    public static TimeSpan Wait(DateTime now, DateTime? pimaxStarted, DateTime? homeStarted)
    {
        if (homeStarted is { } h) return Positive(h + HomeSettle - now);
        if (pimaxStarted is { } p) return Positive(p + MaxWait - now);   // Pimax Play is open but Home is not up yet
        return TimeSpan.Zero;                                             // no Pimax: another headset, or Pimax is not open
    }
    static TimeSpan Positive(TimeSpan t) => t > TimeSpan.Zero ? t : TimeSpan.Zero;

    /// <summary>When Pimax Play (its window or runtime) first started, and when Pimax Home last started; null when not running.</summary>
    public static (DateTime? pimax, DateTime? home) Now()
    {
        var pimax = Starts("PimaxClient").Concat(Starts("pi_server")).DefaultIfEmpty().Min();
        var home = Starts("PimaxHome-Win64-Shipping").DefaultIfEmpty().Max();
        return (pimax == default ? null : pimax, home == default ? null : home);
    }

    static IEnumerable<DateTime> Starts(string name)
    {
        foreach (var p in System.Diagnostics.Process.GetProcessesByName(name))
            using (p)
            {
                DateTime at;
                try { at = p.StartTime; } catch { at = DateTime.MinValue.AddDays(1); }   // start time unknown: treat it as long ago, so nothing waits on it
                yield return at;
            }
    }
}

/// <summary>
/// Can the game's own window be seen? LMU in VR presents its desktop mirror window once per headset frame, so PresentMon measures LMU through
/// that window, but LMU hardly updates a window that cannot be seen: on 20 Dec a capture started with Dialed over LMU's window got 32 frames
/// in 60 s, while three with it in view got every frame. Sampled once a second during a capture. It only reads; it never moves a window.
/// </summary>
static class GameWindow
{
    /// <summary>Why the game's window cannot be seen now ("minimised", "covered by Dialed"), or null when it can be seen or that cannot be told.</summary>
    public static string? Hidden(Process game)
    {
        try
        {
            game.Refresh();
            var w = game.MainWindowHandle;
            if (w == IntPtr.Zero || !IsWindowVisible(w)) return null;
            if (IsIconic(w)) return "minimised";
            var fg = GetForegroundWindow();
            if (fg == IntPtr.Zero || fg == w || IsIconic(fg)) return null;
            GetWindowThreadProcessId(fg, out var pid);
            if (pid == (uint)game.Id || Covered(Bounds(w), Bounds(fg)) < 0.9) return null;
            string who;
            if (pid == (uint)Environment.ProcessId) who = "Dialed";
            else try { using var p = Process.GetProcessById((int)pid); who = p.ProcessName; } catch { who = "another window"; }
            return "covered by " + who;
        }
        catch { return null; }
    }

    /// <summary>How much of the game window's area the other window covers, 0 to 1.</summary>
    public static double Covered(Rectangle game, Rectangle other)
    {
        var area = (double)game.Width * game.Height;
        var i = Rectangle.Intersect(game, other);
        return area <= 0 || i.IsEmpty ? 0 : (double)i.Width * i.Height / area;
    }

    /// <summary>Counts the seconds of a capture in which the game's window could not be seen, and the first reason.</summary>
    public sealed class Tally
    {
        public int Seconds, HiddenSeconds;
        public string? Reason;
        public string? Sample(Process game)
        {
            var why = Hidden(game);
            Seconds++;
            if (why != null) { HiddenSeconds++; Reason ??= why; }
            return why;
        }
        public object? Result() => HiddenSeconds > 0 ? new { hiddenSeconds = HiddenSeconds, seconds = Seconds, reason = Reason } : null;
    }

    // the frame as drawn on screen (the extended frame bounds, in physical pixels), or the window rectangle when that is not available
    static Rectangle Bounds(IntPtr w)
    {
        if (DwmGetWindowAttribute(w, 9 /* DWMWA_EXTENDED_FRAME_BOUNDS */, out var r, Marshal.SizeOf<RECT>()) != 0 && !GetWindowRect(w, out r)) return Rectangle.Empty;
        return Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
    }
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out RECT r);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr w, int attr, out RECT r, int size);
}
