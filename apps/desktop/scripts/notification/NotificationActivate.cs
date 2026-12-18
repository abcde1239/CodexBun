using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;

internal static class NotificationActivate
{
    private const string Prefix = "codexbun-notice://notice/";

    private static int Main(string[] args)
    {
        Guid id;
        if (args.Length != 1 || !args[0].StartsWith(Prefix, StringComparison.Ordinal) ||
            !Guid.TryParseExact(args[0].Substring(Prefix.Length), "D", out id) ||
            args[0] != Prefix + id.ToString("D"))
            return 1;

        try
        {
            string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (String.IsNullOrEmpty(local)) return 1;
            string directory = Path.Combine(local, "CodexBun", "notice-activation");
            Directory.CreateDirectory(directory);
            string receipt = Path.Combine(directory, Guid.NewGuid().ToString("D"));
            long at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            string json = "{\"uri\":\"" + args[0] + "\",\"at\":" + at.ToString(CultureInfo.InvariantCulture) + "}";
            using (var stream = new FileStream(receipt + ".tmp", FileMode.CreateNew, FileAccess.Write, FileShare.None))
            using (var writer = new StreamWriter(stream, new UTF8Encoding(false)))
                writer.Write(json);
            File.Move(receipt + ".tmp", receipt + ".json");

            string bin = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "bin"));
            using (Process.Start(new ProcessStartInfo(Path.Combine(bin, "launcher.exe")) {
                WorkingDirectory = bin, UseShellExecute = false, CreateNoWindow = true
            })) { }
            return 0;
        }
        catch (Exception) { return 1; }
    }
}
