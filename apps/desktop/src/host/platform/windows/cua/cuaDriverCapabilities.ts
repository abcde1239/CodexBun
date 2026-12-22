import { execFile } from "node:child_process";
import { dirname, join, win32 } from "node:path";
import { promisify } from "node:util";
import { asObject } from "./cuaDriverRelease.ts";

// The isolated child only inventories tools. The Windows job ends all descendants on timeout.
const capabilityProbeSource = String.raw`
namespace CodexBun {
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using Json = System.Collections.Generic.Dictionary<string, object>;

sealed class CuaDriverProbe : IDisposable {
    const int MaxMessage = 512 * 1024;
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = MaxMessage, RecursionLimit = 32 };
    readonly Process child;
    readonly StreamReader output;
    readonly StreamWriter input;
    readonly Json serverInfo;
    int request;

    [StructLayout(LayoutKind.Sequential)]
    struct JobLimits {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits {
        public JobLimits Basic;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, int size);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    // Join BEFORE creating any child. Windows assigns descendants at creation, including
    // during an abrupt probe exit. The only job handle is non-inheritable and process-owned.
    internal static void ContainHelper() {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new InvalidOperationException();
        var limits = new ExtendedLimits { Basic = new JobLimits { Flags = 0x2000 } }; // KILL_ON_JOB_CLOSE
        if (!SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits)) ||
            !AssignProcessToJobObject(job, GetCurrentProcess())) {
            CloseHandle(job);
            throw new InvalidOperationException();
        }
        // Closing this handle ourselves would terminate the capability probe before it returns.
    }

    internal static ProcessStartInfo LaunchInfo(string path) {
        // Inventory only: text-only lists the individual tools even on packed MCP releases.
        var info = new ProcessStartInfo(path, "mcp --direct --text-only") {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetDirectoryName(path),
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
        };
        info.EnvironmentVariables.Clear();
        foreach (string name in new[] { "SystemRoot", "WINDIR", "SystemDrive", "TMP", "TEMP",
            "LOCALAPPDATA", "APPDATA", "USERPROFILE", "ProgramData", "ProgramFiles", "ProgramFiles(x86)" }) {
            var value = Environment.GetEnvironmentVariable(name);
            if (!String.IsNullOrEmpty(value)) info.EnvironmentVariables[name] = value;
        }
        info.EnvironmentVariables["CUA_DRIVER_RS_TELEMETRY_ENABLED"] = "false";
        info.EnvironmentVariables["CUA_DRIVER_RS_UPDATE_CHECK"] = "false";
        return info;
    }
    public CuaDriverProbe(string path) {
        ContainHelper();
        var utf8 = new UTF8Encoding(false, true);
        // .NET Framework creates and flushes its own stdin writer inside Process.Start.
        // A UTF-8 BOM there makes the first NDJSON frame invalid before we can write it.
        Console.InputEncoding = utf8;
        child = Process.Start(LaunchInfo(path));
        output = new StreamReader(child.StandardOutput.BaseStream, utf8, false);
        input = child.StandardInput;
        input.NewLine = "\n";
        child.StandardError.BaseStream.CopyToAsync(Stream.Null);
        var hello = Rpc("initialize", new { protocolVersion = "2025-06-18", capabilities = new Json(),
            clientInfo = new { name = "CodexBun", version = "1" } });
        serverInfo = Get(hello, "serverInfo") as Json;
        if (!Equals(Get(hello, "protocolVersion"), "2025-06-18") ||
            !Equals(Get(serverInfo, "name"), "cua-driver")) throw new InvalidDataException();
        Send(new { jsonrpc = "2.0", method = "notifications/initialized" });
    }
    public void Dispose() {
        child.Dispose(); // Job also contains all descendants and remains active until helper exit.
    }
    static object Get(Json obj, string key) {
        object value;
        return obj != null && obj.TryGetValue(key, out value) ? value : null;
    }
    void Send(object message) {
        string line = json.Serialize(message);
        if (line.Length > MaxMessage) throw new InvalidDataException();
        input.WriteLine(line);
    }
    Json Receive() {
        var line = new StringBuilder();
        while (line.Length < MaxMessage) {
            int ch = output.Read();
            if (ch < 0) throw new EndOfStreamException();
            if (ch == '\n') return (Json)json.DeserializeObject(line.ToString());
            line.Append((char)ch);
        }
        throw new InvalidDataException();
    }
    Json Rpc(string method, object args) {
        int id = ++request;
        Send(new { jsonrpc = "2.0", id = id, method = method, @params = args });
        for (int n = 0; n < 16; n++) {
            var msg = Receive();
            if (!Equals(Get(msg, "jsonrpc"), "2.0")) break;
            if (!msg.ContainsKey("id") && Get(msg, "method") is string) continue;
            if (!Equals(Get(msg, "id"), id) || msg.ContainsKey("error")) break;
            var result = Get(msg, "result") as Json;
            if (result != null) return result;
            break;
        }
        throw new InvalidDataException();
    }
    internal string DescribeTools(string version) {
        if (!Equals(Get(serverInfo, "version"), version)) throw new InvalidDataException();
        return json.Serialize(Rpc("tools/list", new Json()));
    }
}
public static class CuaDriverCapabilities {
    public static string Describe(string path, string version) {
        using (var driver = new CuaDriverProbe(path)) return driver.DescribeTools(version);
    }
}
}
`;

const exec = promisify(execFile);
const source = Buffer.from(capabilityProbeSource).toString("base64");
const script = Buffer.from(
  [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
    "$source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:CODEXBUN_PROBE_SOURCE))",
    "$driver = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:CODEXBUN_PROBE_DRIVER))",
    "Add-Type -TypeDefinition $source -ReferencedAssemblies System.dll,System.Core.dll,System.Web.Extensions.dll",
    "[Console]::WriteLine([CodexBun.CuaDriverCapabilities]::Describe($driver, $env:CODEXBUN_PROBE_VERSION))",
  ].join("\n"),
  "utf16le",
).toString("base64");

const target = { pid: 19, window_id: 21 };
const mutation = { ...target, element_token: "s00000001:3", delivery_mode: "background" };
const calls = {
  get_window_state: {
    ...target,
    include_screenshot: false,
    include_accessibility_tree: true,
    tree_format: "both",
    max_elements: 256,
  },
  click: mutation,
  set_value: { ...mutation, value: "Notes" },
};

function supportsCall(schema: unknown, args: Record<string, string | number | boolean>) {
  const input = asObject(schema);
  const properties = asObject(input.properties);
  if (
    input.type !== "object" ||
    (input.required !== undefined &&
      (!Array.isArray(input.required) ||
        input.required.some(
          (key: unknown) => typeof key !== "string" || !Object.hasOwn(args, key),
        )))
  )
    return false;
  return Object.entries(args).every(([key, value]) => {
    const field = asObject(properties[key]);
    const type = typeof value === "number" ? "integer" : typeof value;
    return (
      (field.type === type || (type === "integer" && field.type === "number")) &&
      (!Array.isArray(field.enum) || field.enum.includes(value)) &&
      (!Object.hasOwn(field, "const") || field.const === value) &&
      (typeof value !== "number" ||
        ((typeof field.minimum !== "number" || value >= field.minimum) &&
          (typeof field.maximum !== "number" || value <= field.maximum))) &&
      (typeof value !== "string" ||
        typeof field.pattern !== "string" ||
        new RegExp(field.pattern).test(value))
    );
  });
}

function declaresOutput(schema: unknown, fields: string[]): boolean {
  const output = asObject(schema);
  if (fields.every((field) => Object.hasOwn(asObject(output.properties), field))) return true;
  return (
    Array.isArray(output.anyOf) && output.anyOf.some((branch) => declaresOutput(branch, fields))
  );
}

export function verifyCuaDriverTools(value: unknown) {
  const { tools, nextCursor } = asObject(value);
  if (!Array.isArray(tools) || nextCursor) throw new Error("Incomplete cua-driver tool list.");
  const fields = {
    get_window_state: [
      "pid",
      "window_id",
      "snapshot_id",
      "tree_markdown",
      "elements",
      "elements_complete",
      "element_count",
      "truncated",
    ],
    click: ["route", "delivery", "effect"],
    set_value: ["route", "delivery", "effect"],
  };
  for (const name of Object.keys(calls) as (keyof typeof calls)[]) {
    const matching = tools.map(asObject).filter((tool) => tool.name === name);
    if (
      matching.length !== 1 ||
      !supportsCall(matching[0].inputSchema, calls[name]) ||
      !declaresOutput(matching[0].outputSchema, fields[name])
    )
      throw new Error("Incompatible cua-driver tool schema: " + name + ".");
  }
}

export async function probeCuaDriver(driver: string, version: string, signal: AbortSignal) {
  const system = process.env.SystemRoot;
  if (!system || !/^[a-z]:\\/i.test(system) || win32.resolve(system) !== system)
    throw new Error("Expected a Windows system directory for the cua-driver capability check.");
  const shell = join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const env: NodeJS.ProcessEnv = {
    SystemRoot: system,
    WINDIR: system,
    CODEXBUN_PROBE_DRIVER: Buffer.from(driver).toString("base64"),
    CODEXBUN_PROBE_SOURCE: source,
    CODEXBUN_PROBE_VERSION: version,
  };
  for (const key of [
    "SystemDrive",
    "TEMP",
    "TMP",
    "LOCALAPPDATA",
    "APPDATA",
    "USERPROFILE",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const { stdout } = await exec(
    shell,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-MTA", "-EncodedCommand", script],
    {
      cwd: dirname(shell),
      env,
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    },
  );
  const inventory: unknown = JSON.parse(stdout);
  verifyCuaDriverTools(inventory);
}
