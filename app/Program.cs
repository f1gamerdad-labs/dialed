namespace TunerApp;

static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        // Anything that goes wrong is written to the log (Report a problem includes it), and the app tells the user instead of vanishing.
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += (_, e) => { Paths.Log_("UNHANDLED (ui): " + e.Exception); Tell(e.Exception); };
        AppDomain.CurrentDomain.UnhandledException += (_, e) => Paths.Log_("UNHANDLED (fatal): " + e.ExceptionObject);
        TaskScheduler.UnobservedTaskException += (_, e) => { Paths.Log_("UNHANDLED (task): " + e.Exception); e.SetObserved(); };
        // A Stream Deck button: "Dialed.exe --deck vr-on". It runs through a scheduled task (so there is no administrator prompt), shows no window,
        // and does not need Dialed to be open.
        if (args.Length >= 2 && args[0] == "--deck")
        {
            var verb = args[1];
            // a note of each step, kept apart from the log, to tell "never started" from "started and failed"
            var note = Path.Combine(Path.GetTempPath(), "dialed-deck-last.txt");
            void Note(string text, bool first = false) { try { var line = $"{DateTime.Now:s} {text}\r\n"; if (first) File.WriteAllText(note, line); else File.AppendAllText(note, line); } catch { /* only a note */ } }
            try
            {
                Note($"{verb} started, user {Environment.UserName}, elevated {Unelevated.IsElevated()}", true);
                if (args.FirstOrDefault(a => a.StartsWith("--data=", StringComparison.Ordinal)) is { } dataArg) Paths.DataOverride = dataArg.Substring(7).Trim('"');
                Paths.Ensure();
                Note("folders ready, data " + Paths.Data);
                // the same button pressed twice at once is ignored; a different button waits for the one that is running
                var same = new Mutex(false, @"Local\Dialed-deck-" + verb);
                if (!same.WaitOne(0)) { Note("the same button is already running"); Environment.Exit(3); }
                var turn = new Mutex(false, @"Local\Dialed-deck-all");
                try { turn.WaitOne(60000); } catch (AbandonedMutexException) { /* the earlier button ended badly; carry on */ }
                var done = DeckActions.RunAsync(verb).GetAwaiter().GetResult();
                Paths.Log_("stream deck button " + verb + ": " + (done.ok ? "done" : "failed: " + done.message));
                DeckResults.Write(verb, done.ok, done.message);
                Note(done.ok ? "done" : "failed: " + done.message);
                if (!done.ok) DeckToast.Show("Dialed: " + DeckActions.Label(verb) + " did not work", done.message);
                else if (verb.StartsWith("iracing-") && done.message.Length > 0) DeckToast.Show("Dialed: kept your saved settings", done.message);
                Environment.Exit(done.ok ? 0 : 1);
            }
            catch (Exception ex)
            {
                Note("CRASH: " + ex); Paths.Log_("stream deck button " + verb + " crashed: " + ex);
                DeckResults.Write(verb, false, ex.Message); DeckToast.Show("Dialed: " + DeckActions.Label(verb) + " did not work", ex.Message);
                Environment.Exit(2);
            }
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        // One Dialed at a time: two copies would fight over the capture hotkey and the settings file. Opening it again (a shortcut, the Start menu) brings
        // the running one forward instead, which also matters when it is hidden in the tray. Self-tests use their own throwaway data and skip this.
        Mutex? single = null;
        if (!args.Any(a => a.StartsWith("--selftest", StringComparison.Ordinal)))
        {
            single = new Mutex(true, TrayRules.MutexName, out var first);
            if (!first)
            {
                try { using var ev = EventWaitHandle.OpenExisting(TrayRules.ShowEventName); ev.Set(); } catch { /* the other copy is still starting; nothing to wake */ }
                return;
            }
            MainForm.ShowSignal = new EventWaitHandle(false, EventResetMode.AutoReset, TrayRules.ShowEventName);
        }
        Application.Run(new MainForm(args));
        GC.KeepAlive(single);
    }

    static bool told;
    static void Tell(Exception ex)
    {
        if (told) return; // one message per run is enough; the rest go to the log
        told = true;
        MessageBox.Show("Dialed hit a problem and wrote it to its log.\n\n" + ex.Message +
            "\n\nYou can keep using it. If it keeps happening, open Report a problem and send it to F1GamerDad.",
            "Dialed by F1GamerDad", MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }
}
