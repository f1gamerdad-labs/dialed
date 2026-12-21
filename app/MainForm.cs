using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace TunerApp;

public sealed class MainForm : Form
{
    const int WM_HOTKEY = 0x0312, HOTKEY_ID = 1;
    const uint MOD_ALT = 1, MOD_CONTROL = 2, MOD_SHIFT = 4, MOD_NOREPEAT = 0x4000;

    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hWnd, int id, uint modifiers, uint vk);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    readonly WebView2 web = new() { Dock = DockStyle.Fill };
    readonly Settings settings;
    readonly bool selfTest;
    CancellationTokenSource? capture;
    string hotkeyStatus = "";
    SimDef currentSim = SimService.IRacing; // the sim picked at the top of the page; the hotkey captures this one
    UpdateInfo? pendingUpdate;
    readonly System.Windows.Forms.Timer updateTimer = new() { Interval = 6 * 60 * 60 * 1000 };

    public MainForm(string[] args)
    {
        string? Arg(string name) => args.FirstOrDefault(a => a.StartsWith(name + "=", StringComparison.Ordinal))?.Substring(name.Length + 1).Trim('"');
        Paths.DocsOverride = Arg("--docs");
        Paths.LmuOverride = Arg("--lmu");
        foreach (var s in SimService.All) if (Arg("--sim-" + s.Id) is { } so) Paths.SimOverrides[s.Id] = so;
        Paths.DataOverride = Arg("--data");
        if (Arg("--enable-sims") is { } en) foreach (var id in en.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)) Paths.EnabledSims.Add(id);
        Paths.Ensure();
        deck = DeckConfig.Load();
        settings = Settings.Load();
        SoundPack.UseVoice = settings.CueVoice;
        Paths.Log_($"start: Dialed host {UpdateService.HostVersion}, page {UpdateService.CurrentVersion()}, Windows {Environment.OSVersion.Version}");
        if (!string.IsNullOrWhiteSpace(settings.UpdateRepo)) UpdateService.RepoSlug = settings.UpdateRepo!;
        if (args.Contains("--selftest-update") && Paths.DataOverride != null && Arg("--update-test-url") is { } testUrl)
        {
            Load += async (_, _) => { await RunUpdateSelfTestAsync(testUrl); Close(); };
            return;
        }
        // Tester only (needs --data so it never touches the real settings): run the normal app against a pretend release server on this PC.
        if (Paths.DataOverride != null && Arg("--update-test-url") is { } liveTestUrl) UpdateService.TestManifestUrl = liveTestUrl;
        if (Arg("--selftest-sounds") is { } soundDir && Paths.DataOverride != null) // reports which spoken cues in a folder are found and are playable WAV files
        {
            Load += (_, _) =>
            {
                SoundPack.FolderOverride = soundDir; SoundPack.ForgetAll();
                var found = SoundPack.Names.Select(n =>
                {
                    var p = SoundPack.Find(n); bool playable = false;
                    if (p != null) { try { using var sp = new System.Media.SoundPlayer(p); sp.Load(); playable = true; } catch { } }
                    return new { name = n, exists = p != null, playable, bytes = p != null ? new FileInfo(p).Length : 0L, played = SoundPack.Play(n) };
                }).ToArray();
                File.WriteAllText(Path.Combine(Paths.Data, "selftest-sounds.json"), JsonSerializer.Serialize(found));
                Close();
            };
            return;
        }
        if (args.Contains("--selftest-features") && Paths.DataOverride != null) // runs the PC check collector, shortcut creation and share-image saving into throwaway folders and reports what happened
        {
            Load += (_, _) =>
            {
                var res = new Dictionary<string, object?>();
                try { res["pcCheck"] = PcCheck.Collect(); res["screenHz"] = PcCheck.PrimaryRefresh(); } catch (Exception ex) { res["pcCheckError"] = ex.ToString(); }
                try
                {
                    var dd = Path.Combine(Paths.Data, "shortcut-desktop"); var sd = Path.Combine(Paths.Data, "shortcut-start");
                    var (d, s, e) = Shortcuts.Create(dd, sd);
                    res["shortcuts"] = new { desktop = d, startMenu = s, error = e, desktopFile = File.Exists(Path.Combine(dd, "Dialed.lnk")), startFile = File.Exists(Path.Combine(sd, "Dialed.lnk")) };
                }
                catch (Exception ex) { res["shortcutsError"] = ex.ToString(); }
                try
                {
                    const string tinyPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
                    var p = ShareCards.Save("Self test: share", tinyPng, Path.Combine(Paths.Data, "share-cards"));
                    string? bad = null; try { ShareCards.Save("x", Convert.ToBase64String(new byte[] { 1, 2, 3, 4, 5, 6, 7, 8, 9 }), Path.Combine(Paths.Data, "share-cards")); } catch (Exception ex) { bad = ex.Message; }
                    res["shareImage"] = new { path = p, exists = File.Exists(p), bytes = new FileInfo(p).Length, notAPngRefusedWith = bad };
                }
                catch (Exception ex) { res["shareImageError"] = ex.ToString(); }
                File.WriteAllText(Path.Combine(Paths.Data, "selftest-features.json"), JsonSerializer.Serialize(res, new JsonSerializerOptions { WriteIndented = true }));
                Close();
            };
            return;
        }
        if (args.Contains("--selftest-tray") && Paths.DataOverride != null) // closes to the tray, brings the window back, then closes for real, and reports each step
        {
            Text = "tray test"; ClientSize = new Size(500, 300);
            Shown += async (_, _) =>
            {
                var res = new Dictionary<string, object?>();
                try
                {
                    settings.TrayMode = true;
                    Close(); await Task.Delay(400);
                    res["closeKeepsRunning"] = !Visible && tray?.Visible == true;
                    ShowFromTray(); await Task.Delay(300);
                    res["comesBack"] = Visible;
                    res["trayIconStaysWhenTrayModeOn"] = tray?.Visible == true;
                    settings.TrayMode = false; HideToTray(true); await Task.Delay(300);
                    res["hiddenForCapture"] = !Visible && tray?.Visible == true;
                    ShowFromTray(); await Task.Delay(300);
                    res["iconGoneWhenNotNeeded"] = Visible && tray?.Visible == false;
                    res["rules"] = new
                    {
                        userClose = TrayRules.HideInsteadOfClose(CloseReason.UserClosing, true, false), shutdown = TrayRules.HideInsteadOfClose(CloseReason.WindowsShutDown, true, false),
                        exiting = TrayRules.HideInsteadOfClose(CloseReason.UserClosing, true, true), off = TrayRules.HideInsteadOfClose(CloseReason.UserClosing, false, false),
                        onScreen = TrayRules.FitsOnAScreen(new Rectangle(100, 100, 1280, 900), new[] { new Rectangle(0, 0, 1920, 1080) }),
                        unplugged = TrayRules.FitsOnAScreen(new Rectangle(3000, 100, 1280, 900), new[] { new Rectangle(0, 0, 1920, 1080) }),
                        sliver = TrayRules.FitsOnAScreen(new Rectangle(1900, 1000, 1280, 900), new[] { new Rectangle(0, 0, 1920, 1080) }),
                        tiny = TrayRules.FitsOnAScreen(new Rectangle(10, 10, 100, 100), new[] { new Rectangle(0, 0, 1920, 1080) })
                    };
                }
                catch (Exception ex) { res["error"] = ex.ToString(); }
                try
                {
                    // exports: valid JSON is saved and shown, junk and oversize are refused
                    var ex1 = SettingsExports.Save("Dialed-settings-2026-11-19", "{\"app\":\"dialed-settings\"}", Path.Combine(Paths.Data, "exports"));
                    string? junk = null; try { SettingsExports.Save("x", "not json", Path.Combine(Paths.Data, "exports")); } catch (Exception e2) { junk = e2.GetType().Name; }
                    var ex2 = SettingsExports.Save("../../evil name", "{}", Path.Combine(Paths.Data, "exports"));
                    res["export"] = new { saved = File.Exists(ex1), junkRefusedWith = junk, safeName = Path.GetFileName(ex2), insideFolder = Path.GetDirectoryName(ex2)!.EndsWith("exports") };
                    // Documents folder fallback: a "Documents" that cannot be created falls back to Dialed's own folder
                    var blocker = Path.Combine(Paths.Data, "not-a-folder"); File.WriteAllText(blocker, "x");
                    Paths.ForgetDialedDocs(); Paths.TestDocuments = Path.Combine(blocker, "Documents");   // a path underneath a file can never be created
                    var fb = Paths.DialedDocs; var fbCaps = Paths.Captures;
                    Paths.ForgetDialedDocs(); Paths.TestDocuments = null;
                    res["documentsFallback"] = new { usedOwnFolder = fb.StartsWith(Paths.Data, StringComparison.OrdinalIgnoreCase), capturesInside = fbCaps.StartsWith(fb, StringComparison.OrdinalIgnoreCase), fb };
                    res["elevatedReported"] = Unelevated.IsElevated();
                }
                catch (Exception ex3) { res["exportOrDocsError"] = ex3.ToString(); }
                File.WriteAllText(Path.Combine(Paths.Data, "selftest-tray.json"), JsonSerializer.Serialize(res, new JsonSerializerOptions { WriteIndented = true }));
                Close();   // tray mode is off again, so this one really closes
            };
            return;
        }
        if (args.Contains("--selftest-hang")) // a window whose thread never reads messages, to stand in for a frozen game
        {
            Text = "frozen test window"; ClientSize = new Size(300, 120);
            Shown += (_, _) => System.Threading.Thread.Sleep(180000); // the window is on screen, then its thread stops reading messages
            return;
        }
        if (Arg("--selftest-close") is { } closeName && Paths.DataOverride != null) // closes a throwaway process by name (hung or healthy) and reports how it went
        {
            Load += async (_, _) =>
            {
                var sw = Stopwatch.StartNew();
                var r = await SimService.CloseProcessesAsync(new[] { closeName }, "Test game", () => System.Diagnostics.Process.GetProcessesByName(closeName).Length > 0, 25000, 6000);
                File.WriteAllText(Path.Combine(Paths.Data, "selftest-close.json"), JsonSerializer.Serialize(new { r.ok, r.message, seconds = Math.Round(sw.Elapsed.TotalSeconds, 1), stillRunning = System.Diagnostics.Process.GetProcessesByName(closeName).Length }));
                Close();
            };
            return;
        }
        if (Arg("--selftest-vram") is { } vramPid && int.TryParse(vramPid, out var vpid) && Paths.DataOverride != null) // samples a running process's graphics memory three times and reports it
        {
            Load += async (_, _) =>
            {
                using var s = new Vram.Sampler(vpid);
                for (int i = 0; i < 3; i++) { s.Sample(); await Task.Delay(500); }
                File.WriteAllText(Path.Combine(Paths.Data, "selftest-vram.json"), JsonSerializer.Serialize(new { usedMB = Math.Round(s.MaxBytes / 1048576), totalMB = Math.Round(Vram.TotalBytes() / 1048576.0) }));
                Close();
            };
            return;
        }
        if (args.Contains("--selftest-report") && Paths.DataOverride != null) // builds a report zip from throwaway data and lists what is in it (nothing is posted)
        {
            Load += (_, _) =>
            {
                SimService.IgnoreRunning = true;
                for (int i = 0; i < 6; i++) Paths.Log_("selftest line " + i); // make sure the log exists
                var zip = ReportService.Build("self test message", "me@example.test", true, true, "{\"sim\":\"lmu\"}", SimService.Lmu, null);
                using var z = System.IO.Compression.ZipFile.OpenRead(zip);
                var names = z.Entries.Select(e => e.FullName).ToList();
                string Txt(string n) { using var s = new StreamReader(z.GetEntry(n)!.Open()); return s.ReadToEnd(); }
                File.WriteAllText(Path.Combine(Paths.Data, "selftest-report.json"), JsonSerializer.Serialize(new
                {
                    zip, names, system = Txt("system.txt"),
                    json = names.Contains("settings/Settings.JSON") ? Txt("settings/Settings.JSON") : "",
                }));
                Close();
            };
            return;
        }
        currentSim = SimService.ById(settings.LastSim) ?? SimService.IRacing;
        selfTest = args.Contains("--selftest");
        if (args.Contains("--selftest-open")) // opens the captures folder the way the button does, then reports
        {
            Load += async (_, _) =>
            {
                Directory.CreateDirectory(Paths.Captures);
                var ok = Unelevated.OpenTarget(Paths.Captures);
                await Task.Delay(500);
                File.WriteAllText(Path.Combine(Paths.Data, "selftest-open.json"), JsonSerializer.Serialize(new { launched = ok }));
                await Task.Delay(4000); // leave the window up long enough to be seen
                Close();
            };
            return;
        }
        if (args.Contains("--selftest-backups") && Paths.DocsOverride != null)
        {
            SimService.IgnoreRunning = true; // throwaway folders only; see SimService.IgnoreRunning
            Load += (_, _) => { RunBackupSelfTest(); Close(); };
            return;
        }
        SimService.MigrateBackupFolders();
        Paths.MigrateOldBackups();
        Paths.MigrateOldCaptures();
        Text = "Dialed by F1GamerDad";
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { /* default icon */ }
        ClientSize = new Size(1280, 900);
        StartPosition = FormStartPosition.CenterScreen;
        RestoreWindow();
        Controls.Add(web);
        Load += async (_, _) => await InitAsync();
        // A second launch (shortcut, Start menu) signals this copy, which comes forward, even from the tray.
        Load += (_, _) =>
        {
            if (settings.TrayMode) Tray().Visible = true;
            if (ShowSignal != null) ThreadPool.RegisterWaitForSingleObject(ShowSignal, (_, _) => { try { BeginInvoke(ShowFromTray); } catch { /* closing */ } }, null, Timeout.Infinite, false);
        };
        Resize += (_, _) => { if (WindowState == FormWindowState.Minimized && settings.TrayMode) BeginInvoke(() => { WindowState = FormWindowState.Normal; HideToTray(false); }); };
    }

    // ---------- window position, tray icon ----------
    public static EventWaitHandle? ShowSignal;
    NotifyIcon? tray;
    bool exiting, trayTipShown;

    void RestoreWindow()
    {
        if (settings.WinW <= 0 || settings.WinH <= 0 || settings.WinX == int.MinValue) return;
        var r = new Rectangle(settings.WinX, settings.WinY, settings.WinW, settings.WinH);
        if (!TrayRules.FitsOnAScreen(r, Screen.AllScreens.Select(s => s.WorkingArea))) return;   // that screen is gone: start centred as usual
        StartPosition = FormStartPosition.Manual; Bounds = r;
        if (settings.WinMax) WindowState = FormWindowState.Maximized;
    }

    void RememberWindow()
    {
        try
        {
            var b = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            if (b.Width < 400 || b.Height < 300) return;
            settings.WinX = b.X; settings.WinY = b.Y; settings.WinW = b.Width; settings.WinH = b.Height; settings.WinMax = WindowState == FormWindowState.Maximized; settings.Save();
        }
        catch (Exception ex) { Paths.Log_("could not remember the window position: " + ex.Message); }
    }

    NotifyIcon Tray()
    {
        if (tray != null) return tray;
        var menu = new ContextMenuStrip();
        menu.Items.Add("Show Dialed", null, (_, _) => ShowFromTray());
        menu.Items.Add("Start or stop a capture", null, (_, _) => _ = ToggleCaptureAsync(outsideGame: true));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Exit Dialed", null, (_, _) => { exiting = true; Close(); });
        tray = new NotifyIcon { Text = "Dialed", ContextMenuStrip = menu, Icon = Icon ?? SystemIcons.Application, Visible = false };
        tray.DoubleClick += (_, _) => ShowFromTray();
        tray.BalloonTipClicked += (_, _) => ShowFromTray();
        return tray;
    }

    void TrayText(string text) { if (tray != null) tray.Text = text.Length > 63 ? text.Substring(0, 63) : text; }

    void HideToTray(bool forCapture)
    {
        var t = Tray(); t.Visible = true; TrayText(capture != null ? "Dialed: capturing" : "Dialed");
        Hide();
        if (!forCapture && !trayTipShown) { trayTipShown = true; t.ShowBalloonTip(4000, "Dialed is still running", "Right-click the Dialed icon here to open it or exit.", ToolTipIcon.Info); }
    }

    void ShowFromTray()
    {
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        if (tray != null && !settings.TrayMode) tray.Visible = false;   // the icon is only needed while the window is hidden, unless keeping it in the tray was chosen
    }

    void Notify(string title, string text)
    {
        if (!settings.NotifyOnCapture || Visible) return;
        var t = Tray(); t.Visible = true; t.ShowBalloonTip(5000, title, text, ToolTipIcon.Info);
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        RememberWindow();
        if (TrayRules.HideInsteadOfClose(e.CloseReason, settings.TrayMode, exiting)) { e.Cancel = true; HideToTray(false); return; }
        base.OnFormClosing(e);
    }

    async Task InitAsync()
    {
        try
        {
            // The welcome video should start by itself, with sound, because the user has just opened the app on purpose.
            var env = await CoreWebView2Environment.CreateAsync(null, Paths.WebView,
                // The other switches keep the page's timers running at full speed while the window is hidden in the tray (the three-capture chain depends on them).
                new CoreWebView2EnvironmentOptions { AdditionalBrowserArguments = "--autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows" });
            await web.EnsureCoreWebView2Async(env);
            var core = web.CoreWebView2;
            core.SetVirtualHostNameToFolderMapping("tuner.local", UpdateService.ActiveWeb(), // the downloaded page if there is a newer one, else the bundled one
                CoreWebView2HostResourceAccessKind.Allow);
            core.WebMessageReceived += (_, e) => OnMessage(e.WebMessageAsJson);
            // Links never open inside the app. Web links go to the user's normal browser; everything else is ignored.
            core.NewWindowRequested += (_, e) => { e.Handled = true; OpenExternal(e.Uri); };
            core.NavigationStarting += (_, e) =>
            {
                if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out var u) || u.Host == "tuner.local") return;
                e.Cancel = true; OpenExternal(e.Uri);
            };
            core.NavigationCompleted += async (_, e) => { Paths.Log_("page loaded: " + (e.IsSuccess ? "ok" : e.WebErrorStatus.ToString())); if (selfTest) await RunSelfTest(); };
            // A blank window would otherwise leave no trace. If the page's process dies, say so in the log and load the page again.
            core.ProcessFailed += (_, e) =>
            {
                Paths.Log_($"window process failed: {e.ProcessFailedKind}, {e.Reason}");
                if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) core.Reload();
            };
            // Look for a page update shortly after the app opens, then every few hours, if the user has not switched it off.
            updateTimer.Tick += async (_, _) => { if (settings.AutoUpdateCheck) await CheckUpdateAsync(silent: true); };
            updateTimer.Start();
            UpdateService.CleanInstallers();   // an installer from an earlier program update is no longer needed
            // The check just after opening is the one that may install by itself (see CheckUpdateAsync): a restart then costs the player nothing.
            _ = Task.Run(async () => { await Task.Delay(8000); BeginInvoke(async () => { if (settings.AutoUpdateCheck) await CheckUpdateAsync(silent: true, atStartup: true); }); });   // on the window's own thread: it may reload the page or close the app
            hotkeyStatus = TryRegisterHotkey(settings.Hotkey);
            Paths.Log_($"hotkey {settings.Hotkey.Text}: " + (hotkeyStatus == "" ? "registered" : "NOT registered (" + hotkeyStatus + ")"));
            if (settings.WideHotkey && !selfTest)
            {
                keyWatch = new KeyWatch(at => BeginInvoke(() => HotkeyPressed("in-game listener", at)));
                keyWatch.Set(settings.Hotkey);
                Paths.Log_("hotkey in-game listener: " + (keyWatch.Start() ? "on" : "could not start"));
            }
            core.Navigate("https://tuner.local/index.html");
        }
        catch (Exception ex)
        {
            Paths.Log_("init failed: " + ex);
            MessageBox.Show("The app could not start its web view.\n\n" + ex.Message +
                "\n\nInstall the Microsoft Edge WebView2 Runtime and try again.", Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }

    // ---------- hotkey ----------
    string TryRegisterHotkey(Hotkey h)
    {
        UnregisterHotKey(Handle, HOTKEY_ID);
        if (!Enum.TryParse<Keys>(h.Key, true, out var key)) return "That key is not supported.";
        uint mods = MOD_NOREPEAT | (h.Ctrl ? MOD_CONTROL : 0) | (h.Shift ? MOD_SHIFT : 0) | (h.Alt ? MOD_ALT : 0);
        return RegisterHotKey(Handle, HOTKEY_ID, mods, (uint)key) ? "" : "Another program is already using " + h.Text + ". Pick a different combination.";
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_HOTKEY && m.WParam.ToInt32() == HOTKEY_ID) { HotkeyPressed("hotkey", unchecked((uint)GetMessageTime())); return; }
        base.WndProc(ref m);
    }

    KeyWatch? keyWatch;
    uint? lastHotkeyAt;
    [DllImport("user32.dll")] static extern int GetMessageTime();

    /// <summary>
    /// Both ways of hearing the hotkey end up here; if they hear the same press, only the first one counts.
    /// <paramref name="at"/> is when the key was pressed (Windows' millisecond clock), not when we got round to handling it. Starting a capture keeps this
    /// thread busy, so the second hearing of one press can be handled seconds later; judged by handling time it looked like a new press and cancelled the capture.
    /// </summary>
    void HotkeyPressed(string via, uint at)
    {
        if (lastHotkeyAt is uint last && Math.Abs((long)unchecked((int)(at - last))) < 700) return;
        lastHotkeyAt = at;
        Paths.Log_($"hotkey pressed ({via}): " + settings.Hotkey.Text);
        _ = ToggleCaptureAsync();
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        UnregisterHotKey(Handle, HOTKEY_ID);
        keyWatch?.Dispose();
        capture?.Cancel();
        if (tray != null) { tray.Visible = false; tray.Dispose(); tray = null; }   // otherwise a ghost icon stays in the tray until the mouse passes over it
        base.OnFormClosed(e);
    }

    // ---------- capture ----------
    /// <summary>The game to capture: the one picked in the app if it is running, otherwise the only supported game that is running.
    /// This way the hotkey works in whatever game you are in, even if a different sim is selected in the app.</summary>
    SimDef ChooseCaptureSim()
    {
        if (SimService.IsRunning(currentSim)) return currentSim;
        var running = SimService.All.Where(s => !s.ComingSoon && SimService.IsRunning(s)).ToList();
        return running.Count == 1 ? running[0] : currentSim;
    }

    readonly System.Diagnostics.Stopwatch captureStartedAt = new();
    AppDef[]? appWatch;   // set by the page while an App Analyser test is running: record what these programs use during captures

    /// <param name="outsideGame">Asked for with a click in Dialed or its tray menu, so the player still has to get back into the game.</param>
    async Task ToggleCaptureAsync(bool outsideGame = false)
    {
        if (capture != null)
        {
            // A second press this soon is a bounce (a wheel or button box key sending two presses), not a wish to stop: several reports had captures
            // "cancelled after a couple of seconds" with no one pressing anything.
            if (captureStartedAt.ElapsedMilliseconds < 1500) { Paths.Log_($"capture: ignored a second press {captureStartedAt.ElapsedMilliseconds} ms after the start"); return; }
            Paths.Log_("capture: cancelled by hotkey or button"); capture.Cancel(); if (!SoundPack.Play("cancel")) CaptureService.BeepSeq((520, 220)); return;
        }
        capture = new CancellationTokenSource();
        captureStartedAt.Restart();
        var sim = ChooseCaptureSim();
        if (sim != currentSim)
        {
            Paths.Log_($"capture: {currentSim.Name} is selected but {sim.Name} is the game running, so capturing {sim.Name}");
            currentSim = sim; settings.LastSim = sim.Id; settings.Save();
            Post(new { type = "capture", phase = "sim", sim = sim.Id }); // the page switches its picker to match
        }
        var countdown = Settings.ValidCountdown(settings.Countdown);
        if (outsideGame && countdown == 0) countdown = 3;   // instant is for the hotkey: after a click the game is not in front yet
        Paths.Log_($"capture start: {sim.Name}, {Settings.ValidCaptureSeconds(settings.CaptureSeconds)}s, countdown {countdown}s");
        TrayText("Dialed: capturing");
        if (settings.HideOnCapture && Visible) HideToTray(true);   // out of the way of the game; the sounds still say what is happening
        if (countdown >= 6 && !SoundPack.Has("announce")) CaptureService.BeepSeq((784, 110), (1047, 150)); // "got it" (3 s and instant make their own sound at once), so the press is audible even when the app is hidden behind a full-screen game (the spoken "Capture about to start" does this job when it exists)
        try
        {
            var r = await CaptureService.RunAsync(sim, Settings.ValidCaptureSeconds(settings.CaptureSeconds), countdown, Post, capture.Token, appWatch);
            Post(new { type = "capture", phase = "done", sim = sim.Id, name = r.Name, text = r.Text, vramUsedBytes = r.VramUsedBytes, vramTotalBytes = r.VramTotalBytes, busy = r.Busy, apps = r.Apps, headset = r.Headset, window = r.Window });
            Notify("Capture complete", "Click to open Dialed.");
        }
        catch (OperationCanceledException) { Post(new { type = "capture", phase = "cancelled" }); Notify("Capture cancelled", "Nothing was saved."); }
        catch (Exception ex)
        {
            Paths.Log_("capture error: " + ex.Message);
            if (!SoundPack.Play("error")) CaptureService.BeepSeq((300, 200), (300, 200)); // two low beeps: it did not start
            Post(new { type = "capture", phase = "error", message = ex.Message });
            Notify("Capture did not start", ex.Message);
        }
        finally { capture.Dispose(); capture = null; TrayText("Dialed"); }
    }

    // ---------- page bridge ----------
    void Post(object payload)
    {
        var json = JsonSerializer.Serialize(payload);
        void send() { if (web.CoreWebView2 != null) web.CoreWebView2.PostWebMessageAsJson(json); }
        if (InvokeRequired) BeginInvoke(send); else send();
    }

    // ---------- Stream Deck wizard ----------
    DeckConfig deck = new();   // loaded in the constructor, once the data folder is known (a field initialiser runs before --data is read)
    CancellationTokenSource? deckRevert;
    bool deckChecked;
    void StopDeckRevert() { try { deckRevert?.Cancel(); } catch { /* already finished */ } deckRevert = null; }
    static string StreamDeckFolder => Path.Combine(Paths.DialedDocs, "Stream Deck");

    object DeckState()
    {
        deck = DeckConfig.Load();   // a button press changes the saved setup too (which iRacing mode is in use), so it is read fresh
        var screens = Displays.List();
        var (changed, missing) = DeckChecks.Drift(deck.Normal, screens);
        var ui = DeckSoftware.IRacingUi(deck.IRacingUiPath);
        return new
    {
        type = "deckState",
        screens = screens.Select(s => new { id = s.Id, name = s.Name, attached = s.Attached, primary = s.Primary, headset = s.Headset, x = s.X, y = s.Y, w = s.W, h = s.H, hz = s.Hz }).ToArray(),
        surround = DeckChecks.IsSurround(screens), changedScreens = changed, missingScreens = missing,
        installProblem = DeckChecks.InstallProblem(Application.ExecutablePath, Paths.DataOverride != null),
        launcher = new { found = ui != null, path = ui ?? "" }, currentMode = deck.CurrentMode,
        hasLayout = deck.Normal.Count > 0, layoutScreens = deck.Normal.Count, layoutSaved = deck.LayoutSaved,
        vrKeep = deck.VrKeep, driveKeep = deck.DriveKeep, replayKeep = deck.ReplayKeep,
        headsets = DeckSoftware.Headsets().Select(h => new { name = h.Name, path = h.Path }).ToArray(), headset = new { name = deck.HeadsetName, path = deck.HeadsetPath },
        steamVr = DeckSoftware.SteamVrInstalled(), useSteamVr = deck.UseSteamVr, openIRacing = deck.OpenIRacing, sd = SdInfo(),
        profiles = deck.Profiles, iracingRunning = SimService.IsRunning(SimService.IRacing), iracingUi = ui != null,
        models = DeckProfile.All().Select(m => new { id = m.Id, label = m.Label, keys = m.Cols * m.Rows }).ToArray(), model = deck.Model, buttons = deck.Buttons,
    };
    }

    object SdInfo()
    {
        var s = DeckSoftware.StreamDeck(deck.Model);
        int.TryParse(s.Version.Split('.')[0], out var major);
        return new { installed = s.Installed, running = s.Running, models = s.Models, version = s.Version, oldVersion = s.Version.Length > 0 && major < 7, unknownModels = s.UnknownModels, profileExists = s.ProfileExists };
    }

    static List<string> Strings(JsonElement r, string name) =>
        r.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.Array ? p.EnumerateArray().Select(e => e.GetString() ?? "").Where(s => s.Length > 0).ToList() : new();

    void HandleDeck(string type, JsonElement r)
    {
        switch (type)
        {
            case "deckKeep": StopDeckRevert(); break;
            case "deckProgress": _ = Task.Run(() => Post(new { type = "deckProgress", profileSeen = DeckProfile.Installed(DeckProfile.ProfileName, deck.Model, DateTime.TryParse(deck.ProfileCreated, out var madeAt) ? madeAt : DateTime.MaxValue), results = DeckResults.ReadAll(), since = deck.ProfileCreated })); break;
            case "deckPickLauncher":
            {
                using var dlg = new OpenFileDialog { Title = "Choose iRacingUI.exe", Filter = "iRacing launcher (iRacingUI.exe)|iRacingUI.exe|Programs (*.exe)|*.exe", CheckFileExists = true };
                if (dlg.ShowDialog(this) == DialogResult.OK) { deck = DeckConfig.Load(); deck.IRacingUiPath = dlg.FileName; deck.Save(); Post(new { type = "deckLauncher", path = dlg.FileName }); }
                break;
            }
            case "deckState": _ = Task.Run(() => Post(DeckState())); break;
            case "deckSoftware": _ = Task.Run(() => Post(new { type = "deckSoftware", sd = SdInfo() })); break;   // asked every few seconds while the screen is open
            case "deckOpenSd":
            {
                var app = DeckSoftware.StreamDeck();
                if (app.Path.Length > 0 && !app.Running) Unelevated.OpenTarget(app.Path);
                break;
            }
            case "deckSetup":
                deck = DeckConfig.Load();
                deck.VrKeep = Strings(r, "vrKeep"); deck.ReplayKeep = Strings(r, "replayKeep"); deck.DriveKeep = Strings(r, "driveKeep");
                deck.HeadsetName = r.TryGetProperty("headsetName", out var hn) ? hn.GetString() ?? "" : deck.HeadsetName;
                deck.HeadsetPath = r.TryGetProperty("headsetPath", out var hp) ? hp.GetString() ?? "" : deck.HeadsetPath;
                if (deck.HeadsetPath.Length > 0 && !deck.HeadsetPath.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) deck.HeadsetPath = "";
                deck.UseSteamVr = r.TryGetProperty("useSteamVr", out var us) && us.ValueKind == JsonValueKind.True;
                deck.OpenIRacing = !r.TryGetProperty("openIRacing", out var oi) || oi.ValueKind != JsonValueKind.False;
                if (r.TryGetProperty("model", out var md) && DeckProfile.All().Any(m => m.Id == md.GetString())) deck.Model = md.GetString()!;
                deck.Buttons = Strings(r, "buttons").Where(b => DeckActions.Verbs.Contains(b)).ToList();
                deck.Save();
                break;
            case "deckSaveLayout":
                _ = Task.Run(() =>
                {
                    var snap = Displays.Snapshot();
                    if (snap.Count == 0) { Post(new { type = "deckLayoutSaved", ok = false, message = "Dialed could not read your screens." }); return; }
                    deck.Normal = snap; deck.LayoutSaved = DateTime.Now.ToString("d MMM HH:mm");
                    var ids = snap.Select(m => m.Id).ToHashSet();
                    deck.VrKeep = deck.VrKeep.Where(ids.Contains).ToList(); deck.ReplayKeep = deck.ReplayKeep.Where(ids.Contains).ToList(); deck.DriveKeep = deck.DriveKeep.Where(ids.Contains).ToList();
                    var main = snap.FirstOrDefault(m => m.Primary) ?? snap[0];
                    if (deck.VrKeep.Count == 0) deck.VrKeep = new() { main.Id };
                    if (deck.ReplayKeep.Count == 0) deck.ReplayKeep = new() { main.Id };
                    if (deck.DriveKeep.Count == 0) deck.DriveKeep = snap.Select(m => m.Id).ToList();
                    deck.Save();
                    Paths.Log_("stream deck: saved normal layout of " + snap.Count + " screens");
                    Post(new { type = "deckLayoutSaved", ok = true, count = snap.Count, vrKeep = deck.VrKeep, driveKeep = deck.DriveKeep, replayKeep = deck.ReplayKeep });
                });
                break;
            case "deckSaveProfile":
            {
                var name = r.GetProperty("name").GetString() ?? "";
                if (name != "driving" && name != "vr" && name != "replay") break;
                if (SimService.IsRunning(SimService.IRacing)) { Post(new { type = "deckProfileSaved", name, ok = false, message = "Close iRacing first. It writes its settings when it closes, so Dialed would save the old ones." }); break; }
                var live = Path.Combine(Paths.IRacingDocs, name == "vr" ? "rendererDX11OpenXR.ini" : "rendererDX11Monitor.ini");
                if (!File.Exists(live)) { Post(new { type = "deckProfileSaved", name, ok = false, message = Path.GetFileName(live) + " was not found. Start iRacing once" + (name == "vr" ? " in VR" : "") + " so it creates it." }); break; }
                Directory.CreateDirectory(DeckConfig.ProfilesDir);
                DeckActions.KeepPrevious(DeckActions.ProfileFile(name));
                File.Copy(live, DeckActions.ProfileFile(name), true);
                deck.Profiles[name] = DateTime.Now.ToString("d MMM HH:mm"); deck.Save();
                Paths.Log_("stream deck: saved " + name + " iRacing settings");
                Post(new { type = "deckProfileSaved", name, ok = true, when = deck.Profiles[name] });
                break;
            }
            case "deckPick":
            {
                using var dlg = new OpenFileDialog { Title = "Choose your headset program", Filter = "Programs (*.exe)|*.exe", CheckFileExists = true };
                if (dlg.ShowDialog(this) == DialogResult.OK) Post(new { type = "deckPicked", name = Path.GetFileNameWithoutExtension(dlg.FileName), path = dlg.FileName });
                break;
            }
            case "deckRun":
            {
                var verb = r.GetProperty("verb").GetString() ?? "";
                if (!DeckActions.Verbs.Contains(verb)) break;
                var tried = r.TryGetProperty("tryit", out var ti) && ti.ValueKind == JsonValueKind.True && verb == "vr-on";
                if (verb == "vr-off") StopDeckRevert();
                _ = Task.Run(async () =>
                {
                    var res = await DeckActions.RunAsync(verb, deck);
                    Post(new { type = "deckRan", verb, ok = res.ok, message = res.message });
                    if (!tried || !res.ok) return;
                    StopDeckRevert();
                    var cts = deckRevert = new CancellationTokenSource();
                    try { await Task.Delay(20000, cts.Token); }
                    catch (OperationCanceledException) { return; }
                    Paths.Log_("stream deck: the screens were not kept, putting them back");
                    DeckActions.RunAsync("vr-off", deck).GetAwaiter().GetResult();
                    Post(new { type = "deckReverted" });
                });
                break;
            }
            case "deckCreate":
            {
                var verbs = Strings(r, "buttons").Where(b => DeckActions.Verbs.Contains(b)).ToList();
                var model = r.TryGetProperty("model", out var m2) ? m2.GetString() ?? "" : "";
                if (!DeckSoftware.StreamDeck().Installed) { Post(new { type = "deckCreated", ok = false, message = "Stream Deck is not installed yet. Install it from Elgato, open it, then try again." }); break; }
                if (verbs.Count == 0 || !DeckProfile.All().Any(m => m.Id == model)) { Post(new { type = "deckCreated", ok = false, message = "Choose at least one button and your Stream Deck model." }); break; }
                deck.Model = model; deck.Buttons = verbs; deck.Save();
                _ = Task.Run(() =>
                {
                    try
                    {
                        var tasks = DeckTasks.Install(verbs, Application.ExecutablePath);
                        if (!tasks.ok) { Post(new { type = "deckCreated", ok = false, message = tasks.message }); return; }
                        DeckResults.Clear(); deck.ProfileCreated = DateTime.Now.ToString("o"); deck.Save();
                        var launchers = DeckProfile.WriteLaunchers(verbs, DeckProfile.LauncherDir());
                        var made = DeckProfile.Create(model, verbs, launchers, deck.HeadsetName, StreamDeckFolder);
                        Paths.Log_("stream deck: profile written for " + model + " with " + verbs.Count + " buttons");
                        Post(new { type = "deckCreated", ok = true, path = made.path, folder = StreamDeckFolder, dropped = made.dropped });
                    }
                    catch (Exception ex) { Paths.Log_("stream deck profile failed: " + ex); Post(new { type = "deckCreated", ok = false, message = ex.Message }); }
                });
                break;
            }
            case "deckOpen": // the folder, or the profile file (which Stream Deck imports), always as the normal desktop user
            {
                var path = r.TryGetProperty("path", out var pp) ? pp.GetString() ?? "" : "";
                var full = Path.GetFullPath(path.Length > 0 ? path : StreamDeckFolder);
                if (full.StartsWith(StreamDeckFolder, StringComparison.OrdinalIgnoreCase) && (Directory.Exists(full) || File.Exists(full) && full.EndsWith(".streamDeckProfile", StringComparison.OrdinalIgnoreCase)))
                    Unelevated.OpenTarget(full);
                break;
            }
            case "deckRemove":
                _ = Task.Run(() =>
                {
                    DeckTasks.RemoveAll();
                    foreach (var d in new[] { Path.Combine(StreamDeckFolder, "buttons"), DeckProfile.LauncherDir() })
                        try { if (Directory.Exists(d)) foreach (var f in Directory.GetFiles(d).Where(f => DeckActions.Verbs.Contains(Path.GetFileNameWithoutExtension(f)))) File.Delete(f); } catch { /* left in place */ }
                    Post(new { type = "deckRemoved" });
                });
                break;
        }
    }

    // ---------- page updates ----------
    /// <summary>True while something is going on that an update must not interrupt: a capture, or a running game (or its launcher, such as Content Manager).</summary>
    bool UpdateWouldInterrupt() => capture != null || SimService.All.Any(SimService.Holds);

    async Task CheckUpdateAsync(bool silent, bool atStartup = false)
    {
        if (!UpdateService.Configured) { if (!silent) Post(new { type = "update", state = "error", message = "Updates are not switched on for this copy yet." }); return; }
        try
        {
            var info = await UpdateService.CheckAsync();
            pendingUpdate = info;
            if (info == null) { Post(new { type = "update", state = "none", silent, version = UpdateService.CurrentVersion() }); return; }
            var program = info.NeedsProgram || UpdateService.ProgramIsOlder(info);
            // Fully automatic: only on the check just after opening, only when nothing is running, and a program update is tried once per release.
            if (atStartup && settings.AutoInstall && !UpdateWouldInterrupt() && !(program && settings.AutoInstallTried == info.Version) && !(program && !info.HasInstaller))
            {
                Paths.Log_($"automatic update to {info.Version} ({(program ? "program" : "page")})");
                await ApplyUpdateAsync(auto: true);
                return;
            }
            Post(new { type = "update", state = "available", silent, version = info.Version, notes = info.Notes, size = info.Size,
                program, installer = info.HasInstaller, tried = program && settings.AutoInstallTried == info.Version });
        }
        catch (Exception ex)
        {
            Paths.Log_("update check of " + UpdateService.ManifestUrl + " failed: " + ex.Message + (ex.InnerException != null ? " (" + ex.InnerException.Message + ")" : ""));
            if (!silent) Post(new { type = "update", state = "error", message = "Could not check for updates. Check your internet connection and try again." });
        }
    }

    async Task ApplyUpdateAsync(bool auto = false)
    {
        var info = pendingUpdate;
        if (info == null) return;
        if (capture != null) { Post(new { type = "update", state = "error", message = "Finish or cancel the capture first, then update." }); return; }
        var program = info.NeedsProgram || UpdateService.ProgramIsOlder(info);
        Post(new { type = "update", state = "downloading", version = info.Version, program, auto });
        try
        {
            if (!program)
            {
                await UpdateService.ApplyAsync(info);
                pendingUpdate = null;
                if (auto) await MarkJustUpdatedAsync();
                await ReloadPageAsync();
                return;
            }
            // A program update: download the release's installer, check it, tell the player, then close so the installer can replace the files.
            if (!info.HasInstaller) throw new InvalidOperationException("This release has no installer attached. Download the latest Dialed from the releases page.");
            settings.AutoInstallTried = info.Version; settings.Save();   // set before running anything: a failure must never loop
            var path = await UpdateService.DownloadInstallerAsync(info);
            Post(new { type = "update", state = "installing", version = info.Version, auto });
            await MarkJustUpdatedAsync();
            await Task.Delay(3000);   // long enough to read the message
            if (capture != null || (auto && UpdateWouldInterrupt())) { Post(new { type = "update", state = "error", message = "Something started while the update was downloading, so it was not installed. It will be offered again." }); return; }
            UpdateService.LaunchInstaller(path);
            exiting = true; Close();
        }
        catch (Exception ex)
        {
            Paths.Log_("update failed: " + ex.Message);
            Post(new { type = "update", state = "error", message = ex.Message + (program ? " You can also download the latest Dialed from the releases page." : "") });
        }
    }

    /// <summary>So the page shows "Updated to version X" after it reloads or the program reopens.</summary>
    async Task MarkJustUpdatedAsync()
    {
        try { if (web.CoreWebView2 != null) await web.CoreWebView2.ExecuteScriptAsync("try{localStorage.setItem('dialed.justUpdated','1')}catch(e){}"); } catch { /* the page just won't say so */ }
    }

    async Task ReloadPageAsync()
    {
        var core = web.CoreWebView2;
        core.SetVirtualHostNameToFolderMapping("tuner.local", UpdateService.ActiveWeb(), CoreWebView2HostResourceAccessKind.Allow);
        try { await core.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.DiskCache); } catch { /* the page still reloads */ } // cache only: history lives in local storage and is kept
        core.Reload();
    }

    /// <summary>Writes the changed files of one sim (closing the sim first if asked), with backups and rollback.</summary>
    async Task WriteFilesAsync(int id, string simId, List<(string fileId, string name, string text)> files, bool closeSim, bool vr = false)
    {
        void Fail(string why) => Post(new { type = "iniWritten", id, ok = false, message = why, backup = (string?)null });
        try
        {
            var sim = SimService.ById(simId);
            if (sim == null) { Fail("Unknown sim."); return; }
            // LMU in VR: a change to the shared Settings.JSON must land in the graphics set for the mode being tuned
            var lmuSets = sim.Id == "lmu" && Paths.LmuVrEnabled;
            if (lmuSets && files.Any(f => f.fileId == "graphics") && LmuSets.GuardLive(vr) is { } wrongSet) { Fail(wrongSet); return; }
            if (closeSim && SimService.Holds(sim))
            {
                capture?.Cancel(); // never leave a capture running against a closing sim
                Post(new { type = "iniProgress", text = $"Closing {sim.Name}..." });
                var (closed, why) = await SimService.CloseAsync(sim);
                if (!closed) { Fail(why); return; }
                Post(new { type = "iniProgress", text = $"{sim.Name} closed. Saving your changes..." });
            }
            (bool ok, string message, string? backup) r;
            if (sim.Id == "iracing")
            {
                if (files.Count != 1) { Fail("iRacing has one settings file to change."); return; }
                r = IniService.Write(files[0].name, files[0].text);
            }
            else
            {
                var items = new List<(SimFile, string)>();
                foreach (var f in files)
                {
                    var def = SimService.FilesFor(sim, vr).FirstOrDefault(x => x.Id == f.fileId);
                    if (def == null) { Fail($"{f.name} is not one of the files this tool changes for {sim.Name}."); return; }
                    // LMU's video file is Config_DX11.ini or, in VR, Config_DX11_VR.ini: the page's file must be the one this mode writes
                    if (sim.Id == "lmu" && !def.Name.Equals(f.name, StringComparison.OrdinalIgnoreCase)) { Fail($"{f.name} is not the file Dialed changes for {sim.Name} {(vr ? "in VR" : "on a monitor")}. Choose the start screen's matching option and try again."); return; }
                    items.Add((def, f.text));
                }
                r = SimService.WriteSet(sim, items);
                if (r.ok && lmuSets && items.Any(x => x.Item1.Id == "graphics")) LmuSets.FollowLive();   // the graphics set in LMU now follows the change
            }
            Paths.Log_($"write {sim.Name}: ok={r.ok} {r.message}");
            Post(new { type = "iniWritten", id, ok = r.ok, message = r.message, backup = r.backup });
        }
        catch (Exception ex)
        {
            Paths.Log_("write files failed: " + ex);
            Fail(ex.Message);
        }
    }

    bool lmuLaunching;
    /// <summary>LMU in VR: waits until Pimax Home has settled if Pimax Play was only just opened (PimaxStartup), then asks Steam for the "openxr" launch (+XR).</summary>
    async Task LaunchLmuVrAsync(SimDef s)
    {
        if (lmuLaunching) return;
        lmuLaunching = true;
        var ok = false;
        try
        {
            if (s.SteamAppId is { } id && id.All(char.IsDigit) && !SimService.IsRunning(s))
            {
                var giveUp = DateTime.Now + PimaxStartup.MaxWait + TimeSpan.FromSeconds(15);
                while (DateTime.Now < giveUp)
                {
                    var (pimax, home) = PimaxStartup.Now();
                    var wait = PimaxStartup.Wait(DateTime.Now, pimax, home);
                    if (wait <= TimeSpan.Zero) break;
                    var secs = (int)Math.Ceiling(wait.TotalSeconds);
                    Post(new { type = "launchProgress", text = home == null
                        ? $"Waiting for Pimax Home to open in the headset before starting {s.Name} (at most {secs} s). Starting a game while Pimax Home is still loading gets it closed."
                        : $"Pimax Home is up. Starting {s.Name} in {secs} s..." });
                    await Task.Delay(wait < TimeSpan.FromSeconds(1) ? wait : TimeSpan.FromSeconds(1));
                }
                ok = !SimService.IsRunning(s) && Unelevated.OpenTarget("steam://launch/" + id + "/openxr");
            }
        }
        catch (Exception ex) { Paths.Log_("launch in OpenXR failed: " + ex.Message); }
        finally { lmuLaunching = false; }
        Paths.Log_($"launch {s.Name} in OpenXR: {ok}");
        Post(new { type = "simLaunched", ok });
    }

    /// <summary>LMU in VR: closes LMU if asked, then swaps the graphics set (LmuSets.Switch) and tells the page what happened.</summary>
    async Task LmuSwitchAsync(string to, bool closeSim)
    {
        try
        {
            var sim = SimService.Lmu;
            if (!Paths.LmuVrEnabled) { Post(new { type = "lmuSwitched", ok = false, message = "LMU in VR is not switched on." }); return; }
            if (closeSim && SimService.Holds(sim))
            {
                capture?.Cancel();
                Post(new { type = "lmuSwitchProgress", text = $"Closing {sim.Name}..." });
                var (closed, why) = await SimService.CloseAsync(sim);
                if (!closed) { Post(new { type = "lmuSwitched", ok = false, message = why, status = LmuSets.StatusLive() }); return; }
            }
            var res = LmuSets.SwitchLive(to);
            Post(new { type = "lmuSwitched", ok = res.Ok, message = res.Message, to, savedBack = res.SavedBack, seeded = res.Seeded, backup = res.Backup, status = LmuSets.StatusLive() });
        }
        catch (Exception ex)
        {
            Paths.Log_("lmu switch failed: " + ex);
            Post(new { type = "lmuSwitched", ok = false, message = ex.Message });
        }
    }

    /// <summary>Opens an https link in the default browser, in the user's normal session, so the browser does not inherit this app's admin rights.</summary>
    static void OpenExternal(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u) || u.Scheme != Uri.UriSchemeHttps) return;
        if (!Unelevated.OpenTarget(u.AbsoluteUri)) Paths.Log_("open url failed: " + u.Host);
    }

    async Task RestoreAsync(string simId, string file, bool closeSim)
    {
        try
        {
            var sim = SimService.ById(simId);
            if (sim == null) { Post(new { type = "restored", ok = false, message = "Unknown sim." }); return; }
            if (closeSim && SimService.Holds(sim))
            {
                capture?.Cancel();
                Post(new { type = "backupProgress", text = $"Closing {sim.Name}..." });
                var (closed, why) = await SimService.CloseAsync(sim);
                if (!closed) { Post(new { type = "restored", ok = false, message = why }); return; }
            }
            var (ok, message) = BackupService.Restore(simId, file);
            Post(new { type = "restored", ok, message });
        }
        catch (Exception ex)
        {
            Paths.Log_("restore failed: " + ex);
            Post(new { type = "restored", ok = false, message = ex.Message });
        }
    }

    async Task ReportAsync(string message, string contact, bool withData, bool withSettings, string pageState, string summary)
    {
        try
        {
            var sim = currentSim; var ini = settings.LastIni;
            Paths.Log_($"report requested (data={withData}, settings={withSettings})");
            var zip = await Task.Run(() => ReportService.Build(message, contact, withData, withSettings, pageState, sim, ini));
            var header = ReportService.SystemText(sim, ini);
            var sent = await ReportService.PostAsync(message, contact, header + "\n" + summary);
            var dir = Path.GetDirectoryName(zip)!;
            var opened = Unelevated.OpenTarget(dir);
            Post(new { type = "reportDone", ok = true, sent, path = zip, folderOpened = opened });
        }
        catch (Exception ex)
        {
            Paths.Log_("report failed: " + ex);
            Post(new { type = "reportDone", ok = false, sent = false, path = "", error = ex.Message });
        }
    }

    void OnMessage(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            var r = doc.RootElement;
            switch (r.GetProperty("type").GetString())
            {
                case "hello":
                    if (!deckChecked) { deckChecked = true; _ = Task.Run(() => DeckTasks.KeepCurrent(deck, Application.ExecutablePath)); }
                    Post(new
                    {
                        type = "hello", appVersion = new { content = UpdateService.CurrentVersion(), host = UpdateService.HostVersion },
                        updates = new { configured = UpdateService.Configured, auto = settings.AutoUpdateCheck, autoInstall = settings.AutoInstall, canRevert = UpdateService.CanRevert },
                        hotkey = HotkeyInfo(), hotkeyError = hotkeyStatus, iniDir = Paths.IRacingDocs,
                        ini = IniService.List(), lastIni = settings.LastIni, seconds = Settings.ValidCaptureSeconds(settings.CaptureSeconds), countdown = Settings.ValidCountdown(settings.Countdown), countdownChoice = true, appAnalyser = true, streamDeck = true,
                        cueVoice = settings.CueVoice, voiceClips = SoundPack.ClipsExist(), screenHz = PcCheck.PrimaryRefresh(),
                        tray = new { mode = settings.TrayMode, hideOnCapture = settings.HideOnCapture, notify = settings.NotifyOnCapture },
                        elevated = Unelevated.IsElevated(), docsDir = Paths.DialedDocs,
                        busy = Busy.Running(), sims = SimService.Describe(), running = SimService.RunningMap(), holding = SimService.HoldingMap(), sim = currentSim.Id,
                        enabledSims = Paths.EnabledSims.ToArray(), vrEnabled = Paths.VrEnabled,
                        lmuVr = Paths.LmuVrEnabled, lmuSets = Paths.LmuVrEnabled ? LmuSets.StatusLive() : null,
                    });
                    break;
                case "log": // errors from the page itself, so they end up in the same log
                {
                    var line = (r.GetProperty("line").GetString() ?? "").Replace('\r', ' ').Replace('\n', ' ');
                    Paths.Log_("page: " + (line.Length > 600 ? line.Substring(0, 600) : line));
                    break;
                }
                case "report":
                {
                    var msg = r.GetProperty("message").GetString() ?? "";
                    var contact = r.TryGetProperty("contact", out var cp) ? cp.GetString() ?? "" : "";
                    var withData = r.TryGetProperty("data", out var dp) && dp.GetBoolean();
                    var withSettings = r.TryGetProperty("settings", out var sp2) && sp2.GetBoolean();
                    var pageState = r.TryGetProperty("state", out var st) ? st.GetString() ?? "" : "";
                    var summary = r.TryGetProperty("summary", out var su) ? su.GetString() ?? "" : "";
                    _ = ReportAsync(msg, contact, withData, withSettings, pageState, summary);
                    break;
                }
                case "pcCheck":
                {
                    var pid = r.TryGetProperty("id", out var pidp) ? pidp.GetInt32() : 0;
                    _ = Task.Run(() =>
                    {
                        try { Post(new { type = "pcCheck", id = pid, ok = true, facts = PcCheck.Collect() }); Paths.Log_("pc check: done"); }
                        catch (Exception ex) { Paths.Log_("pc check failed: " + ex.Message); Post(new { type = "pcCheck", id = pid, ok = false, message = ex.Message }); }
                    });
                    break;
                }
                case "checkUpdate": _ = CheckUpdateAsync(silent: false); break;
                case "applyUpdate": _ = ApplyUpdateAsync(); break;
                case "revertUpdate":
                    if (capture != null) { Post(new { type = "update", state = "error", message = "Finish or cancel the capture first." }); break; }
                    if (UpdateService.Revert()) _ = ReloadPageAsync(); else Post(new { type = "update", state = "error", message = "There is no earlier version to go back to." });
                    break;
                case "setUpdateCheck":
                    settings.AutoUpdateCheck = r.GetProperty("enabled").GetBoolean(); settings.Save();
                    break;
                case "setAutoInstall":
                    settings.AutoInstall = r.GetProperty("enabled").GetBoolean(); settings.Save();
                    Paths.Log_("install updates automatically: " + settings.AutoInstall);
                    break;
                case "setTray":
                    settings.TrayMode = r.GetProperty("mode").GetBoolean(); settings.HideOnCapture = r.GetProperty("hideOnCapture").GetBoolean(); settings.NotifyOnCapture = r.GetProperty("notify").GetBoolean();
                    settings.Save();
                    if (tray != null && Visible) tray.Visible = settings.TrayMode;
                    else if (settings.TrayMode) Tray().Visible = true;
                    Paths.Log_($"tray: keep in tray {settings.TrayMode}, hide on capture {settings.HideOnCapture}, notify {settings.NotifyOnCapture}");
                    break;
                case "setCaptureSeconds":
                    if (capture != null) break;   // never changes the length of a capture that is running
                    settings.CaptureSeconds = Settings.ValidCaptureSeconds(r.GetProperty("seconds").GetInt32()); settings.Save();
                    Paths.Log_("capture length: " + settings.CaptureSeconds + " s");
                    break;
                case "setCueVoice":
                    settings.CueVoice = r.GetProperty("voice").GetBoolean(); settings.Save();
                    SoundPack.UseVoice = settings.CueVoice; SoundPack.ForgetAll();
                    Paths.Log_("countdown sound: " + (settings.CueVoice ? "voice" : "beeps"));
                    break;
                case "setSim":
                    currentSim = SimService.ById(r.GetProperty("sim").GetString()) ?? SimService.IRacing;
                    settings.LastSim = currentSim.Id; settings.Save();
                    break;
                case "readSim": // sims with fixed file locations (everything except iRacing, which has a file picker)
                {
                    var sim = SimService.ById(r.GetProperty("sim").GetString()) ?? SimService.IRacing;
                    var vr = r.TryGetProperty("vr", out var rv) && rv.ValueKind == JsonValueKind.True;   // LMU tuned for VR: its VR video file instead of the monitor one
                    Post(new { type = "simFiles", sim = sim.Id, vr, files = SimService.ReadAll(sim, vr) });
                    if (sim.Id == "lmu" && Paths.LmuVrEnabled) Post(new { type = "lmuSets", status = LmuSets.StatusLive() });
                    break;
                }
                case "launchSim": // starts a Steam game through Steam, in the user's normal (non-admin) session
                {
                    var s = SimService.ById(r.GetProperty("sim").GetString());
                    // LMU in VR starts through Steam's "openxr" launch option (+XR): straight to the headset's OpenXR runtime, without SteamVR
                    var xr = s?.Id == "lmu" && Paths.LmuVrEnabled && r.TryGetProperty("vr", out var lv) && lv.ValueKind == JsonValueKind.True;
                    if (xr) { _ = LaunchLmuVrAsync(s!); break; }
                    var ok = s != null && !s.ComingSoon && s.SteamAppId != null && s.SteamAppId.All(char.IsDigit) && !SimService.IsRunning(s)
                        && Unelevated.OpenTarget("steam://rungameid/" + s.SteamAppId);
                    Paths.Log_($"launch {s?.Name}: {ok}");
                    Post(new { type = "simLaunched", ok });
                    break;
                }
                case "openUrl":
                    OpenExternal(r.GetProperty("url").GetString() ?? "");
                    break;
                case "listBackups":
                    Post(new { type = "backups", items = BackupService.List() });
                    break;
                case "restoreBackup":
                    _ = RestoreAsync(r.GetProperty("sim").GetString() ?? "iracing", r.GetProperty("file").GetString() ?? "",
                        r.TryGetProperty("closeSim", out var rc) && rc.GetBoolean());
                    break;
                case "scanTidy":
                    Post(new { type = "tidy", items = BackupService.ScanLoose(), dir = Paths.Backups });
                    break;
                case "moveTidy":
                {
                    var files = r.GetProperty("files").EnumerateArray().Select(e => e.GetString() ?? "").ToList();
                    var (moved, failed) = BackupService.MoveLoose(files);
                    Post(new { type = "tidyDone", moved, failed, dest = Path.Combine(Paths.Backups, BackupService.MovedFolder) });
                    break;
                }
                case "setAppWatch":
                    appWatch = r.TryGetProperty("apps", out var wl) && wl.ValueKind == JsonValueKind.Array ? AppDef.FromJson(wl) : null;
                    Paths.Log_("app watch: " + (appWatch == null ? "off" : appWatch.Length + " programs"));
                    break;
                case "appScan":
                {
                    var defs = AppDef.FromJson(r.GetProperty("apps"));
                    _ = Task.Run(() => Post(new { type = "appScan", running = AppUsage.Running(defs) }));
                    break;
                }
                case "deckProgress": case "deckPickLauncher": case "deckKeep": case "deckState": case "deckSoftware": case "deckOpenSd": case "deckSetup": case "deckSaveLayout": case "deckSaveProfile": case "deckPick": case "deckRun": case "deckCreate": case "deckRemove": case "deckOpen":
                    HandleDeck(r.GetProperty("type").GetString() ?? "", r);
                    break;
                case "busyCheck":
                    Post(new { type = "busy", busy = Busy.Running(), running = SimService.RunningMap(), holding = SimService.HoldingMap() });
                    break;
                case "readIni": // iRacing: the user picks which renderer file
                {
                    var name = r.GetProperty("name").GetString() ?? "";
                    settings.LastIni = name; settings.Save();
                    Post(new { type = "ini", name, text = IniService.Read(name) });
                    break;
                }
                case "writeFiles":
                {
                    var files = r.GetProperty("files").EnumerateArray()
                        .Select(e => (e.GetProperty("fileId").GetString() ?? "", e.GetProperty("name").GetString() ?? "", e.GetProperty("text").GetString() ?? "")).ToList();
                    _ = WriteFilesAsync(r.GetProperty("id").GetInt32(), r.GetProperty("sim").GetString() ?? "iracing", files,
                        r.TryGetProperty("closeSim", out var cs) && cs.GetBoolean(), r.TryGetProperty("vr", out var wv) && wv.ValueKind == JsonValueKind.True);
                    break;
                }
                case "lmuSwitch": // LMU in VR: put the monitor or the VR graphics set into Settings.JSON
                    _ = LmuSwitchAsync(r.GetProperty("to").GetString() ?? "", r.TryGetProperty("closeSim", out var lc) && lc.GetBoolean());
                    break;
                case "lmuClaim": // LMU in VR: the player says which graphics are in LMU now
                {
                    var res = Paths.LmuVrEnabled ? LmuSets.ClaimLive(r.GetProperty("mode").GetString() ?? "") : new LmuSets.Result(false, "LMU in VR is not switched on.");
                    Post(new { type = "lmuSwitched", ok = res.Ok, message = res.Message, claimed = true, status = Paths.LmuVrEnabled ? LmuSets.StatusLive() : null });
                    break;
                }
                case "startCapture": _ = ToggleCaptureAsync(outsideGame: !(r.TryGetProperty("next", out var nx) && nx.GetBoolean())); break;   // "next": the following run of three, the player is already driving
                case "setCountdown":
                    if (capture != null) break;
                    settings.Countdown = Settings.ValidCountdown(r.GetProperty("seconds").GetInt32()); settings.Save();
                    Paths.Log_("countdown: " + settings.Countdown + " s");
                    break;
                case "setHotkey":
                {
                    var h = new Hotkey
                    {
                        Ctrl = r.GetProperty("ctrl").GetBoolean(), Shift = r.GetProperty("shift").GetBoolean(),
                        Alt = r.GetProperty("alt").GetBoolean(), Key = r.GetProperty("key").GetString() ?? "F11",
                    };
                    var err = TryRegisterHotkey(h);
                    Paths.Log_($"hotkey {h.Text}: " + (err == "" ? "registered" : "NOT registered (" + err + ")"));
                    if (err == "") { settings.Hotkey = h; settings.Save(); keyWatch?.Set(h); }
                    else TryRegisterHotkey(settings.Hotkey); // put the old one back
                    Post(new { type = "hotkey", ok = err == "", error = err, hotkey = HotkeyInfo() });
                    break;
                }
                case "postForm": // "Share my result": a Google Form response, only to docs.google.com/forms, only with what the player saw in the preview
                {
                    var formUrl = r.GetProperty("url").GetString() ?? "";
                    var posted = false;
                    if (System.Text.RegularExpressions.Regex.IsMatch(formUrl, @"^https://docs\.google\.com/forms/d/e/[A-Za-z0-9_-]+/formResponse$"))
                    {
                        var fields = new List<KeyValuePair<string, string>>();
                        foreach (var p in r.GetProperty("fields").EnumerateObject())
                            if (System.Text.RegularExpressions.Regex.IsMatch(p.Name, @"^entry\.\d+$")) fields.Add(new(p.Name, (p.Value.GetString() ?? "").Length > 6000 ? (p.Value.GetString() ?? "")[..6000] : p.Value.GetString() ?? ""));
                        _ = Task.Run(async () =>
                        {
                            try
                            {
                                using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(20) };
                                using var resp = await http.PostAsync(formUrl, new FormUrlEncodedContent(fields));
                                var code = (int)resp.StatusCode; Paths.Log_("shared result posted: HTTP " + code);
                                Post(new { type = "formPosted", ok = code >= 200 && code < 400 });
                            }
                            catch (Exception ex) { Paths.Log_("shared result failed: " + ex.Message); Post(new { type = "formPosted", ok = false }); }
                        });
                        posted = true;
                    }
                    if (!posted) Post(new { type = "formPosted", ok = false });
                    break;
                }
                case "createShortcuts":
                {
                    var (desktop, startMenu, error) = Shortcuts.Create();
                    Post(new { type = "shortcuts", ok = desktop || startMenu, desktop, startMenu, message = error });
                    break;
                }
                case "saveImage": // the share card: a PNG the page drew, saved into Documents\Dialed\Share cards
                {
                    try
                    {
                        var file = ShareCards.Save(r.GetProperty("name").GetString() ?? "Dialed.png", r.GetProperty("data").GetString() ?? "");
                        Unelevated.OpenTarget(Path.GetDirectoryName(file)!);
                        Post(new { type = "imageSaved", ok = true, path = file });
                    }
                    catch (Exception ex) { Paths.Log_("share image: " + ex.Message); Post(new { type = "imageSaved", ok = false, message = ex.Message }); }
                    break;
                }
                case "saveExport": // Export my settings and history: a JSON file the page built, saved into Documents\Dialed\Exports and shown in Explorer
                {
                    try
                    {
                        var file = SettingsExports.Save(r.GetProperty("name").GetString() ?? "Dialed-settings", r.GetProperty("text").GetString() ?? "");
                        Unelevated.OpenTarget(Path.GetDirectoryName(file)!);
                        Post(new { type = "exportSaved", ok = true, path = file });
                    }
                    catch (Exception ex) { Paths.Log_("export: " + ex.Message); Post(new { type = "exportSaved", ok = false, message = ex.Message }); }
                    break;
                }
                case "openFolder":
                {
                    var sim = SimService.ById(r.TryGetProperty("sim", out var sp) ? sp.GetString() : null) ?? currentSim;
                    string? folder = r.GetProperty("which").GetString() == "backups" ? SimService.BackupsDir(sim) : Paths.Captures;
                    if (folder == null) { Post(new { type = "folderOpened", ok = false, path = "" }); break; }
                    var parent = Path.GetDirectoryName(folder);
                    if (folder == Paths.Captures || (parent != null && Directory.Exists(parent))) Directory.CreateDirectory(folder);
                    var opened = Directory.Exists(folder) && Unelevated.OpenTarget(folder);
                    Post(new { type = "folderOpened", ok = opened, path = folder }); // if it could not open, the page shows the path
                    break;
                }
            }
        }
        catch (Exception ex)
        {
            Paths.Log_("message failed: " + ex);
            Post(new { type = "error", message = ex.Message });
        }
    }

    object HotkeyInfo() => new { ctrl = settings.Hotkey.Ctrl, shift = settings.Hotkey.Shift, alt = settings.Hotkey.Alt, key = settings.Hotkey.Key, text = settings.Hotkey.Text };

    // ---------- backup self test: `iRGraphicsTuner.exe --selftest-backups --docs=<throwaway> --lmu=<throwaway>` ----------
    // Exercises backup, restore, list, rollback and tidy against folders prepared by the tester. Never run it on a real sim folder.
    void RunBackupSelfTest()
    {
        var checks = new List<object>();
        void Check(string name, bool pass, string detail = "") => checks.Add(new { name, pass, detail });
        try
        {
            // ----- shared logs must not reveal the Windows user name -----
            var redacted = ReportService.Redact(@"2026-11-18T05:00:00 moved 3 backup(s) to C:\Users\sean\Documents\iRacing and D:\x\sean\y; user sean says hi", "sean", @"C:\Users\sean");
            Check("Report: the user name in a profile path is replaced", redacted.Contains(@"C:\Users\USER\Documents\iRacing"), redacted);
            Check("Report: the user name as a folder in another path is replaced, plain words are not", redacted.Contains(@"D:\x\USER\y") && redacted.Contains("user sean says hi"), redacted);
            Check("Report: text without the user name is unchanged", ReportService.Redact("capture start: RaceRoom, 60s", "sean", @"C:\Users\sean") == "capture start: RaceRoom, 60s");

            // ----- graphics memory sanity rule (RaceRoom reported 43,683 MB "dedicated" on an 8 GB card) -----
            const double MB = 1048576.0;
            Check("VRAM: a normal game keeps its dedicated figure (7265 MB of 7800 in use on the card)", Vram.Sampler.Plausible(7265 * MB, 6900 * MB, 7800 * MB, 8192L * 1048576) == 7265 * MB);
            Check("VRAM: an impossible figure (43,683 MB when the card uses 4,817) falls back to the resident figure", Vram.Sampler.Plausible(43683 * MB, 2696 * MB, 4817 * MB, 8192L * 1048576) == 2696 * MB);
            Check("VRAM: with no adapter figure, more than 125% of the card is rejected", Vram.Sampler.Plausible(43683 * MB, 2696 * MB, null, 8192L * 1048576) == 2696 * MB);
            Check("VRAM: with no adapter figure, a plausible value is kept", Vram.Sampler.Plausible(7000 * MB, 6000 * MB, null, 8192L * 1048576) == 7000 * MB);
            Check("VRAM: with nothing else to go on the original figure is kept", Vram.Sampler.Plausible(43683 * MB, null, 4817 * MB, 8192L * 1048576) == 43683 * MB);

            // ----- App Analyser: read-only, against whatever is running on this PC (Explorer always is) -----
            var watch = new[] { new AppDef("Explorer", "Other apps", new[] { "explorer" }, true), new AppDef("Nothing", "Overlays", new[] { "no-such-program*" }, false) };
            Check("Apps: spots a running program and not a missing one", AppUsage.Running(watch).SequenceEqual(new[] { "Explorer" }));
            Check("Apps: the page's list is read, and too-short patterns are ignored",
                AppDef.FromJson(JsonDocument.Parse("[{\"name\":\"A\",\"section\":\"s\",\"match\":[\"abc*\"]},{\"name\":\"B\",\"section\":\"s\",\"match\":[\"*\"]}]").RootElement).Select(d => d.Name).SequenceEqual(new[] { "A" }));
            var timer = Stopwatch.StartNew();
            var usage = Task.Run(async () => { var s = new AppUsage.Sampler(watch, new[] { "no-such-sim" }); await Task.Delay(10000); return await s.StopAsync(); }).GetAwaiter().GetResult();
            var usageJson = JsonSerializer.Serialize(usage);
            using (var u = JsonDocument.Parse(usageJson))
            {
                var sane = u.RootElement.ValueKind == JsonValueKind.Object && u.RootElement.GetProperty("samples").GetInt32() >= 1 &&   /* the first counter reading after a restart can take seconds */u.RootElement.GetProperty("apps").GetArrayLength() == 1
                    && u.RootElement.GetProperty("apps")[0].GetProperty("memoryMB").GetDouble() > 10 && u.RootElement.GetProperty("pcCpu").GetDouble() is > 0 and <= 100;
                Check("Apps: records what a program used", sane, usageJson);
            }

            // ----- Stream Deck buttons: nothing here changes a screen, closes a program or touches iRacing -----
            Check("Deck: the display structure matches Windows' (220 bytes)", Displays.ModeSize == 220, Displays.ModeSize.ToString());
            var shown = Displays.List();
            Check("Deck: lists the connected screens", shown.Count(s => s.Attached && s.W > 0) >= Math.Min(1, SystemInformation.MonitorCount) && shown.All(s => s.Id.Length > 0 && s.Name.Length > 0),
                string.Join("; ", shown.Select(s => $"{s.Name} {s.W}x{s.H}@{s.Hz} {(s.Attached ? "on" : "off")}")));
            // a Stream Deck setup saved in the data folder is still there after Dialed restarts (the folder comes from --data in these runs)
            var seededDeck = Path.Combine(Paths.Data, "deck.json");
            Check("Deck: the saved setup is read from the data folder at start", !File.Exists(seededDeck) || deck.Normal.Count > 0, File.Exists(seededDeck) ? deck.Normal.Count + " screens loaded" : "nothing saved");
            var sdApp = DeckSoftware.StreamDeck();
            Check("Deck: finds the Stream Deck software without error", sdApp.Running ? sdApp.Installed : true, $"installed {sdApp.Installed}, open {sdApp.Running}, decks: {string.Join(",", sdApp.Models)}");
            Check("Deck: choosing no screens, or none that exist, changes nothing", !Displays.Keep(new string[0], new()).ok && !Displays.Keep(new[] { "no-such-screen" }, new()).ok);
            Check("Deck: a button with nothing set up says so instead of acting", !DeckActions.RunAsync("headset-open", new DeckConfig()).GetAwaiter().GetResult().ok
                && !DeckActions.RunAsync("vr-on", new DeckConfig()).GetAwaiter().GetResult().ok && !DeckActions.RunAsync("iracing-driving", new DeckConfig()).GetAwaiter().GetResult().ok
                && !DeckActions.RunAsync("no-such-button", new DeckConfig()).GetAwaiter().GetResult().ok);
            var taskXml = new System.Xml.XmlDocument(); taskXml.LoadXml(DeckTasks.Xml("vr-on", @"C:\Program Files\Dialed & Co\Dialed.exe", "S-1-5-21-1"));
            Check("Deck: the scheduled task is valid, runs with the highest rights and passes the button name",
                taskXml.OuterXml.Contains("HighestAvailable") && taskXml.OuterXml.Contains("--deck vr-on") && taskXml.OuterXml.Contains("Dialed &amp; Co"));
            // the file swap the iRacing buttons do, with three different sets so a wrong file or a wrong target shows up
            var swapDir = Path.Combine(Path.GetTempPath(), "dialed-deck-swap-" + Environment.ProcessId);
            try
            {
                var sd = Path.Combine(swapDir, "docs"); var sb = Path.Combine(swapDir, "backups"); var sets = Path.Combine(swapDir, "sets"); Directory.CreateDirectory(sd); Directory.CreateDirectory(sets);
                string Live(string n) => File.ReadAllText(Path.Combine(sd, n));
                string Set(string n) => File.ReadAllText(Path.Combine(sets, n + ".ini"));
                string Bak(string p) => p.Length > 0 ? File.ReadAllText(p) : "(none)";
                File.WriteAllText(Path.Combine(sd, "rendererDX11Monitor.ini"), "ORIGINAL-MONITOR"); File.WriteAllText(Path.Combine(sd, "rendererDX11OpenXR.ini"), "ORIGINAL-OPENXR");
                foreach (var n in new[] { "driving", "replay", "vr" }) File.WriteAllText(Path.Combine(sets, n + ".ini"), n.ToUpperInvariant() + "-SET");
                var cfg = new DeckConfig();
                var b1 = DeckActions.ApplySavedSet("driving", cfg, sd, sb, sets);
                var step1 = Live("rendererDX11Monitor.ini") == "DRIVING-SET" && Bak(b1) == "ORIGINAL-MONITOR" && Live("rendererDX11OpenXR.ini") == "ORIGINAL-OPENXR" && cfg.CurrentMode == "driving";
                // the player changes a setting in iRacing while in Driving, then switches to Replay: the change must live on in the Driving set
                File.WriteAllText(Path.Combine(sd, "rendererDX11Monitor.ini"), "DRIVING-SET+TWEAK");
                var b2 = DeckActions.ApplySavedSet("replay", cfg, sd, sb, sets);
                var step2 = Live("rendererDX11Monitor.ini") == "REPLAY-SET" && Bak(b2) == "DRIVING-SET+TWEAK" && Set("driving") == "DRIVING-SET+TWEAK" && cfg.CurrentMode == "replay";
                var b3 = DeckActions.ApplySavedSet("driving", cfg, sd, sb, sets);
                var step3 = Live("rendererDX11Monitor.ini") == "DRIVING-SET+TWEAK" && Set("replay") == "REPLAY-SET" && cfg.CurrentMode == "driving";
                // the VR file is the player's own: it is kept as it is, the saved copy follows it, and the monitor file is not touched
                var b4 = DeckActions.ApplySavedSet("vr", cfg, sd, sb, sets);
                var step4 = Live("rendererDX11OpenXR.ini") == "ORIGINAL-OPENXR" && Set("vr") == "ORIGINAL-OPENXR" && Bak(b4) == "ORIGINAL-OPENXR" && Live("rendererDX11Monitor.ini") == "DRIVING-SET+TWEAK";
                Check("Deck: each iRacing button puts its own saved set on the right file, keeps the player's own changes, and backs up what was there", step1 && step2 && step3 && step4, $"{step1} {step2} {step3} {step4}");
            }
            finally { try { Directory.Delete(swapDir, true); } catch { /* temp */ } }
            var guardDir = Path.Combine(Path.GetTempPath(), "dialed-deck-guard-" + Environment.ProcessId);
            try
            {
                var gd = Path.Combine(guardDir, "docs"); var gb = Path.Combine(guardDir, "backups"); var gs = Path.Combine(guardDir, "sets"); Directory.CreateDirectory(gd); Directory.CreateDirectory(gs);
                var monitor = Path.Combine(gd, "rendererDX11Monitor.ini"); var driving = Path.Combine(gs, "driving.ini");
                string Ini(int screens, int width, int angle, int detail) => $"[Graphics Options]\r\nObjectDetail={detail}   \t; detail\r\n[Display]\r\nwindowedWidth={width}   \t; w\r\nwindowedHeight=1440\r\n[MonitorSetup]\r\nNumMonitors={screens}   \t; 1 or 3\r\nScreenAngles={angle}   \t; deg\r\n";
                var triple = Ini(3, 7680, 65, 1);
                File.WriteAllText(driving, triple); File.WriteAllText(Path.Combine(gs, "replay.ini"), "REPLAY-SET");
                // a single-screen file, and a triple file whose side angles were reset: neither may replace the saved set
                var kept = true;
                foreach (var broken in new[] { Ini(1, 2560, 0, 0), Ini(3, 7680, 0, 1) })
                {
                    var told = "";
                    File.WriteAllText(monitor, broken);
                    var bak = DeckActions.ApplySavedSet("driving", new DeckConfig { CurrentMode = "driving" }, gd, gb, gs, m => told = m);
                    kept &= told == "driving" && File.ReadAllText(driving) == triple && File.ReadAllText(monitor) == triple && File.ReadAllText(bak) == broken;
                }
                Check("Deck: a changed screen setup never replaces the saved set, and is still backed up", kept);
                var tweak = Ini(3, 7680, 60, 2); var warned = false;
                File.WriteAllText(monitor, tweak);
                DeckActions.ApplySavedSet("replay", new DeckConfig { CurrentMode = "driving" }, gd, gb, gs, _ => warned = true);
                Check("Deck: the player's own change with the same screens is kept, and one earlier copy of the set stays",
                    !warned && File.ReadAllText(driving) == tweak && File.ReadAllText(Path.Combine(gs, "driving.previous.ini")) == triple);
            }
            finally { try { Directory.Delete(guardDir, true); } catch { /* temp */ } }
            Check("Deck: a headset that shows up as a screen is recognised, an ordinary monitor is not",
                new[] { "Valve Index", "Pimax 8KX", "Oculus Rift CV1", "HP Reverb G2", "Windows Mixed Reality" }.All(DeckChecks.IsHeadset) && !new[] { "Q32G3WG3R3", "LEN D32q-20B", "DELL U2719D", "LG ULTRAGEAR", "Samsung Odyssey G7" }.Any(DeckChecks.IsHeadset));
            Displays.Screen Fake(string name, int x, int w = 2560, int hz = 144, bool attached = true) => new("\\\\.\\DISPLAY1", "id-" + name + x, name, attached, x == 0, x, 0, w, 1440, hz);
            Check("Deck: joined Surround or Eyefinity screens are recognised, separate screens are not",
                DeckChecks.IsSurround(new[] { Fake("NV Surround", 0, 7680) }) && DeckChecks.IsSurround(new[] { Fake("AMD Eyefinity", 0, 5760) }) && !DeckChecks.IsSurround(new[] { Fake("A", 0), Fake("B", 2560), Fake("C", -2560) }));
            var savedLayout = new List<DeckMonitor> { new() { Id = "id-A0", Name = "A", X = 0, W = 2560, H = 1440, Hz = 144, Primary = true }, new() { Id = "id-B2560", Name = "B", X = 2560, W = 2560, H = 1440, Hz = 144 } };
            var (drifted, absent) = DeckChecks.Drift(savedLayout, new List<Displays.Screen> { Fake("A", 0), Fake("B", 2560, 2560, 120) });
            var (steady, _) = DeckChecks.Drift(savedLayout, new List<Displays.Screen> { Fake("A", 0), Fake("B", 2560) });
            var (partial, gone) = DeckChecks.Drift(savedLayout, new List<Displays.Screen> { Fake("A", 0), Fake("B", 2560, 2560, 144, false) });
            var (_, notThere) = DeckChecks.Drift(savedLayout, new List<Displays.Screen> { Fake("A", 0) });
            Check("Deck: a changed refresh rate is noticed, a screen that is off on purpose is not, and a missing screen is named",
                drifted.SequenceEqual(new[] { "B" }) && steady.Count == 0 && partial.Count == 0 && notThere.SequenceEqual(new[] { "B" }));
            Check("Deck: buttons are only set up for an installed copy, and never for the wrong Windows user",
                DeckChecks.InstallProblem(@"C:\Users\someone\Downloads\Dialed\Dialed.exe", false).Contains("any program on this PC can change")
                && DeckChecks.InstallProblem(@"C:\Users\someone\Downloads\Dialed\Dialed.exe", true) == DeckChecks.InstallProblem(@"C:\Program Files\Dialed\Dialed.exe", false));
            DeckResults.Clear(); DeckResults.Write("vr-on", false, "no layout"); DeckResults.Write("vr-off", true, "");
            var written = DeckResults.ReadAll();
            Check("Deck: what each button did is recorded and read back", written.Count == 2 && !written["vr-on"].Ok && written["vr-on"].Message == "no layout" && written["vr-off"].Ok);
            DeckResults.Clear();
            var phoneSeen = DeckProfile.AllModels().Contains("VSD2/WiFi"); var phone = DeckProfile.All().FirstOrDefault(m => m.Id == "VSD2/WiFi");
            Check("Deck: the phone app's layout is read from Stream Deck itself (6 keys on the free layout), and it counts as a small deck",
                !phoneSeen || (phone != null && phone.Cols * phone.Rows >= 6 && DeckProfile.OrderFor(phone).Take(5).Contains("vr-start") == (phone.Cols * phone.Rows <= 8)), phone == null ? "no phone here" : $"{phone.Cols} x {phone.Rows}");
            Check("Deck: Start VR and Stop VR take the separate buttons they cover off the deck",
                DeckProfile.WithoutCovered(new[] { "vr-start", "vr-on", "steamvr-open", "headset-open", "vr-off", "iracing-vr" }).SequenceEqual(new[] { "vr-start", "vr-off", "iracing-vr" })
                && DeckProfile.WithoutCovered(new[] { "vr-on", "vr-off", "steamvr-open" }).Count == 3);
            Check("Deck: every button has a name and a place on a small deck",
                DeckActions.Verbs.All(v => DeckActions.Label(v) != v) && DeckProfile.OrderFor(DeckProfile.Models[1]).Take(5).Contains("vr-start") && !DeckProfile.OrderFor(DeckProfile.Models[0]).Take(5).Contains("vr-start"));
            var deckOut = Path.Combine(Path.GetTempPath(), "dialed-deck-selftest-" + Environment.ProcessId);
            try
            {
                var all = DeckActions.Verbs;
                var launchers = DeckProfile.WriteLaunchers(all, Path.Combine(deckOut, "buttons"));
                Check("Deck: one launcher file per button, each starting its task", all.All(v => File.ReadAllText(Path.Combine(launchers, v + ".bat")).Contains("schtasks /run /tn \"Dialed\\" + v + "\"")));
                foreach (var model in DeckProfile.Models)
                {
                    var (zipPath, dropped) = DeckProfile.Create(model.Id, all, launchers, "Pimax Play", deckOut);
                    using var zip = System.IO.Compression.ZipFile.OpenRead(zipPath);
                    string Read(string name) { using var r = new StreamReader(zip.GetEntry(name)!.Open()); return r.ReadToEnd(); }
                    var pkg = JsonDocument.Parse(Read("package.json")).RootElement;
                    var topName = zip.Entries.First(e => e.FullName.EndsWith(".sdProfile/manifest.json")).FullName;
                    var top = JsonDocument.Parse(Read(topName)).RootElement;
                    var pageId = top.GetProperty("Pages").GetProperty("Pages")[0].GetString()!.ToUpperInvariant();
                    var page = JsonDocument.Parse(Read(topName.Replace("manifest.json", "") + "Profiles/" + pageId + "/manifest.json")).RootElement;
                    var acts = page.GetProperty("Controllers")[0].GetProperty("Actions");
                    var keys = acts.EnumerateObject().Select(a => a.Name.Split(',').Select(int.Parse).ToArray()).ToList();
                    var wanted = DeckProfile.WithoutCovered(all); int expect = Math.Min(wanted.Count, model.Cols * model.Rows);
                    bool inside = keys.All(k => k[0] < model.Cols && k[1] < model.Rows), unique = keys.Select(k => k[0] + "," + k[1]).Distinct().Count() == keys.Count;
                    bool images = acts.EnumerateObject().All(a => zip.GetEntry(topName.Replace("manifest.json", "") + "Profiles/" + pageId + "/" + a.Value.GetProperty("States")[0].GetProperty("Image").GetString()) is { Length: > 100 });
                    bool paths = acts.EnumerateObject().All(a => a.Value.GetProperty("Settings").GetProperty("path").GetString()!.EndsWith(".bat") && a.Value.GetProperty("UUID").GetString() == "com.elgato.streamdeck.system.open");
                    Check($"Deck: a valid profile for {model.Label}", pkg.GetProperty("DeviceModel").GetString() == model.Id && top.GetProperty("Device").GetProperty("Model").GetString() == model.Id
                        && keys.Count == expect && dropped == wanted.Count - expect && inside && unique && images && paths, $"{keys.Count} keys, {dropped} dropped");
                }
            }
            finally { try { Directory.Delete(deckOut, true); } catch { /* temp */ } }

            var docs = Paths.IRacingDocs; var live = Path.Combine(docs, "rendererDX11Monitor.ini");
            if (IniService.IRacingRunning()) { Check("iRacing must be closed for this test", false); throw new InvalidOperationException("sim running"); }

            // ----- the app's rename: old-named backup folders are renamed, with their files -----
            var oldIr = Path.Combine(docs, Paths.OldBackupsFolderName);
            var oldLmu = Paths.LmuOverride == null ? null : Paths.OldBackupsFolderNames.Select(n => Path.Combine(Paths.LmuOverride, "UserData", n)).FirstOrDefault(Directory.Exists);
            bool hadOldIr = Directory.Exists(oldIr), hadOldLmu = oldLmu != null && Directory.Exists(oldLmu);
            SimService.MigrateBackupFolders();
            if (hadOldIr) Check("iRacing: old-named backup folder renamed with its files", !Directory.Exists(oldIr) && Directory.GetFiles(Paths.Backups, "*.ini").Length == 2, Paths.Backups);
            if (hadOldLmu) Check("LMU: old-named backup folder renamed with its files", !Directory.Exists(oldLmu!) && Directory.GetFiles(SimService.BackupsDir(SimService.Lmu)!).Length == 3, SimService.BackupsDir(SimService.Lmu) ?? "");

            // ----- iRacing -----
            var before = BackupService.List().Where(i => (string)i.GetType().GetProperty("sim")!.GetValue(i)! == "iracing").ToArray();
            Check("iRacing: lists the prepared backup", before.Length == 1, $"found {before.Length}");

            var (ok, msg, backup) = IniService.Write("rendererDX11Monitor.ini", "WRITTEN");
            Check("iRacing: write succeeds", ok, msg);
            Check("iRacing: write made a backup in the tuner folder", backup != null && File.Exists(backup) && Path.GetDirectoryName(backup) == Paths.Backups, backup ?? "");
            Check("iRacing: live file now has the new text", File.ReadAllText(live) == "WRITTEN");
            Check("iRacing: no temp file left behind", !File.Exists(live + ".tuner-tmp"));
            Check("iRacing: no loose backup left in the iRacing folder", Directory.GetFiles(docs, "*.ini").All(f => !Path.GetFileName(f).Contains(" 20")));

            var (rok, rmsg) = BackupService.Restore("iracing", "rendererDX11Monitor 2026-11-17 17-28-48.ini");
            Check("iRacing: restore succeeds", rok, rmsg);
            Check("iRacing: restore put the old text back", File.ReadAllText(live) == "OLD");
            Check("iRacing: restore backed up the file it replaced", BackupService.List().Any(i => i.ToString()!.Contains("before restore")), "");
            Check("iRacing: restore refuses a path trick", !BackupService.Restore("iracing", @"..\app.ini").ok);
            Paths.VrEnabled = false;   // VR is supported by default; with the switch off the OpenXR file must still be refused
            Check("iRacing: with VR switched off, restore refuses a VR file", !BackupService.Restore("iracing", "rendererDX11OpenXR 2026-11-17 17-28-48.ini").ok);
            Check("iRacing: with VR switched off, the VR file name is not valid", !IniService.IsValidName("rendererDX11OpenXR.ini"));
            Paths.VrEnabled = true;
            Check("iRacing: the OpenXR file name is valid, the OpenVR one never is", IniService.IsValidName("rendererDX11OpenXR.ini") && !IniService.IsValidName("rendererDX11OpenVR.ini"));

            var loose = BackupService.ScanLoose();
            Check("iRacing: finds the 2 loose monitor backups only", loose.Length == 2, $"found {loose.Length}");
            var names = loose.Select(l => (string)l.GetType().GetProperty("file")!.GetValue(l)!).ToList();
            names.Add(@"..\app.ini"); names.Add("app.ini.bak"); names.Add("rendererDX11OpenXR.ini.backup-2026");
            var (moved, failed) = BackupService.MoveLoose(names);
            Check("iRacing: moves the 2 loose backups", moved == 2, $"moved {moved}");
            Check("iRacing: refuses a path trick, a non-renderer file and a VR backup", failed == 3, $"failed {failed}");
            Check("iRacing: moved files are in the subfolder", Directory.Exists(Path.Combine(Paths.Backups, BackupService.MovedFolder)) &&
                Directory.GetFiles(Path.Combine(Paths.Backups, BackupService.MovedFolder)).Length == 2);
            Check("iRacing: untouched files stayed put", File.Exists(Path.Combine(docs, "app.ini.bak")) && File.Exists(Path.Combine(docs, "rendererDX11OpenXR.ini.backup-2026")));

            // ----- Le Mans Ultimate -----
            if (Paths.LmuOverride != null)
            {
                // LMU in VR is on for everyone (since 1.3.0). The checks up to the VR block run with it switched off, as 1.2.0 shipped,
                // so they prove the VR file stays refused whenever it is off; the VR block switches it back on.
                var lmuVrDefault = Paths.LmuVrEnabled;
                Paths.LmuVrEnabled = false;
                var lmu = SimService.Lmu; var root = Paths.LmuOverride;
                var vid = Path.Combine(root, @"UserData\Config_DX11.ini"); var gfx = Path.Combine(root, @"UserData\player\Settings.JSON");
                var bdir = SimService.BackupsDir(lmu)!;
                var d = SimService.Describe().First(x => (string)x.GetType().GetProperty("id")!.GetValue(x)! == "lmu");
                Check("LMU: found, with both files", (bool)d.GetType().GetProperty("found")!.GetValue(d)!);
                Check("LMU: backups folder sits inside UserData", bdir == Path.Combine(root, @"UserData\" + Paths.BackupsFolderName), bdir);
                var lmuBefore = BackupService.List().Where(i => (string)i.GetType().GetProperty("sim")!.GetValue(i)! == "lmu").ToArray();
                Check("LMU: lists its 2 backups and ignores the VR one", lmuBefore.Length == 2, $"found {lmuBefore.Length}");
                var read = SimService.ReadAll(lmu);
                Check("LMU: reads both files", read.Length == 2 && File.ReadAllText(vid) == "V1" && File.ReadAllText(gfx) == "J1");

                var w = SimService.WriteSet(lmu, new[] { (lmu.Files[0], "V2"), (lmu.Files[1], "J2") });
                Check("LMU: writes both files", w.ok && File.ReadAllText(vid) == "V2" && File.ReadAllText(gfx) == "J2", w.message);
                Check("LMU: made a backup of each", Directory.GetFiles(bdir, "Config_DX11 2026-*.ini").Length >= 2 && Directory.GetFiles(bdir, "Settings 2026-*.JSON").Length >= 2);
                Check("LMU: no temp files left behind", !File.Exists(vid + ".tuner-tmp") && !File.Exists(gfx + ".tuner-tmp"));

                // second file cannot be written: the first must be put back
                File.SetAttributes(gfx, FileAttributes.ReadOnly);
                var w2 = SimService.WriteSet(lmu, new[] { (lmu.Files[0], "V3"), (lmu.Files[1], "J3") });
                File.SetAttributes(gfx, FileAttributes.Normal);
                Check("LMU: a failed second write is reported", !w2.ok, w2.message);
                Check("LMU: ...and the first file is rolled back", File.ReadAllText(vid) == "V2" && File.ReadAllText(gfx) == "J2", $"video={File.ReadAllText(vid)} graphics={File.ReadAllText(gfx)}");

                var rr = BackupService.Restore("lmu", "Settings 2026-11-17 17-28-48.JSON");
                Check("LMU: restore succeeds", rr.ok && File.ReadAllText(gfx) == "JOLD", rr.message);
                Check("LMU: restore backed up the file it replaced", Directory.GetFiles(bdir, "Settings * before restore.JSON").Length == 1);
                Check("LMU: restore refuses the VR backup", !BackupService.Restore("lmu", "Config_DX11_VR 2026-11-17 17-28-48.ini").ok);
                Check("LMU: restore refuses a path trick", !BackupService.Restore("lmu", @"..\player\Settings.JSON").ok);
                Check("LMU: the app never lists or touches the VR config", !SimService.TargetValid(lmu, "Config_DX11_VR.ini"));

                // ----- LMU in VR: the VR video file is read, written, listed and restored only while LMU in VR is on -----
                Check("LMU VR: on by default", lmuVrDefault);
                var vrIni = Path.Combine(root, @"UserData\Config_DX11_VR.ini");
                int LmuListed() => BackupService.List().Count(i => (string)i.GetType().GetProperty("sim")!.GetValue(i)! == "lmu");
                var offCount = LmuListed();
                Check("LMU VR: switched off, LMU is read with its monitor video file even when VR is asked for", !JsonSerializer.Serialize(SimService.ReadAll(lmu, true)).Contains("Config_DX11_VR"));
                Paths.LmuVrEnabled = true;
                try
                {
                    Check("LMU VR: switched on, the VR file is valid and its backup is listed", SimService.TargetValid(lmu, "Config_DX11_VR.ini") && LmuListed() == offCount + 1, $"{offCount} -> {LmuListed()}");
                    var readVr = JsonSerializer.Serialize(SimService.ReadAll(lmu, true));
                    var vrText = File.ReadAllText(vrIni);
                    Check("LMU VR: in VR, the video file read is Config_DX11_VR.ini, and the monitor read is unchanged",
                        readVr.Contains("\"name\":\"Config_DX11_VR.ini\"") && readVr.Contains(JsonSerializer.Serialize(vrText)) && !JsonSerializer.Serialize(SimService.ReadAll(lmu)).Contains("Config_DX11_VR"));
                    var monText = File.ReadAllText(vid);
                    var vw = SimService.WriteSet(lmu, new[] { (SimService.FilesFor(lmu, true)[0], "VR-WRITTEN") });
                    Check("LMU VR: a VR write changes only the VR file, with a backup of it", vw.ok && File.ReadAllText(vrIni) == "VR-WRITTEN" && File.ReadAllText(vid) == monText
                        && vw.backup != null && Path.GetFileName(vw.backup).StartsWith("Config_DX11_VR ") && File.ReadAllText(vw.backup) == vrText, vw.message);
                    var vrBak = Path.Combine(bdir, "Config_DX11_VR 2026-11-17 17-28-48.ini");
                    var vrr = BackupService.Restore("lmu", "Config_DX11_VR 2026-11-17 17-28-48.ini");
                    Check("LMU VR: a VR backup restores onto the VR file", vrr.ok && File.Exists(vrBak) && File.ReadAllText(vrIni) == File.ReadAllText(vrBak) && File.ReadAllText(vid) == monText, vrr.message);
                }
                finally { Paths.LmuVrEnabled = false; }
                Check("LMU VR: switched off again, the VR file is refused", !SimService.TargetValid(lmu, "Config_DX11_VR.ini") && !BackupService.Restore("lmu", "Config_DX11_VR 2026-11-17 17-28-48.ini").ok);
                Paths.LmuVrEnabled = lmuVrDefault;   // back to how the app runs, for the checks after this
            }

            // ----- LMU in VR: the monitor and VR graphics sets, on a throwaway Settings.JSON -----
            var setsRoot = Path.Combine(Path.GetTempPath(), "dialed-lmu-sets-" + Environment.ProcessId);
            try
            {
                var ud = Path.Combine(setsRoot, "UserData"); var sj = Path.Combine(ud, @"player\Settings.JSON"); var bk = Path.Combine(ud, "Dialed Backups");
                var sd = Path.Combine(setsRoot, "sets"); var logDir = Path.Combine(ud, "Log");
                Directory.CreateDirectory(Path.GetDirectoryName(sj)!); Directory.CreateDirectory(logDir);
                // a byte order mark, Windows line endings, an accented name and braces inside strings, a "Shadows" outside the block, and settings that are not in a set
                string Json(int shadows, int tex, string ssao) => "{\r\n  \"DRIVER\": {\r\n    \"Player Name\": \"Gr\u00e9goire {x} \\\"q\\\"\"\r\n  },\r\n  \"Graphic Options\": {\r\n" +
                    "    \"HUD file\": \"a } b { c\",\r\n    \"Max Framerate\": 0.0,\r\n    \"Max Framerate#\": \"0 to disable\",\r\n    \"Screen Space Ambient Occlusion\": " + ssao + ",\r\n" +
                    "    \"Seat Pitch\": 1.5,\r\n    \"Shadows\": " + shadows + ",\r\n    \"Shadows#\": \"Shadow detail: 0=Off 1=Low\",\r\n    \"Texture Detail\": " + tex + "\r\n  },\r\n" +
                    "  \"Sound Options\": {\r\n    \"Shadows\": 99\r\n  }\r\n}\r\n";
                byte[] Bytes(string json) => new byte[] { 0xEF, 0xBB, 0xBF }.Concat(System.Text.Encoding.UTF8.GetBytes(json)).ToArray();
                void Live(string json) => File.WriteAllBytes(sj, Bytes(json));
                bool LiveIs(string json) => File.ReadAllBytes(sj).AsSpan().SequenceEqual(Bytes(json));
                void Ran(string args) { foreach (var t in Directory.GetFiles(logDir)) File.Delete(t); File.WriteAllText(Path.Combine(logDir, "trace_2026_12_20_19_30_30-65.txt"), "TraceLog v1\r\n   0.73s TraceLog.cpp  214: Command line: " + args + "\r\n"); }
                string? Set(string mode, string key) => LmuSets.LoadSet(sd, mode) is { } v && v.TryGetValue(key, out var x) ? x : null;

                Live(Json(3, 2, "true")); Ran("\"\"");
                var vals = LmuSets.Read(File.ReadAllText(sj, System.Text.Encoding.Latin1));
                Check("LMU sets: reads only the set's settings from the Graphic Options block, each value as written",
                    vals.Count == 4 && vals["Shadows"] == "3" && vals["Texture Detail"] == "2" && vals["Screen Space Ambient Occlusion"] == "true" && vals["Max Framerate"] == "0.0", string.Join(", ", vals.Select(kv => kv.Key + "=" + kv.Value)));
                Check("LMU sets: LMU's last start is read from its trace (+XR and +VR are VR)", LmuSets.LastRunMode(ud) == LmuSets.Monitor && LmuSets.LastRunMode(Path.Combine(setsRoot, "nowhere")) == null);
                Ran("\"+XR\""); File.WriteAllText(Path.Combine(logDir, "trace.txt"), "TraceLog v1\r\n   0.73s TraceLog.cpp  214: Command line: \"\"\r\n");
                Check("LMU sets: trace.txt, the newest session, counts too", LmuSets.LastRunMode(ud) == LmuSets.Monitor);
                Ran("\"\"");

                var s0 = LmuSets.Switch(LmuSets.Vr, sj, ud, bk, sd);
                Check("LMU sets: nothing is swapped until the player says which graphics are in LMU", !s0.Ok && LmuSets.InPlace(sd) == null && LiveIs(Json(3, 2, "true")) && !Directory.Exists(bk), s0.Message);
                var c0 = LmuSets.Claim(LmuSets.Monitor, sj, sd);
                Check("LMU sets: saying they are the monitor graphics saves them as the monitor set and changes no file", c0.Ok && LmuSets.InPlace(sd) == LmuSets.Monitor && Set(LmuSets.Monitor, "Shadows") == "3" && LmuSets.LoadSet(sd, LmuSets.Vr) == null && LiveIs(Json(3, 2, "true")), c0.Message);
                var s1 = LmuSets.Switch(LmuSets.Vr, sj, ud, bk, sd);
                Check("LMU sets: the first switch to VR starts the VR set as a copy of the current graphics and leaves the file as it was",
                    s1.Ok && s1.Seeded && LmuSets.InPlace(sd) == LmuSets.Vr && LiveIs(Json(3, 2, "true")) && Set(LmuSets.Monitor, "Shadows") == "3" && Set(LmuSets.Vr, "Shadows") == "3"
                    && s1.Backup != null && File.Exists(s1.Backup) && Path.GetDirectoryName(s1.Backup) == bk, s1.Message);

                Live(Json(1, 2, "true")); Ran("\"+XR\"");   // shadows lowered in LMU's menu while in VR
                var s2 = LmuSets.Switch(LmuSets.Monitor, sj, ud, bk, sd);
                Check("LMU sets: switching back keeps the change made in VR in the VR set, and puts the monitor set back byte for byte",
                    s2.Ok && s2.SavedBack && Set(LmuSets.Vr, "Shadows") == "1" && LiveIs(Json(3, 2, "true")) && LmuSets.InPlace(sd) == LmuSets.Monitor, s2.Message);

                Live(Json(3, 0, "true")); Ran("\"+VR\"");   // LMU started in VR from Steam while the monitor set was in, and textures lowered there
                var s3 = LmuSets.Switch(LmuSets.Vr, sj, ud, bk, sd);
                Check("LMU sets: after a start in the other mode nothing is saved back, so the monitor set is safe",
                    s3.Ok && !s3.SavedBack && Set(LmuSets.Monitor, "Texture Detail") == "2" && LiveIs(Json(1, 2, "true")) && File.Exists(Path.Combine(bk, Path.GetFileName(s3.Backup ?? "x"))), s3.Message);

                Live(Json(0, 2, "false")); LmuSets.Follow(sj, sd);   // Dialed applied a VR round
                Check("LMU sets: Dialed's own change follows into the set that is in LMU, and only that one",
                    Set(LmuSets.Vr, "Shadows") == "0" && Set(LmuSets.Vr, "Screen Space Ambient Occlusion") == "false" && Set(LmuSets.Monitor, "Shadows") == "3");
                Check("LMU sets: with the VR set in, a VR change is allowed and a monitor change is refused", LmuSets.Guard(true, sd) == null && LmuSets.Guard(false, sd) != null);
                string StatusOf() => JsonSerializer.Serialize(LmuSets.Status(sj, ud, sd));
                Check("LMU sets: a session from before the last swap does not count as run since", StatusOf().Contains("\"ranSinceSwitch\":false"), StatusOf());
                System.Threading.Thread.Sleep(1100); Ran("\"+XR\"");
                Check("LMU sets: a session after the last swap does", StatusOf().Contains("\"ranSinceSwitch\":true") && StatusOf().Contains("\"lastRun\":\"vr\""), StatusOf());
                var s4 = LmuSets.Switch(LmuSets.Vr, sj, ud, bk, sd);
                Check("LMU sets: switching to the set already in changes nothing", s4.Ok && LiveIs(Json(0, 2, "false")), s4.Message);
                Live(Json(2, 1, "true"));   // another tool put the monitor graphics in behind Dialed's back
                var c1 = LmuSets.Claim(LmuSets.Monitor, sj, sd);
                Check("LMU sets: correcting Dialed's record keeps the VR set and saves these as the monitor set, with the old one kept",
                    c1.Ok && LmuSets.InPlace(sd) == LmuSets.Monitor && Set(LmuSets.Monitor, "Shadows") == "2" && Set(LmuSets.Vr, "Shadows") == "0" && File.Exists(Path.Combine(sd, "monitor.previous.json")), c1.Message);

                File.WriteAllText(Path.Combine(sd, "vr.json"), "{\"Saved\":\"x\",\"Values\":{\"Shadows\":\"1, \\\"Seat Pitch\\\": {\"}}");
                var s5 = LmuSets.Switch(LmuSets.Vr, sj, ud, bk, sd);
                Check("LMU sets: a damaged saved set is refused and the file is left alone", !s5.Ok && LiveIs(Json(2, 1, "true")) && LmuSets.InPlace(sd) == LmuSets.Monitor, s5.Message);
                var threw = false;
                try { LmuSets.Write(Json(0, 2, "false"), new Dictionary<string, string> { ["Shadows"] = "1 }" }); } catch (InvalidDataException) { threw = true; }
                Check("LMU sets: only plain setting values can be written", threw);
                File.WriteAllText(sj, "{ \"DRIVER\": { \"Player Name\": \"x\" } }");
                var s6 = LmuSets.Switch(LmuSets.Monitor, sj, ud, bk, sd);
                Check("LMU sets: a Settings.JSON without Graphic Options is refused and left alone", !s6.Ok && File.ReadAllText(sj) == "{ \"DRIVER\": { \"Player Name\": \"x\" } }", s6.Message);

                // the Pimax runtime log: only this game's lines, inside the capture's seconds
                var pdir = Path.Combine(setsRoot, "pimax"); Directory.CreateDirectory(pdir);
                var t0 = new DateTime(2026, 12, 20, 17, 30, 0);
                string L(double sec, int pid, string a) => "[" + t0.AddSeconds(sec).ToString("yy-MM-dd HH\\:mm\\:ss.fff", System.Globalization.CultureInfo.InvariantCulture) + "][23020][info][PSRV] " + pid +
                    " Normal rendering fps:(a:" + a + ",c:72.0) Missed:(a:0,c:0,bl:0) Stale:(a:0) Discard:(a:0) GPU: 50% CPU: 60%";
                var plog = Path.Combine(pdir, "pvr_srv_log_26-12-20-17-29-00.txt");
                File.WriteAllLines(plog, new[] { L(-5, 4242, "30.0"), L(1, 4242, "36.0"), L(2, 999, "90.0"), L(3, 4242, "35.5"), "[26-12-20 17:30:04.000][1][info][PSRV] Performance body p1:20", L(70, 4242, "20.0") });
                File.SetLastWriteTime(plog, t0.AddSeconds(100));
                var got = JsonSerializer.Serialize(HeadsetLog.Pimax(4242, t0, t0.AddSeconds(60), pdir));
                Check("Headset: the Pimax log gives this game's lines inside the capture only", got.Contains("a:36.0") && got.Contains("a:35.5") && !got.Contains("a:30.0") && !got.Contains("a:90.0") && !got.Contains("a:20.0") && !got.Contains("Performance body"), got);
                Check("Headset: no Pimax log, or no lines for the game, gives nothing", HeadsetLog.Pimax(4242, t0, t0.AddSeconds(60), Path.Combine(setsRoot, "none")) == null && HeadsetLog.Pimax(1, t0, t0.AddSeconds(60), pdir) == null
                    && HeadsetLog.Pimax(4242, t0.AddSeconds(200), t0.AddSeconds(260), pdir) == null);
            }
            catch (Exception ex) { Check("LMU sets: the test itself ran", false, ex.ToString()); }
            finally { try { Directory.Delete(setsRoot, true); } catch { /* temp */ } }

            // ----- Start LMU in VR waits for Pimax Home (20 Dec: Pimax closed LMU when Home came up after it) -----
            var pt = new DateTime(2026, 12, 20, 21, 0, 23);   // Pimax Play opened at 21:00:23, Home appeared at 21:01:00
            Check("Pimax wait: no Pimax running, start now", PimaxStartup.Wait(pt, null, null) == TimeSpan.Zero);
            Check("Pimax wait: Pimax Play opened 9 s ago and no Home yet, keep waiting (20 Dec's failed launch)", PimaxStartup.Wait(pt.AddSeconds(9), pt, null) == TimeSpan.FromSeconds(66));
            Check("Pimax wait: Home up for 5 s, wait 6 s more", PimaxStartup.Wait(pt.AddSeconds(42), pt, pt.AddSeconds(37)) == TimeSpan.FromSeconds(6));
            Check("Pimax wait: Home up for a while, start now", PimaxStartup.Wait(pt.AddSeconds(60), pt, pt.AddSeconds(37)) == TimeSpan.Zero);
            Check("Pimax wait: Pimax open 80 s with no Home (Home turned off), start now", PimaxStartup.Wait(pt.AddSeconds(80), pt, null) == TimeSpan.Zero);
            // ----- the game's window: covered or minimised (LMU in VR hardly updates it then, 20 Dec 22:41) -----
            Check("Game window: a window exactly over the game covers all of it", GameWindow.Covered(new Rectangle(0, 0, 1920, 1080), new Rectangle(0, 0, 1920, 1080)) == 1);
            Check("Game window: Dialed over half of it covers half", Math.Abs(GameWindow.Covered(new Rectangle(0, 0, 1000, 1000), new Rectangle(500, 0, 1400, 1000)) - 0.5) < 1e-9);
            Check("Game window: a window on another screen covers none", GameWindow.Covered(new Rectangle(0, 0, 2560, 1440), new Rectangle(2560, 0, 1920, 1080)) == 0
                && GameWindow.Covered(Rectangle.Empty, new Rectangle(0, 0, 100, 100)) == 0);
            var tally = new GameWindow.Tally();
            using (var me = Process.GetCurrentProcess()) for (int k = 0; k < 3; k++) tally.Sample(me);
            Check("Game window: reading a real window works, and nothing is reported when it was never hidden", tally.Seconds == 3 && (tally.HiddenSeconds == 0) == (tally.Result() == null),
                "hidden " + tally.HiddenSeconds + " of " + tally.Seconds + (tally.Reason != null ? ", " + tally.Reason : ""));
            var pn = PimaxStartup.Now();
            Check("Pimax wait: reading this PC's Pimax processes works", true, "Pimax Play " + (pn.pimax?.ToString("HH:mm:ss") ?? "not running") + ", Pimax Home " + (pn.home?.ToString("HH:mm:ss") ?? "not running"));

            // ----- Automobilista 2 (--sim-ams2=<throwaway folder holding graphicsconfigdx11.xml and the VR xml files>) -----
            if (Paths.SimOverrides.TryGetValue("ams2", out var aroot))
            {
                var ams2 = SimService.Ams2;
                var xml = Path.Combine(aroot, "graphicsconfigdx11.xml");
                var d = SimService.Describe().First(x => (string)x.GetType().GetProperty("id")!.GetValue(x)! == "ams2");
                Check("AMS2: found", (bool)d.GetType().GetProperty("found")!.GetValue(d)! && !(bool)d.GetType().GetProperty("comingSoon")!.GetValue(d)!);
                var bdir = SimService.BackupsDir(ams2)!;
                Check("AMS2: backups folder sits next to the xml", bdir == Path.Combine(aroot, Paths.BackupsFolderName), bdir);
                Check("AMS2: both exe names are watched", ams2.ProcessNames.SequenceEqual(new[] { "AMS2", "AMS2AVX" }));
                var original = File.ReadAllBytes(xml);
                var read = SimService.ReadAll(ams2);
                Check("AMS2: reads the file", read.Length == 1 && File.ReadAllBytes(xml).SequenceEqual(original));
                var w = SimService.Write(ams2, ams2.Files[0], "<changed/>");
                Check("AMS2: write succeeds with a backup", w.ok && File.ReadAllText(xml) == "<changed/>" && w.backup != null && File.ReadAllBytes(w.backup).SequenceEqual(original), w.message);
                Check("AMS2: no temp file left", !File.Exists(xml + ".tuner-tmp"));
                var listed = BackupService.List().Where(i => (string)i.GetType().GetProperty("sim")!.GetValue(i)! == "ams2").ToArray();
                Check("AMS2: lists its backup (xml extension)", listed.Length == 1, $"found {listed.Length}");
                var rr = BackupService.Restore("ams2", Path.GetFileName(w.backup!));
                Check("AMS2: restore puts the original bytes back", rr.ok && File.ReadAllBytes(xml).SequenceEqual(original), rr.message);
                Check("AMS2: restore refuses a path trick", !BackupService.Restore("ams2", @"..\graphicsconfigdx11.xml").ok);
                Check("AMS2: the app never touches a VR file", !SimService.TargetValid(ams2, "graphicsconfigopenvrdx11.xml") && !SimService.TargetValid(ams2, "oculussettings.xml"));
                if (Paths.SimOverrides.TryGetValue("acc", out var croot)) // --sim-acc=<throwaway folder holding Config\menuSettings.json>
                {
                    var acc = SimService.Acc; var json = Path.Combine(croot, @"Config\menuSettings.json");
                    var cd = SimService.Describe().First(x => (string)x.GetType().GetProperty("id")!.GetValue(x)! == "acc");
                    Check("ACC: found and switched on", (bool)cd.GetType().GetProperty("found")!.GetValue(cd)! && !(bool)cd.GetType().GetProperty("comingSoon")!.GetValue(cd)!);
                    var cb = SimService.BackupsDir(acc)!;
                    Check("ACC: backups folder sits in the ACC documents folder, not in Config", cb == Path.Combine(croot, Paths.BackupsFolderName), cb);
                    var corig = File.ReadAllBytes(json);
                    Check("ACC: reads the file unchanged", SimService.ReadAll(acc).Length == 1 && File.ReadAllBytes(json).SequenceEqual(corig));
                    var cw = SimService.Write(acc, acc.Files[0], "{}");
                    Check("ACC: write succeeds with a byte-exact backup", cw.ok && File.ReadAllText(json) == "{}" && cw.backup != null && File.ReadAllBytes(cw.backup).SequenceEqual(corig), cw.message);
                    Check("ACC: lists its backup (.json)", BackupService.List().Count(i => (string)i.GetType().GetProperty("sim")!.GetValue(i)! == "acc") == 1);
                    var crr = BackupService.Restore("acc", Path.GetFileName(cw.backup!));
                    Check("ACC: restore puts the original bytes back", crr.ok && File.ReadAllBytes(json).SequenceEqual(corig), crr.message);
                    Check("ACC: restore refuses a path trick", !BackupService.Restore("acc", @"..\Config\menuSettings.json").ok);
                }
                if (Paths.SimOverrides.TryGetValue("ac", out var acroot2)) // --sim-ac=<throwaway folder holding cfg\video.ini and the VR ini files>
                {
                    var ac = SimService.Ac; var vini = Path.Combine(acroot2, @"cfg\video.ini");
                    var ad = SimService.Describe().First(x => (string)x.GetType().GetProperty("id")!.GetValue(x)! == "ac");
                    Check("AC: found and switched on", (bool)ad.GetType().GetProperty("found")!.GetValue(ad)! && !(bool)ad.GetType().GetProperty("comingSoon")!.GetValue(ad)!);
                    var ab = SimService.BackupsDir(ac)!;
                    Check("AC: backups folder sits in the AC documents folder, not in cfg", ab == Path.Combine(acroot2, Paths.BackupsFolderName), ab);
                    Check("AC: both exe names are watched", ac.ProcessNames.SequenceEqual(new[] { "acs", "acs_x86" }));
                    Check("AC: Content Manager is a companion (closed with the game, and blocks writes while open)", ac.CompanionNames.SequenceEqual(new[] { "Content Manager" }) && SimService.Ams2.CompanionNames.Length == 0);
                    var aorig = File.ReadAllBytes(vini);
                    Check("AC: reads the file unchanged", SimService.ReadAll(ac).Length == ac.Files.Length && File.ReadAllBytes(vini).SequenceEqual(aorig));
                    // --- Custom Shaders Patch: defaults in the game folder, overrides in Documents (created when the first change is saved) ---
                    var cspUser = ac.Files.First(x => x.Id == "csp_lighting_fx"); var cspDef = ac.Files.First(x => x.Id == "cspdef_lighting_fx");
                    var cspUserPath = Path.Combine(acroot2, @"cfg\extension\lighting_fx.ini");
                    var cspRead = SimService.ReadAll(ac).Select(x => (dynamic)x).ToArray();
                    var cdr = cspRead.First(x => x.fileId == "cspdef_lighting_fx"); var cur = cspRead.First(x => x.fileId == "csp_lighting_fx");
                    Check("AC CSP: the default file in the game folder is read", !(bool)cdr.missing && ((string)cdr.text).Contains("CARS_WITH_LIGHTS=10") && (bool)cdr.isDefault && (bool)cdr.optional);
                    Check("AC CSP: a user file that does not exist yet is optional, not an error", (bool)cur.missing && (bool)cur.optional && !(bool)cur.isDefault);
                    Check("AC CSP: the sim still counts as found without CSP override files", (bool)ad.GetType().GetProperty("found")!.GetValue(ad)!);
                    Check("AC CSP: Describe knows CSP is installed", (bool)ad.GetType().GetProperty("csp")!.GetValue(ad)!);
                    Check("AC CSP: a default file is never written", !SimService.Write(ac, cspDef, "x").ok && File.ReadAllText(SimService.FilePath(ac, cspDef)!).Contains("CARS_WITH_LIGHTS=10"));
                    var cw1 = SimService.Write(ac, cspUser, "[PERFORMANCE]\r\nCARS_WITH_LIGHTS=20\r\n");
                    Check("AC CSP: the first change creates the user file", cw1.ok && File.ReadAllText(cspUserPath) == "[PERFORMANCE]\r\nCARS_WITH_LIGHTS=20\r\n", cw1.message);
                    Check("AC CSP: the backup of a file that did not exist is empty", cw1.backup != null && new FileInfo(cw1.backup).Length == 0);
                    var cw2 = SimService.Write(ac, cspUser, "[PERFORMANCE]\r\nCARS_WITH_LIGHTS=15\r\n");
                    Check("AC CSP: a second change backs up the first", cw2.ok && cw2.backup != null && File.ReadAllText(cw2.backup) == "[PERFORMANCE]\r\nCARS_WITH_LIGHTS=20\r\n");
                    var cpl = BackupService.List().Where(i => (string)i.GetType().GetProperty("sim")!.GetValue(i)! == "ac" && ((string)i.GetType().GetProperty("target")!.GetValue(i)!) == "lighting_fx.ini").ToArray();
                    Check("AC CSP: both CSP backups are listed against lighting_fx.ini", cpl.Length == 2, $"found {cpl.Length}");
                    var crr1 = BackupService.Restore("ac", Path.GetFileName(cw1.backup!));
                    Check("AC CSP: restoring the empty backup puts the file back to nothing changed", crr1.ok && new FileInfo(cspUserPath).Length == 0, crr1.message);
                    Check("AC CSP: the rest of the folder is untouched (video.ini still the original)", File.ReadAllBytes(vini).SequenceEqual(aorig));
                    var aw = SimService.Write(ac, ac.Files[0], "[VIDEO]\r\nAASAMPLES=2\r\n");
                    Check("AC: write succeeds with a byte-exact backup", aw.ok && File.ReadAllText(vini) == "[VIDEO]\r\nAASAMPLES=2\r\n" && aw.backup != null && File.ReadAllBytes(aw.backup).SequenceEqual(aorig), aw.message);
                    Check("AC: lists its backup (.ini)", BackupService.List().Count(i => (string)i.GetType().GetProperty("sim")!.GetValue(i)! == "ac" && (string)i.GetType().GetProperty("target")!.GetValue(i)! == "video.ini") == 1);
                    var arr = BackupService.Restore("ac", Path.GetFileName(aw.backup!));
                    Check("AC: restore puts the original bytes back", arr.ok && File.ReadAllBytes(vini).SequenceEqual(aorig), arr.message);
                    Check("AC: restore refuses a path trick", !BackupService.Restore("ac", @"..\cfg\video.ini").ok);
                    Check("AC: the app never touches a VR file", !SimService.TargetValid(ac, "openvr.ini") && !SimService.TargetValid(ac, "oculus.ini"));
                }
                if (Paths.SimOverrides.TryGetValue("beamng", out var broot)) // --sim-beamng=<throwaway folder holding BeamNG.drive\current\settings\settings.json>
                {
                    var bng = SimService.BeamNg; var bjson = Path.Combine(broot, @"BeamNG.drive\current\settings\settings.json");
                    var bd = SimService.Describe().First(x => (string)x.GetType().GetProperty("id")!.GetValue(x)! == "beamng");
                    Check("BeamNG: found and switched on", (bool)bd.GetType().GetProperty("found")!.GetValue(bd)! && !(bool)bd.GetType().GetProperty("comingSoon")!.GetValue(bd)!);
                    var bb = SimService.BackupsDir(bng)!;
                    Check("BeamNG: backups sit outside the game's user folder", bb == Path.Combine(broot, Paths.BackupsFolderName), bb);
                    var borig = File.ReadAllBytes(bjson);
                    var bw = SimService.Write(bng, bng.Files[0], "{}");
                    Check("BeamNG: write succeeds with a byte-exact backup", bw.ok && bw.backup != null && File.ReadAllBytes(bw.backup).SequenceEqual(borig), bw.message);
                    var brr = BackupService.Restore("beamng", Path.GetFileName(bw.backup!));
                    Check("BeamNG: restore puts the original bytes back", brr.ok && File.ReadAllBytes(bjson).SequenceEqual(borig), brr.message);
                }
                if (Paths.SimOverrides.TryGetValue("rf2", out var froot)) // --sim-rf2=<throwaway folder holding UserData\Config_DX11.ini and UserData\player\player.JSON>
                {
                    var rf = SimService.Rf2; var fini = Path.Combine(froot, @"UserData\Config_DX11.ini"); var fjson = Path.Combine(froot, @"UserData\player\player.JSON");
                    var fd = SimService.Describe().First(x => (string)x.GetType().GetProperty("id")!.GetValue(x)! == "rf2");
                    Check("rF2: found and switched on", (bool)fd.GetType().GetProperty("found")!.GetValue(fd)! && !(bool)fd.GetType().GetProperty("comingSoon")!.GetValue(fd)!);
                    byte[] iorig = File.ReadAllBytes(fini), jorig = File.ReadAllBytes(fjson);
                    var fw = SimService.WriteSet(rf, new[] { (rf.Files[0], "I2"), (rf.Files[1], "J2") });
                    Check("rF2: writes both files", fw.ok && File.ReadAllText(fini) == "I2" && File.ReadAllText(fjson) == "J2", fw.message);
                    var fbdir = SimService.BackupsDir(rf)!;
                    var fbi = Directory.GetFiles(fbdir, "Config_DX11 *.ini").FirstOrDefault(); var fbj = Directory.GetFiles(fbdir, "player *.JSON").FirstOrDefault();
                    Check("rF2: byte-exact backups of both inside UserData", fbi != null && fbj != null && fbdir == Path.Combine(froot, @"UserData\" + Paths.BackupsFolderName)
                        && File.ReadAllBytes(fbi).SequenceEqual(iorig) && File.ReadAllBytes(fbj).SequenceEqual(jorig), fbdir);
                    var fr = BackupService.Restore("rf2", Path.GetFileName(fbj ?? ""));
                    Check("rF2: restore puts the original bytes back", fr.ok && File.ReadAllBytes(fjson).SequenceEqual(jorig), fr.message);
                }
                if (Paths.SimOverrides.TryGetValue("pmr", out var proot)) // --sim-pmr=<throwaway folder holding savegame1\settings.xml>
                {
                    var pm = SimService.Pmr; var px = Path.Combine(proot, @"savegame1\settings.xml");
                    var pd = SimService.Describe().First(x => (string)x.GetType().GetProperty("id")!.GetValue(x)! == "pmr");
                    Check("PMR: found and switched on", (bool)pd.GetType().GetProperty("found")!.GetValue(pd)! && !(bool)pd.GetType().GetProperty("comingSoon")!.GetValue(pd)!);
                    Check("PMR: watches the game and the launcher", pm.ProcessNames.SequenceEqual(new[] { "ProjectMotorRacingGame", "ProjectMotorRacing" }));
                    var porig = File.ReadAllBytes(px);
                    var pw = SimService.Write(pm, pm.Files[0], "<x/>");
                    Check("PMR: write succeeds with a byte-exact backup", pw.ok && pw.backup != null && File.ReadAllBytes(pw.backup).SequenceEqual(porig) && Path.GetDirectoryName(pw.backup) == Path.Combine(proot, Paths.BackupsFolderName), pw.message);
                    var prr = BackupService.Restore("pmr", Path.GetFileName(pw.backup!));
                    Check("PMR: restore puts the original bytes back", prr.ok && File.ReadAllBytes(px).SequenceEqual(porig), prr.message);
                }
                if (Paths.SimOverrides.TryGetValue("raceroom", out var rrroot)) // --sim-raceroom=<throwaway folder holding UserData\graphics_options.xml>
                {
                    var rrSim = SimService.RaceRoom; var rx = Path.Combine(rrroot, @"UserData\graphics_options.xml");
                    var rd = SimService.Describe().First(x => (string)x.GetType().GetProperty("id")!.GetValue(x)! == "raceroom");
                    Check("RaceRoom: found and switched on", (bool)rd.GetType().GetProperty("found")!.GetValue(rd)! && !(bool)rd.GetType().GetProperty("comingSoon")!.GetValue(rd)!);
                    var rorig = File.ReadAllBytes(rx);
                    var rw = SimService.Write(rrSim, rrSim.Files[0], "<x/>");
                    Check("RaceRoom: write succeeds with a byte-exact backup outside UserData", rw.ok && rw.backup != null && File.ReadAllBytes(rw.backup).SequenceEqual(rorig) && Path.GetDirectoryName(rw.backup) == Path.Combine(rrroot, Paths.BackupsFolderName), rw.message);
                    var rrr = BackupService.Restore("raceroom", Path.GetFileName(rw.backup!));
                    Check("RaceRoom: restore puts the original bytes back", rrr.ok && File.ReadAllBytes(rx).SequenceEqual(rorig), rrr.message);
                }
                if (Paths.SimOverrides.TryGetValue("acevo", out var eroot)) // --sim-acevo=<throwaway folder holding video.videosettings>
                {
                    var ev = SimService.AcEvo; var ef = Path.Combine(eroot, "video.videosettings");
                    var ed = SimService.Describe().First(x => (string)x.GetType().GetProperty("id")!.GetValue(x)! == "acevo");
                    Check("AC EVO: found and switched on", (bool)ed.GetType().GetProperty("found")!.GetValue(ed)! && !(bool)ed.GetType().GetProperty("comingSoon")!.GetValue(ed)!);
                    var eorig = File.ReadAllBytes(ef);
                    Check("AC EVO: binary file reads without changing a byte", SimService.ReadAll(ev).Length == 1 && File.ReadAllBytes(ef).SequenceEqual(eorig));
                    // write bytes that include 0x00 and 0xFF to prove the binary file survives the text round trip exactly
                    var back = (string)SimService.ReadAll(ev)[0].GetType().GetProperty("text")!.GetValue(SimService.ReadAll(ev)[0])!;
                    var ew = SimService.Write(ev, ev.Files[0], back);
                    Check("AC EVO: writing back the same content leaves the binary file byte-identical", ew.ok && File.ReadAllBytes(ef).SequenceEqual(eorig), ew.message);
                    Check("AC EVO: backup is byte-exact and sits beside the video file", ew.backup != null && File.ReadAllBytes(ew.backup).SequenceEqual(eorig) && Path.GetDirectoryName(ew.backup) == Path.Combine(eroot, Paths.BackupsFolderName));
                    var elist = BackupService.List().Where(i => (string)i.GetType().GetProperty("sim")!.GetValue(i)! == "acevo").ToArray();
                    Check("AC EVO: lists its backup (.videosettings extension)", elist.Length == 1, $"found {elist.Length}");
                    File.WriteAllBytes(ef, new byte[] { 1, 2, 3 });
                    var err = BackupService.Restore("acevo", Path.GetFileName(ew.backup!));
                    Check("AC EVO: restore puts the original bytes back", err.ok && File.ReadAllBytes(ef).SequenceEqual(eorig), err.message);
                    Check("AC EVO: restore refuses a path trick", !BackupService.Restore("acevo", @"..\video.videosettings").ok);
                }
            }
            if (Paths.SimOverrides.TryGetValue("acrally", out var yroot)) // --sim-acrally=<throwaway folder holding Saved\SaveGames\PlayerDataSaveSlot.sav>
            {
                var yv = SimService.AcRally; var yf = Path.Combine(yroot, "Saved", "SaveGames", "PlayerDataSaveSlot.sav");
                var yd = SimService.Describe().First(x => (string)x.GetType().GetProperty("id")!.GetValue(x)! == "acrally");
                Check("AC Rally: found and switched on", (bool)yd.GetType().GetProperty("found")!.GetValue(yd)! && !(bool)yd.GetType().GetProperty("comingSoon")!.GetValue(yd)!);
                var yorig = File.ReadAllBytes(yf);
                var yback = (string)SimService.ReadAll(yv)[0].GetType().GetProperty("text")!.GetValue(SimService.ReadAll(yv)[0])!;
                var yw = SimService.Write(yv, yv.Files[0], yback);
                Check("AC Rally: writing back the same content leaves the binary save byte-identical", yw.ok && File.ReadAllBytes(yf).SequenceEqual(yorig), yw.message);
                Check("AC Rally: backup is byte-exact and sits outside the game's Saved folder", yw.backup != null && File.ReadAllBytes(yw.backup).SequenceEqual(yorig) && Path.GetDirectoryName(yw.backup) == Path.Combine(yroot, Paths.BackupsFolderName));
                var ylist = BackupService.List().Where(i => (string)i.GetType().GetProperty("sim")!.GetValue(i)! == "acrally").ToArray();
                Check("AC Rally: lists its backup (.sav extension)", ylist.Length == 1, $"found {ylist.Length}");
                File.WriteAllBytes(yf, new byte[] { 1, 2, 3 });
                var yr = BackupService.Restore("acrally", Path.GetFileName(yw.backup!));
                Check("AC Rally: restore puts the original bytes back", yr.ok && File.ReadAllBytes(yf).SequenceEqual(yorig), yr.message);
            }
        }
        catch (Exception ex) { Check("test ran to the end", false, ex.Message); }
        File.WriteAllText(Path.Combine(Paths.Data, "selftest-backups.json"), JsonSerializer.Serialize(checks, new JsonSerializerOptions { WriteIndented = true }));
    }

    // program-update checks run first and on their own, so they do not depend on the pretend release server
    async Task ProgramUpdateChecksAsync(Action<string, bool, string> record)
    {
        void Check(string name, bool pass, string detail = "") => record(name, pass, detail);
        async Task<string?> Apply(UpdateInfo info) { try { await UpdateService.ApplyAsync(info); return null; } catch (Exception ex) { return ex.Message; } }
        try
        {
            // ----- program updates: the manifest fields, and every way the installer check can say no -----
            var hostNext = new Version(Version.Parse(UpdateService.HostVersion).Major, Version.Parse(UpdateService.HostVersion).Minor + 1, 0).ToString(3);
            var json = "{\"version\":\"" + hostNext + "\",\"notes\":[\"x\"],\"minHost\":\"" + hostNext + "\",\"size\":10,\"sha256\":\"" + new string('a', 64) + "\",\"contentUrl\":\"https://github.com/x/y/a.zip\"," +
                "\"host\":\"" + hostNext + "\",\"installerUrl\":\"https://github.com/x/y/Dialed-Setup.exe\",\"installerSha256\":\"" + new string('B', 64) + "\",\"installerSize\":1234}";
            var pm = UpdateService.ParseManifest(json);
            Check("manifest: installer fields are read", pm.HasInstaller && pm.Host == hostNext && pm.InstallerSize == 1234 && pm.InstallerSha256 == new string('b', 64));
            Check("manifest: a release for a newer program is a program update", pm.NeedsProgram && UpdateService.ProgramIsOlder(pm));
            var oldFmt = UpdateService.ParseManifest(json.Replace("\"host\"", "\"hostx\"").Replace("\"installerUrl\"", "\"installerUrlx\""));
            Check("manifest: an older manifest without installer fields still reads, and is never a program update", !oldFmt.HasInstaller && !UpdateService.ProgramIsOlder(oldFmt));
            var sameHost = UpdateService.ParseManifest(json.Replace("\"host\":\"" + hostNext + "\"", "\"host\":\"" + UpdateService.HostVersion + "\"").Replace("\"minHost\":\"" + hostNext + "\"", "\"minHost\":\"" + UpdateService.HostVersion + "\""));
            Check("manifest: a page-only release does not need the installer", !sameHost.NeedsProgram && !UpdateService.ProgramIsOlder(sameHost));

            var exe = Path.Combine(Environment.SystemDirectory, "whoami.exe");
            var fv = System.Diagnostics.FileVersionInfo.GetVersionInfo(exe);
            var fakeVersion = $"{fv.FileMajorPart}.{fv.FileMinorPart}.{fv.FileBuildPart}";
            var sha = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(exe))).ToLowerInvariant();
            var good = pm with { Version = fakeVersion, InstallerSha256 = sha, InstallerSize = new FileInfo(exe).Length };
            Check("installer check: a matching installer passes", UpdateService.VerifyInstaller(exe, good) == null, UpdateService.VerifyInstaller(exe, good) ?? "");
            Check("installer check: wrong checksum is refused", UpdateService.VerifyInstaller(exe, good with { InstallerSha256 = new string('0', 64) })?.Contains("checksum") == true);
            Check("installer check: wrong size is refused", UpdateService.VerifyInstaller(exe, good with { InstallerSize = good.InstallerSize + 1 }) != null);
            Check("installer check: a different release version is refused", UpdateService.VerifyInstaller(exe, good with { Version = "99.0.0" })?.Contains("version") == true);
            var notExe = Path.Combine(Paths.Data, "not-a-program.exe"); File.WriteAllBytes(notExe, new byte[4096]);
            Check("installer check: a file that is not a Windows program is refused", UpdateService.VerifyInstaller(notExe, good with { InstallerSha256 = new string('0', 64), InstallerSize = 0 })?.Contains("not a Windows program") == true);
            Check("installer check: a missing file is refused, not a crash", UpdateService.VerifyInstaller(Path.Combine(Paths.Data, "nope.exe"), good) != null);
            Check("a program update with no installer is refused with a pointer to the releases page",
                (await Apply(pm with { InstallerUrl = "", InstallerSha256 = "" }))?.Contains("releases page") == true);
        }
        catch (Exception ex) { Check("program update checks ran to the end", false, ex.Message); }
    }

    // ---------- update self test: `Dialed.exe --selftest-update --data=<throwaway> --update-test-url=http://localhost:8799/` ----------
    // Runs the updater against a pretend release server prepared by the tester: good updates, and every kind of bad one.
    async Task RunUpdateSelfTestAsync(string baseUrl)
    {
        var checks = new List<object>();
        void Check(string name, bool pass, string detail = "") => checks.Add(new { name, pass, detail });
        await ProgramUpdateChecksAsync(Check);
        async Task<(UpdateInfo? info, string? err)> Look(string file)
        {
            UpdateService.TestManifestUrl = baseUrl + file;
            try { return (await UpdateService.CheckAsync(), null); } catch (Exception ex) { return (null, ex.Message); }
        }
        async Task<string?> Apply(UpdateInfo info) { try { await UpdateService.ApplyAsync(info); return null; } catch (Exception ex) { return ex.Message; } }
        try
        {
            var bundled = UpdateService.CurrentVersion();
            Check("starts on the bundled version", bundled == "0.1.0" && UpdateService.ActiveWeb() == UpdateService.Bundled, bundled);

            var same = await Look("latest-same.json");
            Check("no update offered when already on the latest", same.info == null && same.err == null, same.err ?? "");

            var n2 = await Look("latest-0.2.0.json");
            Check("a newer release is offered", n2.info?.Version == "0.2.0", n2.err ?? n2.info?.Version ?? "none");
            var e = n2.info != null ? await Apply(n2.info) : "no info";
            Check("a good update installs", e == null, e ?? "");
            Check("the app then uses the downloaded page", UpdateService.CurrentVersion() == "0.2.0" && UpdateService.ActiveWeb() != UpdateService.Bundled, UpdateService.CurrentVersion());
            Check("the downloaded files are really there", File.Exists(Path.Combine(UpdateService.ActiveWeb(), "update-marker-0.2.0.txt")));

            var n3 = await Look("latest-0.3.0.json");
            e = n3.info != null ? await Apply(n3.info) : "no info";
            Check("a second update installs on top", e == null && UpdateService.CurrentVersion() == "0.3.0", e ?? UpdateService.CurrentVersion());
            Check("going back one version returns to 0.2.0", UpdateService.Revert() && UpdateService.CurrentVersion() == "0.2.0", UpdateService.CurrentVersion());
            Check("going back again returns to the bundled page", UpdateService.Revert() && UpdateService.CurrentVersion() == "0.1.0" && UpdateService.ActiveWeb() == UpdateService.Bundled, UpdateService.CurrentVersion());

            // everything below must be refused, and must leave the installed version alone
            foreach (var (file, expect) in new[]
            {
                ("latest-badhash.json", "checksum"), ("latest-slip.json", "unsafe"), ("latest-exe.json", "program file"),
                ("latest-minhost.json", "newer version of the program"), ("latest-badurl.json", "not the project's releases"),
            })
            {
                var l = await Look(file);
                var err = l.err ?? (l.info != null ? await Apply(l.info) : "no info");
                Check($"refused: {file}", err != null && err.Contains(expect, StringComparison.OrdinalIgnoreCase), err ?? "it was accepted!");
            }
            Check("nothing was installed by the refused ones", UpdateService.CurrentVersion() == "0.1.0" && !UpdateService.CanRevert);
            Check("the unsafe zip wrote nothing outside its folder", !File.Exists(Path.Combine(Paths.Data, "evil.txt")) && !File.Exists(Path.Combine(Path.GetDirectoryName(Paths.Data)!, "evil.txt")));
            Check("no staging or download files left behind", !Directory.GetFileSystemEntries(Path.Combine(Paths.Data, "content")).Any(x => Path.GetFileName(x).StartsWith("staging-") || Path.GetFileName(x).StartsWith("download-")));


        }
        catch (Exception ex) { Check("test ran to the end", false, ex.Message); }
        File.WriteAllText(Path.Combine(Paths.Data, "selftest-update.json"), JsonSerializer.Serialize(checks, new JsonSerializerOptions { WriteIndented = true }));
    }

    // ---------- self test: `iRGraphicsTuner.exe --selftest` ----------
    async Task RunSelfTest()
    {
        await Task.Delay(2500); // let the page say hello and receive its answers
        var js = @"JSON.stringify({
            host: !!window.TunerHost,
            panelShown: !!document.getElementById('appPanel') && !document.getElementById('appPanel').hidden,
            iniOptions: document.getElementById('iniSelect') ? document.getElementById('iniSelect').options.length : -1,
            iniLoaded: window.TunerApp ? window.TunerApp.state.iniName : null,
            sim: window.TunerApp ? window.TunerApp.state.sim.id : null,
            pickerButtons: document.querySelectorAll('#simPicker button').length,
            logos: window.TunerLogos ? Object.keys(window.TunerLogos) : [],
            hotkeyShown: document.getElementById('hotkeyBox') ? document.getElementById('hotkeyBox').value : null,
            storage: (function(){ try { localStorage.setItem('t','1'); return localStorage.getItem('t')==='1'; } catch(e) { return false; } })(),
            origin: location.origin
        })";
        var result = await web.CoreWebView2.ExecuteScriptAsync(js);
        var report = new
        {
            page = JsonSerializer.Deserialize<string>(result),
            hotkeyStatus = hotkeyStatus == "" ? "registered " + settings.Hotkey.Text : hotkeyStatus,
            presentMonBundled = File.Exists(Paths.PresentMon),
            vramTotalMB = Vram.TotalBytes() / 1048576,
            iniFiles = IniService.List().Length,
            sims = SimService.Describe().Select(s => new { id = s.GetType().GetProperty("id")!.GetValue(s), found = s.GetType().GetProperty("found")!.GetValue(s), hasLogo = s.GetType().GetProperty("logo")!.GetValue(s) != null }),
        };
        File.WriteAllText(Path.Combine(Paths.Data, "selftest.json"), JsonSerializer.Serialize(report, new JsonSerializerOptions { WriteIndented = true }));
        Close();
    }
}
