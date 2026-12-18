using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class EngineFixture
{
    private static string self = typeof(EngineFixture).Assembly.Location;
    private static int assertions;

    private static void Check(bool value, string description)
    {
        if (!value) throw new Exception(description);
        assertions++;
    }

    private static void Write(string file, string contents)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(file));
        File.WriteAllText(file, contents);
    }

    private static int FakeCli(string mode, string command)
    {
        if (Environment.GetEnvironmentVariable("CODEX_HOME") != Directory.GetCurrentDirectory()) return 3;
        if (mode == "timeout") { Thread.Sleep(30000); return 4; }
        if (mode == "flood") {
            Console.Write(new string('x', 100000));
            return 0;
        }
        if (command == "--version") {
            if (mode == "versionless") return 5;
            Console.WriteLine("codex-cli 0.120.0");
            return 0;
        }
        var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false), false);
        string initialize = input.ReadLine();
        if (command != "app-server" || initialize == null || !initialize.StartsWith("{", StringComparison.Ordinal) ||
            !initialize.Contains("\"method\":\"initialize\"")) return 6;
        Console.WriteLine("{\"method\":\"notice\"}");
        Console.WriteLine("{\"id\":1,\"result\":{\"userAgent\":\"fixture\"}}");
        if (input.ReadLine() != "{\"method\":\"initialized\"}" ||
            !input.ReadLine().Contains("\"method\":\"config/read\"")) return 7;
        Console.WriteLine(mode == "broken"
            ? "{\"id\":2,\"result\":{\"config\":[]}}"
            : "{\"id\":2,\"result\":{\"config\":{}}}");
        // Production guarantees that the probe does not outlive the installer check.
        Thread.Sleep(30000);
        return 0;
    }

    private static void ProbeChecks(string root)
    {
        foreach (string mode in new[] { "good", "versionless", "broken", "flood", "timeout" }) {
            string name = "codexbun-fixture-" + mode;
            string executable = Path.Combine(root, name + ".exe");
            File.Copy(self, executable);
            var clock = Stopwatch.StartNew();
            var result = Setup.Probe(new Setup.Command(executable));
            Check(result.Healthy == (mode == "good" || mode == "versionless"), "RPC health " + mode);
            Check(result.Reported == (mode == "good" || mode == "broken" ? "0.120.0" : null),
                "version independent of health " + mode);
            Check(clock.ElapsedMilliseconds < (mode == "timeout" ? 14000 : 5000), "bounded probe " + mode);
            Check(Process.GetProcessesByName(name).All(p => {
                using (p) return !String.Equals(p.MainModule.FileName, executable, StringComparison.OrdinalIgnoreCase);
            }), "probe process left running " + mode);
        }
    }

    private sealed class Plan
    {
        internal int Prompts, Writes, Checks, Lookups;
        internal string Arguments, Executable;
        internal Version Latest = new Version(0, 174, 0);
        internal DialogResult Choice = DialogResult.No, Acknowledge = DialogResult.OK;
        internal Setup.Engine Health = new Setup.Engine(true, "codex-cli 0.120.0");
        internal Action Consent, Change;
        internal Setup.Command Manager;
        internal string Configured;
        internal string LastMessage;
        internal int ExitCode;

        internal bool Run(string configured, string[] directories)
        {
            Configured = configured;
            return Setup.PrepareEngine(configured, directories, (message, buttons) => {
                Prompts++;
                LastMessage = message;
                if (buttons != MessageBoxButtons.YesNoCancel) return Acknowledge;
                if (Consent != null) Consent();
                return Choice;
            }, (file, args) => {
                Writes++;
                Executable = file;
                Arguments = args;
                if (Change != null) Change();
                return ExitCode;
            }, cmd => {
                Checks++;
                return cmd.File == null ? new Setup.Engine(false, null) : Health;
            }, () => {
                Lookups++;
                return Latest;
            }, (command, dirs) => Manager ?? Setup.EngineUpdate(command, dirs), () => directories, () => Configured);
        }
    }

    private static void Decisions(string root)
    {
        string native = Path.Combine(root, @"native\codex.exe");
        string custom = Path.Combine(root, "codexbun-fixture-good.exe");
        string missing = Path.Combine(root, "missing.exe");
        Write(native, "");
        string[] dirs = { Path.GetDirectoryName(native), root };
        string winget = Path.Combine(root, "winget.exe");
        Write(winget, "");

        var plan = new Plan { Choice = DialogResult.Yes };
        Check(plan.Run(custom, dirs) && plan.Prompts == 0 && plan.Writes == 0 && plan.Lookups == 0, "custom override");
        plan = new Plan { Health = new Setup.Engine(true, null) };
        Check(plan.Run(custom, dirs) && plan.Prompts == 0 && plan.Lookups == 0, "versionless custom");
        Check(plan.Run(null, dirs) && plan.Prompts == 0 && plan.Lookups == 0, "versionless PATH");
        plan = new Plan { Choice = DialogResult.Yes };
        Check(plan.Run(missing, dirs) && plan.Prompts == 1 && plan.Writes == 0 && plan.Lookups == 0, "broken override");
        plan = new Plan { Acknowledge = DialogResult.Cancel };
        Check(!plan.Run("relative.exe", dirs) && plan.Writes == 0, "relative override");
        plan = new Plan { Health = new Setup.Engine(false, "codex-cli 0.172.0") };
        Check(plan.Run(null, dirs) && plan.Prompts == 1 && plan.Lookups == 0 && plan.Writes == 0, "unhealthy baseline");

        plan = new Plan { Latest = null };
        Check(plan.Run(null, dirs) && plan.Prompts == 0 && plan.Writes == 0 && plan.Lookups == 1, "offline retains healthy older engine");
        plan = new Plan { Latest = new Version(0, 120, 0) };
        Check(plan.Run(null, dirs) && plan.Prompts == 0 && plan.Writes == 0, "current engine");
        plan = new Plan { Health = new Setup.Engine(true, "codex-cli 1.1.0-alpha.1+custom") };
        Check(plan.Run(null, dirs) && plan.Prompts == 0 && plan.Writes == 0, "newer pre-release is retained");
        plan = new Plan { Choice = DialogResult.Yes };
        Check(plan.Run(null, dirs) && plan.Prompts == 1 && plan.Writes == 0, "unmanaged native never globally upgraded");

        string prefix = Path.Combine(root, "npm prefix");
        string npmHome = Path.Combine(root, "node home");
        string npm = Path.Combine(npmHome, @"node_modules\npm\bin\npm-cli.js");
        string node = Path.Combine(npmHome, "node.exe");
        Write(Path.Combine(prefix, "codex.cmd"), "");
        string entry = Path.Combine(prefix, @"node_modules\@openai\codex\bin\codex.js");
        Write(entry, "");
        Write(Path.Combine(prefix, @"node_modules\@openai\codex\package.json"), "{\"name\":\"@openai/codex\"}");
        Write(npm, "");
        Write(node, "");
        dirs = new[] { prefix, npmHome, root };
        var selected = Setup.Resolve(null, dirs);
        Check(selected.File == node && selected.Entry == entry, "npm starts Node and the JS entry");
        Check(Setup.Resolve(null, new[] { prefix, Path.GetDirectoryName(native) }).File == null, "missing Node does not fall through");
        Write(Path.Combine(prefix, "node.exe"), "");
        Check(Setup.Resolve(null, new[] { npmHome, prefix }).File == Path.Combine(prefix, "node.exe"), "same-directory Node wins");
        File.Delete(Path.Combine(prefix, "node.exe"));
        plan = new Plan();
        Check(plan.Run(null, dirs) && plan.Prompts == 1 && plan.Writes == 0 && plan.LastMessage.Contains("0.174.0"),
            "older healthy version offers an optional update");
        plan = new Plan { Choice = DialogResult.Cancel };
        Check(!plan.Run(null, dirs) && plan.Writes == 0, "cancel does not update");
        plan = new Plan { Choice = DialogResult.Yes };
        plan.Change = () => plan.Health = new Setup.Engine(true, "codex-cli 0.174.0");
        Check(plan.Run(null, dirs) && plan.Writes == 1 && plan.Checks == 3 && plan.Executable == node &&
            plan.Arguments.Contains("\"" + npm + "\" install --global --prefix \"" + prefix + "\"") &&
            plan.Arguments.EndsWith("@openai/codex@0.174.0"), "consent pins the npm target to the selected prefix and checks it");
        plan = new Plan { Choice = DialogResult.Yes };
        plan.Consent = () => plan.Health = new Setup.Engine(true, "codex-cli 0.175.0");
        Check(plan.Run(null, dirs) && plan.Writes == 0, "version advanced while prompt open");
        plan = new Plan { Choice = DialogResult.Yes };
        plan.Consent = () => plan.Configured = custom;
        Check(plan.Run(null, dirs) && plan.Writes == 0, "override selected while prompt open");
        plan = new Plan { Choice = DialogResult.Yes, Acknowledge = DialogResult.Cancel };
        plan.Change = () => plan.Health = new Setup.Engine(true, null);
        Check(!plan.Run(null, dirs) && plan.Writes == 1 && plan.Prompts == 2, "versionless result cannot verify update");
        plan = new Plan { Choice = DialogResult.Yes, Acknowledge = DialogResult.Cancel };
        Check(!plan.Run(null, dirs) && plan.Prompts == 2 && plan.Writes == 1, "exit code zero cannot verify an unchanged CLI");
        plan = new Plan {
            Choice = DialogResult.Yes,
            Acknowledge = DialogResult.Cancel,
            Manager = new Setup.Command(winget, scope: "user"),
            ExitCode = 1
        };
        Check(!plan.Run(null, new[] { Path.GetDirectoryName(native), root }) &&
            plan.Prompts == 2 && plan.Writes == 1 && plan.Executable == winget &&
            plan.Arguments == "upgrade --exact --id OpenAI.Codex --source winget --scope user --version 0.174.0 --disable-interactivity",
            "consent pins the WinGet package, source, scope and version and reports failure");

        string[] missingDirs = { root, npmHome };
        plan = new Plan { Choice = DialogResult.No };
        Check(plan.Run(null, missingDirs) && plan.Writes == 0 && plan.Lookups == 0, "missing CLI decline");
        plan = new Plan { Choice = DialogResult.Yes };
        plan.Change = () => Write(Path.Combine(root, "codex.exe"), "");
        Check(plan.Run(null, missingDirs) && plan.Writes == 1 && plan.Executable == winget &&
            plan.Arguments.Contains("--no-upgrade"), "missing CLI with consent uses WinGet");
        File.Delete(Path.Combine(root, "codex.exe"));
        File.Delete(winget);
        plan = new Plan { Choice = DialogResult.Yes };
        plan.Change = () => Write(Path.Combine(root, "codex.exe"), "");
        Check(plan.Run(null, missingDirs) && plan.Writes == 1 && plan.Executable == node &&
            plan.Arguments.EndsWith("@openai/codex"), "missing CLI with consent can use npm");
    }

    private static void Metadata(string root)
    {
        string stable = "{\"name\":\"@openai/codex\",\"version\":\"0.174.0\",\"optionalDependencies\":{\"@openai/codex-win32-x64\":\"npm:@openai/codex@0.174.0-win32-x64\"}}";
        Check(Setup.StableWindowsVersion(stable) == new Version(0, 174, 0), "stable official Windows candidate");
        Check(Setup.StableWindowsVersion(stable.Replace("0.174.0", "0.174.0-beta")) == null, "prerelease is not latest stable");
        Check(Setup.StableWindowsVersion(stable.Replace("win32-x64", "linux-x64")) == null, "candidate has no Windows package");
        Check(Setup.StableWindowsVersion(stable.Replace("0.174.0-win32", "0.173.0-win32")) == null, "candidate platform version mismatch");
        Check(Setup.StableWindowsVersion("{") == null, "invalid metadata");
        Check(Setup.SearchDirectories("relative;.;\\rooted;C:driveRelative;\"" + root + "\"").SequenceEqual(new[] { root }),
            "ignore relative PATH entries");
        Check(Setup.IsSilent(new[] { "/VERYSILENT" }) && Setup.IsSilent(new[] { "--silent" }) &&
            !Setup.IsSilent(new[] { "--lang=en" }), "silent flags");
        string profile = Path.Combine(root, "profile");
        var serializer = new JavaScriptSerializer();
        string release = Guid.NewGuid().ToString();
        string managed = Path.Combine(profile, @"codex-cli-updater\versions", "0.174.0-" + release, @"bin\codex.exe");
        Write(managed, "");
        Write(Path.Combine(profile, @"codex-cli-updater\state.json"),
            serializer.Serialize(new { version = "0.174.0", releaseId = release }));
        Check(Setup.ConfiguredEngine(null, profile) == managed, "preserve active application-managed CLI");
        string custom = Path.Combine(root, "selected engine.exe");
        Write(Path.Combine(profile, "codex-cli-path.json"), serializer.Serialize(custom));
        Check(Setup.ConfiguredEngine(null, profile) == custom, "saved choice takes precedence even when missing");
        Check(Setup.ConfiguredEngine("explicit", profile) == "explicit", "environment override wins");
        string winget = Path.Combine(root, "winget");
        string link = Path.Combine(winget, @"Links\codex.exe");
        Write(link, "");
        Check(!Setup.IsWinGetEngine(new Setup.Command(link), winget), "name and directory alone do not prove WinGet owns the CLI");
    }

    private static int Main(string[] args)
    {
        if (args[0] == "app-server" || args[0] == "--version")
            return FakeCli(Path.GetFileNameWithoutExtension(self).Replace("codexbun-fixture-", ""), args[0]);
        Console.InputEncoding = Encoding.UTF8;
        if (args[0] == "--real") {
            var result = Setup.Probe(new Setup.Command(args[1], args.Length > 2 ? args[2] : null));
            Console.WriteLine("real startup probe healthy={0} version={1}", result.Healthy, result.Reported);
            return result.Healthy ? 0 : 1;
        }
        ProbeChecks(args[0]);
        Decisions(args[0]);
        Metadata(args[0]);
        Console.WriteLine("{0} engine assertions passed.", assertions);
        return 0;
    }
}
