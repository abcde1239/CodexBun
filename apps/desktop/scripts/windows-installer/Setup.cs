using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32.SafeHandles;

internal static class Setup
{
    private const string Registry = "https://registry.npmjs.org";
    private const string Package = "@openai/codex";
    private const string WinGetSource = "--exact --id OpenAI.Codex --source winget";
    private const string VersionCore = @"(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}";
    private const string VersionSuffix = @"(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?";
    private static bool chinese = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";

    internal sealed class Command
    {
        internal readonly string File;
        internal readonly string Entry;
        internal readonly string Scope;

        internal Command(string file, string entry = null, string scope = null)
        {
            File = file;
            Entry = entry;
            Scope = scope;
        }

        internal string Arguments(string arguments)
        {
            return Entry == null ? arguments : Quote(Entry) + " " + arguments;
        }

        internal bool SameAs(Command other)
        {
            return other != null && String.Equals(File, other.File, StringComparison.OrdinalIgnoreCase) &&
                String.Equals(Entry, other.Entry, StringComparison.OrdinalIgnoreCase) && Scope == other.Scope;
        }
    }

    internal sealed class Engine
    {
        internal readonly bool Healthy;
        internal readonly string Reported;
        internal readonly Version Version;

        internal Engine(bool healthy, string output)
        {
            Healthy = healthy;
            var match = Regex.Match((output ?? "").Trim(), @"\Acodex-cli\s+(" + VersionCore + ")(" + VersionSuffix + @")\z");
            if (!match.Success) return;
            Reported = match.Groups[1].Value + match.Groups[2].Value;
            Version = Version.Parse(match.Groups[1].Value);
        }
    }

    private static string L(string zh, string en) { return chinese ? zh : en; }
    private static string Title { get { return "CodexBun – " + L("引擎检查", "Engine check"); } }

    internal static bool IsSilent(string[] args)
    {
        return new[] { "--silent", "/silent", "/verysilent", "/suppressmsgboxes" }
            .Any(flag => args.Contains(flag, StringComparer.OrdinalIgnoreCase));
    }

    // Keep PATH selection and the npm launch command aligned with host/codex/launchCommand.ts.
    internal static string[] SearchDirectories(string path)
    {
        return (path ?? "").Split(';').Select(s => s.Length >= 2 && s[0] == '"' && s[s.Length - 1] == '"'
            ? s.Substring(1, s.Length - 2) : s).Where(IsAbsolute).ToArray();
    }

    private static bool IsAbsolute(string path)
    {
        return !String.IsNullOrEmpty(path) && path.IndexOfAny(Path.GetInvalidPathChars()) < 0 &&
            (path.StartsWith(@"\\", StringComparison.Ordinal) ||
            (path.Length >= 3 && Char.IsLetter(path[0]) && path[1] == ':' && (path[2] == '\\' || path[2] == '/')));
    }

    private static string Find(string[] directories, string relative)
    {
        return directories.Select(d => Path.Combine(d, relative)).FirstOrDefault(File.Exists);
    }

    internal static Command Resolve(string configured, string[] directories)
    {
        if (!String.IsNullOrEmpty(configured))
            return new Command(IsAbsolute(configured) && File.Exists(configured) ? configured : null);
        foreach (string dir in directories) {
            string native = Path.Combine(dir, "codex.exe");
            if (File.Exists(native)) return new Command(native);
            string entry = Path.Combine(dir, @"node_modules\@openai\codex\bin\codex.js");
            if (File.Exists(Path.Combine(dir, "codex.cmd")) && File.Exists(entry))
                return new Command(Find(new[] { dir }.Concat(directories).ToArray(), "node.exe"), entry);
        }
        return null;
    }

    internal static bool HasEngine(string configured, string[] directories)
    {
        var command = Resolve(configured, directories);
        return command != null && command.File != null && Probe(command).Healthy;
    }

    private static string Quote(string path)
    {
        return "\"" + path + new string('\\', path.Length - path.TrimEnd('\\').Length) + "\"";
    }

    private static string ReadBounded(TextReader reader, int limit, bool line)
    {
        var result = new StringBuilder();
        for (;;) {
            int next = reader.Read();
            if (next == -1) return line && result.Length == 0 ? null : result.ToString();
            if (line && next == '\n') return result.ToString();
            if (result.Length == limit) throw new IOException("Probe output limit exceeded.");
            result.Append((char)next);
        }
    }

    private static T ReadProcess<T>(Command command, string arguments, string home, int timeout,
        Func<Process, T> read) where T : class
    {
        var start = new ProcessStartInfo(command.File, command.Arguments(arguments)) {
            WorkingDirectory = home, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8
        };
        start.EnvironmentVariables["CODEX_HOME"] = home;
        start.EnvironmentVariables.Remove("NODE_OPTIONS");
        start.EnvironmentVariables.Remove("NODE_PATH");
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        try {
            using (var process = StartProbe(start)) {
                if (process == null) return null;
                bool assigned = job != IntPtr.Zero && AssignProcessToJobObject(job, process.Handle);
                try {
                    Task<T> operation = Task.Factory.StartNew(() => read(process));
                    // Drain diagnostics separately. A noisy child must not block stdout.
                    process.StandardError.BaseStream.CopyToAsync(Stream.Null).ContinueWith(
                        task => GC.KeepAlive(task.Exception), TaskContinuationOptions.OnlyOnFaulted);
                    return operation.Wait(timeout) ? operation.Result : null;
                } finally {
                    if (assigned) TerminateJobObject(job, 1);
                    try {
                        if (!process.HasExited) process.Kill();
                        process.WaitForExit(300);
                    }
                    catch (InvalidOperationException) { }
                    catch (Win32Exception) { }
                }
            }
        } catch (AggregateException) { return null; }
        catch (Win32Exception) { return null; }
        catch (IOException) { return null; }
        catch (InvalidOperationException) { return null; }
        finally { if (job != IntPtr.Zero) CloseHandle(job); }
    }

    private static Process StartProbe(ProcessStartInfo start)
    {
        // Framework uses Console.InputEncoding to construct the pipe's StreamWriter.
        // Codex expects the first JSON-RPC packet to start with '{', with no BOM.
        Encoding previous = Console.InputEncoding;
        if (previous.GetPreamble().Length == 0) return Process.Start(start);
        try {
            Console.InputEncoding = new UTF8Encoding(false);
            return Process.Start(start);
        } finally {
            Console.InputEncoding = previous;
        }
    }

    private static Dictionary<string, object> Object(string json)
    {
        try {
            return new JavaScriptSerializer { MaxJsonLength = 65536, RecursionLimit = 32 }
                .DeserializeObject(json) as Dictionary<string, object>;
        } catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
    }

    private static object Get(Dictionary<string, object> value, string key)
    {
        object field;
        return value != null && value.TryGetValue(key, out field) ? field : null;
    }

    private static string ReadJson(string file)
    {
        try {
            using (var reader = System.IO.File.OpenText(file)) return ReadBounded(reader, 65536, false);
        } catch (IOException) { return null; }
        catch (UnauthorizedAccessException) { return null; }
    }

    internal static string ConfiguredEngine(string pinned, string profile)
    {
        if (!String.IsNullOrEmpty(pinned)) return pinned;
        string raw = ReadJson(Path.Combine(profile, "codex-cli-path.json"));
        if (raw != null) {
            try {
                // Electrobun stores the selected executable as a JSON string.
                string selected = new JavaScriptSerializer().DeserializeObject(raw) as string;
                if (IsAbsolute(selected)) return selected;
            } catch (ArgumentException) { }
            catch (InvalidOperationException) { }
        }
        string updater = Path.Combine(profile, "codex-cli-updater");
        var state = Object(ReadJson(Path.Combine(updater, "state.json")) ?? "{}");
        string version = Get(state, "version") as string;
        string release = Get(state, "releaseId") as string;
        if (version == null || !Regex.IsMatch(version, @"\A" + VersionCore + @"\z") ||
            release == null || !Regex.IsMatch(release, @"\A[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\z"))
            return null;
        string managed = Path.Combine(updater, "versions", version + "-" + release, @"bin\codex.exe");
        return File.Exists(managed) ? managed : null;
    }

    private static Dictionary<string, object> Result(TextReader output, int id)
    {
        for (int count = 0; count < 32; count++) {
            string line = ReadBounded(output, 65536, true);
            if (line == null) break;
            var packet = Object(line);
            if (System.Object.Equals(Get(packet, "id"), id) && !packet.ContainsKey("method"))
                return packet.ContainsKey("error") ? null : Get(packet, "result") as Dictionary<string, object>;
        }
        return null;
    }

    private static string CheckAppServer(Process process)
    {
        var input = process.StandardInput;
        input.NewLine = "\n";
        input.WriteLine("{\"id\":1,\"method\":\"initialize\",\"params\":{\"clientInfo\":{\"name\":\"codexBunSetup\",\"version\":\"0.0.0\"},\"capabilities\":{\"experimentalApi\":true}}}");
        input.Flush();
        if (Result(process.StandardOutput, 1) == null) return null;
        input.WriteLine("{\"method\":\"initialized\"}");
        input.WriteLine("{\"id\":2,\"method\":\"config/read\",\"params\":{\"includeLayers\":false}}");
        input.Flush();
        return Get(Result(process.StandardOutput, 2), "config") is Dictionary<string, object> ? "ok" : null;
    }

    internal static Engine Probe(Command command)
    {
        if (command == null || command.File == null) return new Engine(false, null);
        string home = Path.Combine(Path.GetTempPath(), "codexbun-engine-" + Guid.NewGuid().ToString("N"));
        try {
            Directory.CreateDirectory(home);
            string version = ReadProcess(command, "--version", home, 4000, process => {
                process.StandardInput.Close();
                string output = ReadBounded(process.StandardOutput, 8192, false);
                process.WaitForExit();
                return process.ExitCode == 0 ? output : null;
            });
            // The repo's 0.172.0 diagnostic pin is not a general startup gate.
            bool healthy = ReadProcess(command, "app-server", home, 6000, CheckAppServer) != null;
            return new Engine(healthy, version);
        } catch (IOException) { return new Engine(false, null); }
        catch (UnauthorizedAccessException) { return new Engine(false, null); }
        finally {
            try { if (Directory.Exists(home)) Directory.Delete(home, true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    internal static Version StableWindowsVersion(string json)
    {
        var manifest = Object(json);
        string version = Get(manifest, "version") as string;
        var dependencies = Get(manifest, "optionalDependencies") as Dictionary<string, object>;
        return (Get(manifest, "name") as string) == Package && version != null &&
            Regex.IsMatch(version, @"\A" + VersionCore + @"\z") &&
            (Get(dependencies, Package + "-win32-x64") as string) == "npm:" + Package + "@" + version + "-win32-x64"
            ? Version.Parse(version) : null;
    }

    private static Version Latest()
    {
        // The helper is compiled against .NET Framework 4.0. Enable TLS 1.2 explicitly.
        ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072;
        var request = (HttpWebRequest)WebRequest.Create(Registry + "/@openai%2fcodex/latest");
        request.AllowAutoRedirect = false;
        request.Timeout = 4500;
        request.ReadWriteTimeout = 4500;
        request.Accept = "application/json";
        Task<Version> lookup = Task.Factory.StartNew(() => {
            using (var response = (HttpWebResponse)request.GetResponse())
            using (var stream = response.GetResponseStream())
            using (var reader = new StreamReader(stream, Encoding.UTF8))
                return response.StatusCode == HttpStatusCode.OK
                    ? StableWindowsVersion(ReadBounded(reader, 65536, false)) : null;
        });
        try { return lookup.Wait(4500) ? lookup.Result : null; }
        catch (AggregateException) { return null; }
        finally { request.Abort(); }
    }

    private static string FinalPath(string path)
    {
        try {
            using (var file = System.IO.File.Open(path, FileMode.Open, FileAccess.Read,
                FileShare.ReadWrite | FileShare.Delete)) {
                var result = new StringBuilder(1024);
                uint length = GetFinalPathNameByHandle(file.SafeFileHandle, result, (uint)result.Capacity, 0);
                return length != 0 && length < result.Capacity ? result.ToString() : "";
            }
        } catch (IOException) { return ""; }
        catch (UnauthorizedAccessException) { return ""; }
    }

    internal static bool IsWinGetEngine(Command command, string winGetRoot)
    {
        if (command.Entry != null || String.IsNullOrEmpty(winGetRoot)) return false;
        string link = Path.Combine(winGetRoot, @"Links\codex.exe");
        string package = @"\\?\" + Path.Combine(winGetRoot, @"Packages\OpenAI.Codex_Microsoft.Winget.Source_8wekyb3d8bbwe") + "\\";
        return String.Equals(Path.GetFullPath(command.File), link, StringComparison.OrdinalIgnoreCase) &&
            FinalPath(command.File).StartsWith(package, StringComparison.OrdinalIgnoreCase);
    }

    internal static Command EngineUpdate(Command command, string[] directories)
    {
        if (command.Entry != null) {
            var manifest = Object(ReadJson(Path.Combine(Path.GetDirectoryName(command.Entry), @"..\package.json")) ?? "{}");
            if ((Get(manifest, "name") as string) != Package) return null;
            string npm = Find(new[] { Path.GetDirectoryName(command.File) }.Concat(directories).ToArray(),
                @"node_modules\npm\bin\npm-cli.js");
            if (npm != null) return new Command(command.File, npm);
        } else {
            string winget = Find(directories, "winget.exe");
            if (winget != null) {
                if (IsWinGetEngine(command, Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Microsoft\WinGet")))
                    return new Command(winget, scope: "user");
                if (IsWinGetEngine(command, Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "WinGet")))
                    return new Command(winget, scope: "machine");
            }
        }
        return null;
    }

    private static int Run(string executable, string arguments)
    {
        var start = new ProcessStartInfo(executable, arguments) {
            WorkingDirectory = Path.GetTempPath(), UseShellExecute = false
        };
        using (var process = Process.Start(start)) {
            process.WaitForExit();
            return process.ExitCode;
        }
    }

    private static DialogResult Ask(string text, MessageBoxButtons buttons)
    {
        return MessageBox.Show(text, Title, buttons, MessageBoxIcon.Question,
            buttons == MessageBoxButtons.YesNoCancel ? MessageBoxDefaultButton.Button2 : MessageBoxDefaultButton.Button1);
    }

    private static bool Continue(string message, Func<string, MessageBoxButtons, DialogResult> ask)
    {
        return ask(message + L("\n\n选择“确定”继续安装 CodexBun，或取消退出。",
            "\n\nChoose OK to continue installing CodexBun, or Cancel to exit."),
            MessageBoxButtons.OKCancel) == DialogResult.OK;
    }

    private static string[] RefreshDirectories()
    {
        string path = String.Join(";", new[] { Environment.GetEnvironmentVariable("PATH"),
            Environment.GetEnvironmentVariable("PATH", EnvironmentVariableTarget.Machine),
            Environment.GetEnvironmentVariable("PATH", EnvironmentVariableTarget.User) });
        return SearchDirectories(Environment.ExpandEnvironmentVariables(path))
            .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    }

    internal static bool PrepareEngine(string configured, string[] directories,
        Func<string, MessageBoxButtons, DialogResult> ask, Func<string, string, int> run)
    {
        return PrepareEngine(configured, directories, ask, run, Probe, Latest, EngineUpdate, RefreshDirectories);
    }

    internal static bool PrepareEngine(string configured, string[] directories,
        Func<string, MessageBoxButtons, DialogResult> ask, Func<string, string, int> run,
        Func<Command, Engine> probe, Func<Version> latest,
        Func<Command, string[], Command> update, Func<string[]> refresh, Func<string> currentOverride = null)
    {
        var command = Resolve(configured, directories);
        bool custom = !String.IsNullOrEmpty(configured);
        string arguments;
        Command manager;
        Version target = null;
        if (command != null) {
            var installed = probe(command);
            if (!installed.Healthy)
                return Continue(custom
                    ? L("已配置的 Codex CLI 未通过 App Server 检查。请检查 CODEXBUN_CODEX_BINARY 或 CodexBun 中的引擎设置。",
                        "The configured Codex CLI did not pass the App Server check. Review CODEXBUN_CODEX_BINARY or the engine settings in CodexBun.")
                    : L("PATH 中的 Codex CLI 未通过 App Server 检查。请修复现有引擎及其依赖。",
                        "The Codex CLI selected from PATH did not pass the App Server check. Repair the existing engine and its dependencies."), ask);
            if (custom || installed.Version == null) return true;
            target = latest();
            if (target == null || target <= installed.Version) return true;

            manager = update(command, directories);
            string versions = String.Format(L("当前 Codex CLI {0} 可用。官方稳定版为 {1}。",
                "Codex CLI {0} passed the startup check. The official stable release is {1}."), installed.Reported, target);
            if (manager == null)
                return Continue(versions + L("\n请使用当前引擎的安装方式手动更新。",
                    "\nYou can update through the method used to install this CLI."), ask);
            var choice = ask(versions + L("\n\n是否更新当前引擎？选择“否”将保留当前版本。",
                "\n\nUpdate the current CLI? Choose No to keep the installed version."), MessageBoxButtons.YesNoCancel);
            if (choice != DialogResult.Yes) return choice == DialogResult.No;

            var refreshed = refresh();
            var current = Resolve(currentOverride == null ? configured : currentOverride(), refreshed);
            if (current == null || !command.SameAs(current))
                return Continue(L("当前 Codex CLI 路径已变化，请重新检查。", "The selected Codex CLI path changed. Run the check again."), ask);
            var rechecked = probe(current);
            if (!rechecked.Healthy || rechecked.Version == null)
                return Continue(L("无法确认当前 Codex CLI 状态，已跳过更新。",
                    "Setup could not confirm the current Codex CLI status and skipped the update."), ask);
            if (target <= rechecked.Version) return true;
            if ((currentOverride != null && !String.IsNullOrEmpty(currentOverride())) ||
                !manager.SameAs(update(current, refreshed)))
                return Continue(L("引擎安装来源已变化，已跳过更新。",
                    "The CLI installation source changed. Setup skipped the update."), ask);
            if (manager.Entry == null)
                arguments = "upgrade " + WinGetSource + " --scope " + manager.Scope + " --version " + target +
                    " --disable-interactivity";
            else {
                string prefix = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(current.Entry), @"..\..\..\.."));
                arguments = "install --global --prefix " + Quote(prefix) + " --registry " + Registry +
                    " --ignore-scripts " + Package + "@" + target;
            }
        } else {
            var choice = ask(L("未找到 Codex CLI。是否在线安装引擎？\n\n选择“否”将仅安装 CodexBun，选择“取消”将退出。",
                "Codex CLI was not found. Install it online?\n\nChoose No to install CodexBun only, or Cancel to exit."),
                MessageBoxButtons.YesNoCancel);
            if (choice != DialogResult.Yes) return choice == DialogResult.No;
            if (Resolve(currentOverride == null ? configured : currentOverride(), refresh()) != null)
                return Continue(L("已检测到新的 Codex CLI 路径，请重新检查。",
                    "A Codex CLI path appeared during setup. Run the check again."), ask);
            string winget = Find(directories, "winget.exe");
            string node = Find(directories, "node.exe");
            string npm = Find(directories, @"node_modules\npm\bin\npm-cli.js");
            if (winget != null) {
                manager = new Command(winget);
                arguments = "install " + WinGetSource + " --no-upgrade";
            } else if (node != null && npm != null) {
                manager = new Command(node, npm);
                arguments = "install --global --registry " + Registry + " --ignore-scripts " + Package;
            } else
                return Continue(L("需要 Windows 程序包管理器 WinGet 或 Node.js 与 npm。",
                    "WinGet or Node.js with npm is required to install the CLI."), ask);
        }

        try {
            int code = run(manager.File, manager.Arguments(arguments));
            var actual = Resolve(configured, refresh());
            if (actual != null && actual.File != null && (command == null || command.SameAs(actual))) {
                var verified = probe(actual);
                if (verified.Healthy && (target == null || (verified.Version != null && verified.Version >= target))) return true;
            }
            return Continue(code == 0
                ? L("包管理器已完成，但未能确认所选 Codex CLI 可用或达到目标版本。",
                    "The package manager finished. Setup could not verify that the selected CLI is usable and meets the requested version.")
                : String.Format(L("包管理器退出码为 {0}，未能确认 Codex CLI 安装或更新。",
                    "The package manager exited with code {0}. Setup could not verify the CLI installation or update."), code), ask);
        } catch (Win32Exception) {
            return Continue(L("无法启动包管理器。", "Setup could not start the package manager."), ask);
        }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll")]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")]
    private static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder path, uint length, uint flags);

    [STAThread]
    private static int Main(string[] args)
    {
        if (IsSilent(args)) return 0;
        if (args.Contains("--lang=zh", StringComparer.OrdinalIgnoreCase)) chinese = true;
        if (args.Contains("--lang=en", StringComparer.OrdinalIgnoreCase)) chinese = false;
        try {
            string local = Environment.GetEnvironmentVariable("LOCALAPPDATA") ??
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string profile = Path.Combine(local, @"com.xiaoyou.codexbun\stable");
            Func<string> configured = () => ConfiguredEngine(
                Environment.GetEnvironmentVariable("CODEXBUN_CODEX_BINARY"), profile);
            return PrepareEngine(configured(), SearchDirectories(Environment.GetEnvironmentVariable("PATH")),
                Ask, Run, Probe, Latest, EngineUpdate, RefreshDirectories, configured) ? 0 : 1602;
        } catch (Exception) {
            MessageBox.Show(L("无法完成 Codex CLI 检查。", "Setup could not complete the Codex CLI check."),
                Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
