using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace TunerApp;

// ---------------------------------------------------------------------------------------------------------------------
// Stream Deck buttons, the safety net around them: what each button did last time, a notice when one fails, and the checks
// that stop a button doing harm (a headset screen, joined Surround screens, a copy of Dialed that is not safely installed).
// ---------------------------------------------------------------------------------------------------------------------

/// <summary>What each button did the last time it ran: when, whether it worked, and why not. The button run writes it, and the wizard's guided test reads it.</summary>
static class DeckResults
{
    public sealed record Result(string Time, bool Ok, string Message);

    /// <summary>The shared ProgramData folder (a button run has full rights), or Dialed's own data folder if that cannot be used.</summary>
    public static string Dir
    {
        get
        {
            foreach (var d in new[] { Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Dialed", "StreamDeck", "results"), Path.Combine(Paths.Data, "deck-results") })
            {
                try { Directory.CreateDirectory(d); return d; } catch { /* try the next place */ }
            }
            return Path.Combine(Paths.Data, "deck-results");
        }
    }

    public static void Write(string verb, bool ok, string message)
    {
        try { File.WriteAllText(Path.Combine(Dir, verb + ".json"), JsonSerializer.Serialize(new Result(DateTime.Now.ToString("o"), ok, message))); }
        catch { /* only a record */ }
    }

    public static Dictionary<string, Result> ReadAll()
    {
        var res = new Dictionary<string, Result>();
        try
        {
            foreach (var f in Directory.GetFiles(Dir, "*.json"))
                try { if (JsonSerializer.Deserialize<Result>(File.ReadAllText(f)) is { } r) res[Path.GetFileNameWithoutExtension(f)] = r; } catch { /* a half-written file */ }
        }
        catch { /* no folder yet */ }
        return res;
    }

    public static void Clear() { try { foreach (var f in Directory.GetFiles(Dir, "*.json")) File.Delete(f); } catch { /* left as they are */ } }
}

/// <summary>A Windows notice for a button that did not work. A press on a Stream Deck has no window, so without this a failure would be silent.</summary>
static class DeckToast
{
    public static void Show(string title, string text)
    {
        try
        {
            using var icon = new NotifyIcon { Icon = System.Drawing.SystemIcons.Warning, Visible = true, Text = "Dialed", BalloonTipTitle = title, BalloonTipText = text.Length > 250 ? text[..250] : text, BalloonTipIcon = ToolTipIcon.Warning };
            icon.ShowBalloonTip(9000);
            var end = DateTime.UtcNow.AddSeconds(9);
            while (DateTime.UtcNow < end) { Application.DoEvents(); Thread.Sleep(100); }
            icon.Visible = false;
        }
        catch { /* a notice is a courtesy */ }
    }
}

static class DeckChecks
{
    // a headset can show up in Windows as a screen: turning it off would break VR, so these are never turned off
    static readonly Regex HeadsetName = new(@"\b(pimax|oculus|rift|quest|vive|htc|valve|varjo|reverb|pico|bigscreen|hmd|vr)\b|windows mixed|mixed reality", RegexOptions.IgnoreCase);
    public static bool IsHeadset(string name) => HeadsetName.IsMatch(name ?? "");

    /// <summary>NVIDIA Surround and AMD Eyefinity join several screens into one. Dialed switches separate screens, and does not know how to take a joined set apart.</summary>
    public static bool IsSurround(IEnumerable<Displays.Screen> screens) =>
        screens.Any(s => Regex.IsMatch(s.Name, "surround|eyefinity", RegexOptions.IgnoreCase) || (s.Attached && s.W >= 5760 && s.H > 0 && (double)s.W / s.H >= 3.5));
    public const string SurroundMessage = "Your screens are joined by NVIDIA Surround or AMD Eyefinity, and Dialed cannot switch screens that are joined that way. The other buttons still work.";

    /// <summary>Changes since the layout was saved: screens that moved or changed size or refresh rate, and saved screens that are not connected now. Only judged while every saved screen is on.</summary>
    public static (List<string> changed, List<string> missing) Drift(List<DeckMonitor> normal, List<Displays.Screen> now)
    {
        var changed = new List<string>(); var missing = normal.Where(m => !now.Any(s => s.Id == m.Id)).Select(m => m.Name).ToList();
        if (normal.Count == 0 || !normal.All(m => now.Any(s => s.Id == m.Id && s.Attached))) return (changed, missing);   // some are off on purpose (VR, replay): not a change
        foreach (var m in normal)
        {
            var s = now.First(x => x.Id == m.Id);
            if (s.X != m.X || s.Y != m.Y || s.W != m.W || s.H != m.H || s.Hz != m.Hz || s.Primary != m.Primary) changed.Add(m.Name);
        }
        return (changed, missing);
    }

    // ----- is it safe to leave an always-allowed full-rights task behind? -----
    [DllImport("wtsapi32.dll", CharSet = CharSet.Unicode)] static extern bool WTSQuerySessionInformation(IntPtr server, int session, int infoClass, out IntPtr buffer, out int length);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr memory);

    /// <summary>Who is signed in at this PC's screen, which is not the same as who runs Dialed when someone typed another administrator's password to open it.</summary>
    public static string SessionUser()
    {
        try
        {
            if (WTSQuerySessionInformation(IntPtr.Zero, Process.GetCurrentProcess().SessionId, 5 /*WTSUserName*/, out var buf, out _))
            { var s = Marshal.PtrToStringUni(buf) ?? ""; WTSFreeMemory(buf); return s; }
        }
        catch { /* unknown */ }
        return "";
    }

    static bool Under(string path, Environment.SpecialFolder root)
    {
        var r = Environment.GetFolderPath(root);
        return r.Length > 0 && path.StartsWith(r.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>A button runs Dialed.exe with full rights and no prompt. That is only safe when the program sits where an ordinary program cannot swap it, so only an installed copy gets buttons.
    /// A copy run with its own data folder is a developer's test copy and is allowed.</summary>
    public static string InstallProblem(string exe, bool developerCopy)
    {
        if (!developerCopy && !(Under(exe, Environment.SpecialFolder.ProgramFiles) || Under(exe, Environment.SpecialFolder.ProgramFilesX86)))
            return "Dialed is running from a folder that any program on this PC can change (" + Path.GetDirectoryName(exe) + "). Buttons run Dialed with full rights, so they are only set up for an installed copy. Install Dialed with the installer from the download page, open that copy, and try again.";
        var session = SessionUser();
        if (session.Length > 0 && !session.Equals(Environment.UserName, StringComparison.OrdinalIgnoreCase))
            return $"Dialed is running as {Environment.UserName}, but you are signed in to Windows as {session}. Close Dialed and open it again from your own account (allow the administrator prompt without choosing another account), then try again.";
        return "";
    }
}
