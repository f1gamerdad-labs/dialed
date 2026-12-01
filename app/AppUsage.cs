using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace TunerApp;

// ---------------------------------------------------------------------------------------------------------------------
// App Analyser: which listed programs are running, and what each uses while a capture records. Read-only: it never
// closes, changes or injects into another program. The list of programs comes from the page (app-list.js).
// ---------------------------------------------------------------------------------------------------------------------
sealed record AppDef(string Name, string Section, string[] Match, bool NoChildren)
{
    public bool Matches(string process) => Match.Any(p => Regex.IsMatch(process, "^" + Regex.Escape(p).Replace("\\*", ".*") + "$", RegexOptions.IgnoreCase));

    public static AppDef[] FromJson(JsonElement list)
    {
        if (list.ValueKind != JsonValueKind.Array) return Array.Empty<AppDef>();
        return list.EnumerateArray().Take(80).Select(e => new AppDef(
            e.GetProperty("name").GetString() ?? "",
            e.GetProperty("section").GetString() ?? "",
            e.GetProperty("match").EnumerateArray().Select(m => m.GetString() ?? "").Where(m => m.Trim('*', ' ').Length >= 3).Take(8).ToArray(),
            e.TryGetProperty("noChildren", out var n) && n.ValueKind == JsonValueKind.True))
            .Where(d => d.Name.Length > 0 && d.Match.Length > 0).ToArray();
    }
}

static class AppUsage
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32
    {
        public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID;
        public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }
    [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", EntryPoint = "Process32FirstW", CharSet = CharSet.Unicode)] static extern bool Process32First(IntPtr h, ref PROCESSENTRY32 e);
    [DllImport("kernel32.dll", EntryPoint = "Process32NextW", CharSet = CharSet.Unicode)] static extern bool Process32Next(IntPtr h, ref PROCESSENTRY32 e);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);

    sealed record Proc(int Id, int Parent, string Name);

    static List<Proc> Table()
    {
        var list = new List<Proc>();
        var snap = CreateToolhelp32Snapshot(0x2 /*processes*/, 0);
        if (snap == (IntPtr)(-1)) return list;
        try
        {
            var e = new PROCESSENTRY32 { dwSize = (uint)Marshal.SizeOf<PROCESSENTRY32>() };
            for (var ok = Process32First(snap, ref e); ok; ok = Process32Next(snap, ref e))
                list.Add(new Proc((int)e.th32ProcessID, (int)e.th32ParentProcessID, Regex.Replace(e.szExeFile, @"\.exe$", "", RegexOptions.IgnoreCase)));
        }
        finally { CloseHandle(snap); }
        return list;
    }

    const string Sim = "\u0001sim", Self = "\u0001self", Windows = "\u0001dwm";

    /// <summary>Which listed app each process belongs to: its own processes plus the helpers they started.</summary>
    static Dictionary<int, string> Owners(List<Proc> table, AppDef[] defs, string[] simNames)
    {
        var owner = new Dictionary<int, string>();
        foreach (var p in table)
        {
            if (p.Id == Environment.ProcessId) owner[p.Id] = Self;
            else if (simNames.Contains(p.Name, StringComparer.OrdinalIgnoreCase)) owner[p.Id] = Sim;
            else if (p.Name.Equals("dwm", StringComparison.OrdinalIgnoreCase)) owner[p.Id] = Windows;
            else if (defs.FirstOrDefault(d => d.Matches(p.Name)) is { } app) owner[p.Id] = app.Name;
        }
        var noKids = defs.Where(d => d.NoChildren).Select(d => d.Name).Append(Sim).Append(Windows).ToHashSet();
        bool added;
        do
        {
            added = false;
            foreach (var p in table)
                if (!owner.ContainsKey(p.Id) && owner.TryGetValue(p.Parent, out var o) && !noKids.Contains(o)) { owner[p.Id] = o; added = true; }
        } while (added);
        return owner;
    }

    public static string[] Running(AppDef[] defs)
    {
        try
        {
            var names = Table().Select(p => p.Name).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            return defs.Where(d => names.Any(d.Matches)).Select(d => d.Name).ToArray();
        }
        catch (Exception ex) { Paths.Log_("app scan failed: " + ex.Message); return Array.Empty<string>(); }
    }

    /// <summary>Averages what every listed app used from Start until StopAsync, sampling every few seconds off the window's thread.</summary>
    public sealed class Sampler
    {
        sealed class Total { public string Section = ""; public int Samples; public double Processes, Cpu, Memory, Gpu, Vram; }

        readonly AppDef[] defs; readonly string[] simNames;
        readonly CancellationTokenSource stop = new();
        readonly Dictionary<string, Total> apps = new();
        readonly Dictionary<string, double> unlisted = new(StringComparer.OrdinalIgnoreCase);
        readonly Dictionary<int, TimeSpan> cpuBefore = new();
        Dictionary<string, CounterSample> gpuBefore = new();
        DateTime at; long idleBefore, busyBefore; double pcCpu; int samples;
        readonly Task loop;

        public Sampler(AppDef[] defs, string[] simNames)
        {
            this.defs = defs; this.simNames = simNames;
            loop = Task.Run(RunAsync);
        }

        async Task RunAsync()
        {
            try
            {
                Take(first: true);
                while (!stop.IsCancellationRequested)
                {
                    try { await Task.Delay(3000, stop.Token); } catch (OperationCanceledException) { break; }
                    Take(first: false);
                }
            }
            catch (Exception ex) { Paths.Log_("app usage sampling failed: " + ex.Message); }
        }

        void Take(bool first)
        {
            var now = DateTime.UtcNow;
            var table = Table();
            var owner = Owners(table, defs, simNames);
            var seconds = (now - at).TotalSeconds;

            // graphics card share per process (the 3D engines), from two readings of the same counter
            var gpu = new Dictionary<int, double>(); var vram = new Dictionary<int, double>(); var gpuNow = new Dictionary<string, CounterSample>();
            try
            {
                var engines = new PerformanceCounterCategory("GPU Engine").ReadCategory()["Utilization Percentage"];
                if (engines != null)
                    foreach (InstanceData i in engines.Values)
                    {
                        if (!i.InstanceName.Contains("engtype_3d", StringComparison.OrdinalIgnoreCase) || Pid(i.InstanceName) is not { } id) continue;
                        gpuNow[i.InstanceName] = i.Sample;
                        if (gpuBefore.TryGetValue(i.InstanceName, out var was)) gpu[id] = gpu.GetValueOrDefault(id) + Math.Max(0, (double)CounterSample.Calculate(was, i.Sample));
                    }
                // "Local Usage" is what really sits in the card's memory. "Dedicated Usage" also counts memory only reserved or shared,
                // and can exceed everything on the card (NVIDIA Overlay: 2,333 MB reported with 994 MB in use on the whole card).
                var memory = new PerformanceCounterCategory("GPU Process Memory").ReadCategory()["Local Usage"];
                if (memory != null)
                    foreach (InstanceData i in memory.Values)
                        if (Pid(i.InstanceName) is { } id) vram[id] = vram.GetValueOrDefault(id) + i.RawValue / 1048576.0;
            }
            catch (Exception ex) { if (first) Paths.Log_("app usage: no graphics counters: " + ex.Message); }
            gpuBefore = gpuNow;

            var sums = new Dictionary<string, (int n, double cpu, double mem, double gpu, double vram)>();
            foreach (var (id, name) in owner)
            {
                if (name == Sim || name == Self || name == Windows) continue;
                double cpu = 0, mem = 0;
                try
                {
                    using var p = Process.GetProcessById(id);
                    mem = p.PrivateMemorySize64 / 1048576.0;
                    var t = p.TotalProcessorTime;
                    if (cpuBefore.TryGetValue(id, out var was) && seconds > 0) cpu = Math.Max(0.0, (t - was).TotalSeconds / seconds / Environment.ProcessorCount * 100);
                    cpuBefore[id] = t;
                }
                catch { /* it closed, or Windows protects it: count what can be read */ }
                var s = sums.GetValueOrDefault(name);
                sums[name] = (s.n + 1, s.cpu + cpu, s.mem + mem, s.gpu + gpu.GetValueOrDefault(id), s.vram + vram.GetValueOrDefault(id));
            }

            GetSystemTimes(out var idle, out var kernel, out var user);   // kernel time includes idle time
            var busy = kernel + user;
            var whole = busy > busyBefore ? 100.0 * (1 - (double)(idle - idleBefore) / (busy - busyBefore)) : 0;
            idleBefore = idle; busyBefore = busy; at = now;
            if (first) return;   // the first reading only sets the starting points

            samples++; pcCpu += whole;
            foreach (var (name, s) in sums)
            {
                if (!apps.TryGetValue(name, out var t)) apps[name] = t = new Total { Section = defs.First(d => d.Name == name).Section };
                t.Samples++; t.Processes += s.n; t.Cpu += s.cpu; t.Memory += s.mem; t.Gpu += s.gpu; t.Vram += s.vram;
            }
            // anything else that is using the graphics card, so nothing that competes with the game goes unseen
            var names = table.GroupBy(p => p.Id).ToDictionary(g => g.Key, g => g.First().Name);
            foreach (var g in gpu.Where(g => !owner.ContainsKey(g.Key) && names.ContainsKey(g.Key)).GroupBy(g => names[g.Key], g => g.Value))
                unlisted[g.Key] = unlisted.GetValueOrDefault(g.Key) + g.Sum();
        }

        static int? Pid(string instance)
        {
            var m = Regex.Match(instance, @"^pid_(\d+)_", RegexOptions.IgnoreCase);
            return m.Success ? int.Parse(m.Groups[1].Value) : null;
        }

        /// <summary>Stops sampling and returns the averages (null when nothing could be sampled).</summary>
        public async Task<object?> StopAsync()
        {
            stop.Cancel();
            await loop;
            if (samples == 0) return null;
            return new
            {
                samples,
                pcCpu = Math.Round(pcCpu / samples, 1),
                apps = apps.Select(a => new
                {
                    name = a.Key, section = a.Value.Section,
                    processes = Math.Round(a.Value.Processes / a.Value.Samples, 1),
                    cpu = Math.Round(a.Value.Cpu / samples, 2),
                    memoryMB = Math.Round(a.Value.Memory / a.Value.Samples),
                    gpu = Math.Round(a.Value.Gpu / samples, 2),
                    vramMB = Math.Round(a.Value.Vram / a.Value.Samples),
                }).ToArray(),
                unlisted = unlisted.Select(u => new { name = u.Key, gpu = Math.Round(u.Value / samples, 2) }).Where(u => u.gpu >= 1).OrderByDescending(u => u.gpu).Take(8).ToArray(),
                card = await CardAsync(),
            };
        }

        /// <summary>NVIDIA cards only: clock speed, temperature and power, to spot a card that changed between rounds.</summary>
        static async Task<object?> CardAsync()
        {
            try
            {
                var exe = new[] { Path.Combine(Environment.SystemDirectory, "nvidia-smi.exe"), @"C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe" }.FirstOrDefault(File.Exists);
                if (exe == null) return null;
                using var p = Process.Start(new ProcessStartInfo(exe, "--query-gpu=clocks.gr,temperature.gpu,power.draw --format=csv,noheader,nounits")
                    { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true });
                if (p == null) return null;
                using var limit = new CancellationTokenSource(3000);
                var line = (await p.StandardOutput.ReadLineAsync(limit.Token))?.Split(',');
                if (line == null || line.Length < 3) return null;
                double? Num(string s) => double.TryParse(s.Trim(), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var v) ? v : null;
                return new { coreMHz = Num(line[0]), tempC = Num(line[1]), watts = Num(line[2]) };
            }
            catch (Exception ex) { Paths.Log_("card reading failed: " + ex.Message); return null; }
        }
    }
}
