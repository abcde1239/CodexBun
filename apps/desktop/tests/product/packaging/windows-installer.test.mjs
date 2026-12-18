import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

const iscc =
  process.platform === "win32" &&
  [
    process.env.ISCC,
    "D:/DevSetup/InnoSetup/ISCC.exe",
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs/Inno Setup 6/ISCC.exe"),
    process.env["ProgramFiles(x86)"] &&
      join(process.env["ProgramFiles(x86)"], "Inno Setup 6/ISCC.exe"),
  ].find((file) => file && existsSync(file));
const installer = new URL("../../../scripts/windows-installer/", import.meta.url);
const productIcon = fileURLToPath(new URL("../../../public/app.ico", import.meta.url));
const silent = ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/NOCANCEL"];
const compiler =
  process.env.SystemRoot &&
  join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe");

function isolateInstaller(source, id, deferredDir, userData) {
  const productionRunKey = String.raw`Software\Microsoft\Windows\CurrentVersion\Run`;
  const productionHandoff = String.raw`{localappdata}\CodexBun\Installer`;
  // Redirect every app, shortcut, registry, and handoff location before executing Setup.
  const fixture = source
    .replace("AppName=CodexBun", `AppName=${id}`)
    .replace("DefaultGroupName=CodexBun", `DefaultGroupName=${id}`)
    .replaceAll("com.xiaoyou.codexbun.windows", id)
    .replaceAll(String.raw`Software\Classes`, `Software\\${id}\\Classes`)
    .replaceAll(productionRunKey, `Software\\${id}\\Run`)
    .replaceAll(productionHandoff, deferredDir)
    .replace(String.raw`{localappdata}\Programs\CodexBun`, String.raw`{src}\fixture app`)
    .replace(String.raw`{localappdata}\com.xiaoyou.codexbun\stable`, userData)
    .replace(String.raw`{group}\CodexBun`, String.raw`{app}\shortcuts\Start-CodexBun`)
    .replace(String.raw`{userdesktop}\CodexBun`, String.raw`{app}\shortcuts\Desktop-CodexBun`)
    .replace("OutputBaseFilename=CodexBun-Windows-x64-Setup", "OutputBaseFilename=fixture-setup");
  for (const productionPath of [
    productionRunKey,
    productionHandoff,
    String.raw`Software\Classes`,
    "{userdesktop}",
    "{group}",
    "{localappdata}",
    "AppId=com.xiaoyou.codexbun.windows",
  ]) {
    expect(fixture.includes(productionPath), productionPath).toBe(false);
  }

  // Exercise the actual post-copy inventory and checklist in a silent fixture. Substitute
  // only the modal click so the independent engine helper never runs in this suite.
  const instrumented = fixture
    .replace(
      "  if not WizardSilent then begin\n    DeferredDirectory",
      "  if not WizardSilent or (ExpandConstant('{param:ExerciseDeferred|}') = '1') then begin\n    DeferredDirectory",
    )
    .replace(
      "  if WizardSilent then Exit;\n  InventoryProgress.Show();",
      "  if WizardSilent and (ExpandConstant('{param:ExerciseDeferred|}') <> '1') then Exit;\n  InventoryProgress.Show();",
    )
    .replace(
      "        Count := GetArrayLength(Consents);",
      `        Log('Fixture offer: ' + Choices.ItemCaption[Choices.Items.Count - 1]);
        if Choices.Checked[Choices.Items.Count - 1] then RaiseException('Offer was preselected.');
$&`,
    )
    .replace(
      "    if Form.ShowModal() <> mrOk then Exit;",
      `    if ManualPdfUpdate <> '' then Log('Fixture manual update: ' + ManualPdfUpdate);
    if ExpandConstant('{param:FixtureChoices|}') = 'skip' then Exit;
    for Index := 0 to Choices.Items.Count - 1 do begin
      if ExpandConstant('{param:FixtureChoices|}') = 'all' then Choices.Checked[Index] := True;
      if (ExpandConstant('{param:FixtureChoices|}') = 'pdf') and
        (Pos('"id":"pdf"', Consents[Index]) > 0) then Choices.Checked[Index] := True;
    end;`,
    )
    .replace("  ReadOK: Boolean;", "  ReadOK: Boolean;\n  FixtureLease: THandle;")
    .replace(
      "  if not CommitDeferredComponents(Components) then begin",
      `  FixtureLease := THandle(-1);
  if ExpandConstant('{param:FixtureLease|}') = '1' then
    FixtureLease := CreateFile(AddBackslash(DeferredDirectory) + 'component-processing.lock',
      ComponentLeaseAccess, 0, 0, OpenAlways, DeleteOnClose, 0);
  try
  $&`,
    )
    .replace(
      "      SuppressibleMsgBox(CustomMessage('DeferredComponentsWriteFailed'), mbInformation, MB_OK, IDOK);\n  end;",
      `$&
  finally
    if FixtureLease <> THandle(-1) then CloseHandle(FixtureLease);
  end;`,
    );
  expect(instrumented).not.toContain("if Form.ShowModal()");
  return instrumented;
}

function run(executable, args, options = {}) {
  return execFileSync(executable, args, {
    encoding: "utf8",
    timeout: 20_000,
    windowsHide: true,
    ...options,
  });
}

test.skipIf(!iscc || !compiler || !existsSync(compiler))(
  "installs, upgrades and uninstalls with per-user startup and deferred component choices",
  () => {
    const temp = realpathSync(tmpdir());
    const prefix = "codexbun-inno-fixture-";
    const root = mkdtempSync(join(temp, prefix));
    const id = `CodexBunInstallerFixture-${randomUUID()}`;
    const fixtureKey = `HKCU\\Software\\${id}`;
    const runKey = String.raw`${fixtureKey}\Run`;
    const commandKey = String.raw`${fixtureKey}\Classes\codexbun-notice\shell\open\command`;
    // A user-picked directory need not end in the product name.
    const appDir = join(root, "fixture app", "custom name");
    const deferredDir = join(root, "deferred 目录");
    const userData = join(root, "fixture user data");
    const probeLog = join(userData, "invocations");
    const pending = join(deferredDir, "pending-components.json");
    const setup = join(root, "fixture-setup.exe");
    const uninstaller = join(appDir, "unins000.exe");
    const startup = () => spawnSync("reg.exe", ["query", runKey, "/v", id], { encoding: "utf8" });
    let pass = 0;
    const install = (args = []) => {
      const log = join(root, `setup-${++pass}.log`);
      try {
        run(setup, [...silent, "/LANG=en", `/DIR=${appDir}`, `/LOG=${log}`, ...args]);
      } catch (error) {
        throw new Error(
          `Fixture setup failed.\n${existsSync(log) ? readFileSync(log, "utf8") : ""}`,
          {
            cause: error,
          },
        );
      }
      return readFileSync(log, "utf8");
    };
    const checkRequest = (components) => {
      const contents = readFileSync(pending);
      expect(contents.every((byte) => byte < 128)).toBe(true);
      expect(JSON.parse(contents.toString())).toEqual({
        version: 2,
        requestId: expect.stringMatching(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i),
        components,
      });
      return contents.toString();
    };
    const setInventory = (components) =>
      writeFileSync(join(userData, "response"), JSON.stringify({ version: 1, components }));
    const probeCount = () =>
      existsSync(probeLog) ? readFileSync(probeLog, "utf8").trim().split(/\r?\n/).length : 0;

    try {
      const source = readFileSync(new URL("setup.iss", installer), "utf8").replaceAll("\r\n", "\n");
      const script = join(root, "fixture.iss");
      const bin = join(root, "CodexBun", "bin");
      const resources = join(root, "CodexBun", "Resources", "app");
      mkdirSync(bin, { recursive: true });
      mkdirSync(resources, { recursive: true });
      mkdirSync(userData);
      writeFileSync(join(bin, "launcher.exe"), "fixture payload");
      writeFileSync(join(root, "CheckEngine.exe"), "never executed");
      writeFileSync(join(resources, "installer-inventory.js"), "fixture inventory marker");
      const probeSource = join(root, "FixtureInventory.cs");
      writeFileSync(
        probeSource,
        `
using System;
using System.IO;
class FixtureInventory {
    static int Main(string[] args) {
        if (args.Length != 4 || args[0] != "--no-env-file" || !File.Exists(args[1]) ||
            args[2] != "--user-data" || !Directory.Exists(args[3])) return 1;
        File.AppendAllText(Path.Combine(args[3], "invocations"), "probe\\n");
        var replacement = Path.Combine(args[3], "concurrent-request");
        if (File.Exists(replacement)) {
            var pending = Path.Combine(Directory.GetParent(args[3]).FullName,
                "deferred 目录", "pending-components.json");
            File.Replace(replacement, pending, null);
        }
        Console.WriteLine(File.ReadAllText(Path.Combine(args[3], "response")));
        return 0;
    }
}`,
      );
      run(compiler, [
        "/nologo",
        "/target:exe",
        "/codepage:65001",
        `/out:${join(bin, "bun.exe")}`,
        probeSource,
      ]);
      writeFileSync(script, isolateInstaller(source, id, deferredDir, userData), "utf8");
      writeFileSync(
        join(root, "ChineseSimplified.isl"),
        readFileSync(new URL("ChineseSimplified.isl", installer)),
      );
      const compile = (version) =>
        run(iscc, [
          "/Qp",
          `/DStage=${root}`,
          `/DAppVersion=${version}`,
          `/DProductIcon=${productIcon}`,
          script,
        ]);
      compile("0.0.1");

      setInventory({
        "cua-driver": { status: "missing" },
        cloudflared: { status: "missing" },
        pdf: { status: "missing" },
      });
      const fresh = install(["/ExerciseDeferred=1", "/FixtureChoices=pdf"]);
      expect(fresh.match(/Fixture offer:/g)).toHaveLength(3);
      expect(fresh).not.toContain("Windows Desktop");
      expect(fresh).toContain("Fixture offer: PDF (document tools) — Install");
      expect(fresh).toContain(
        "Fixture offer: cloudflared (temporary tunnel for connected devices) — Install",
      );
      expect(fresh).not.toMatch(/Fixture offer: .*\b(?:Word|Excel|PowerPoint|Office)\b/i);
      expect(probeCount()).toBe(1);
      expect(startup().status).toBe(1);
      const first = checkRequest([{ id: "pdf", action: "install" }]);

      install(["/TASKS=loginautostart", "/FixtureChoices=all"]);
      const expectedLauncher = `"${join(appDir, "bin", "launcher.exe")}"`;
      expect(startup().stdout).toContain(expectedLauncher);
      expect(readFileSync(pending, "utf8")).toBe(first);
      expect(probeCount()).toBe(1);

      compile("0.0.2");
      setInventory({
        "cua-driver": {
          status: "compatible",
          installedVersion: "0.52.0",
          availableVersion: "0.53.0",
        },
        cloudflared: {
          status: "incompatible",
          installedVersion: "2025.1.0",
          availableVersion: "2026.1.0",
        },
        pdf: { status: "unknown" },
      });
      const upgrade = install(["/ExerciseDeferred=1", "/FixtureChoices=all"]);
      expect(upgrade.match(/Fixture offer:/g)).toHaveLength(2);
      expect(upgrade).toContain(
        "Fixture offer: cua-driver (computer use driver) — Update 0.52.0 to 0.53.0",
      );
      expect(upgrade).toContain(
        "Fixture offer: cloudflared (temporary tunnel for connected devices) — Repair 2025.1.0 with 2026.1.0",
      );
      expect(probeCount()).toBe(2);
      expect(startup().stdout).toContain(expectedLauncher);
      const second = checkRequest([
        { id: "cua-driver", action: "update", fromVersion: "0.52.0", targetVersion: "0.53.0" },
        { id: "cloudflared", action: "repair", fromVersion: "2025.1.0", targetVersion: "2026.1.0" },
      ]);
      expect(second).not.toBe(first);
      expect(readdirSync(deferredDir)).toEqual(["pending-components.json"]);

      setInventory({
        "cua-driver": { status: "compatible", installedVersion: "0.53.0" },
        cloudflared: { status: "incompatible" },
        pdf: { status: "compatible", installedVersion: "2.0.0" },
      });
      const repeat = install(["/TASKS=desktopicon", "/ExerciseDeferred=1", "/FixtureChoices=all"]);
      expect(repeat).not.toContain("Fixture offer:");
      expect(probeCount()).toBe(3);
      expect(startup().status).toBe(1);
      expect(existsSync(pending)).toBe(false);

      setInventory({
        "cua-driver": { status: "incompatible", availableVersion: "2.0.0" },
        pdf: {
          status: "compatible",
          installedVersion: "1.0.0",
          availableVersion: "2.1.0",
          updateMode: "plugin-market",
        },
      });
      writeFileSync(pending, second);
      const unchecked = install(["/ExerciseDeferred=1"]);
      expect(unchecked).toContain(
        "Fixture offer: cua-driver (computer use driver) — Repair with 2.0.0",
      );
      expect(unchecked).toContain(
        "Fixture manual update: PDF (document tools) has an update from 1.0.0 to 2.1.0",
      );
      expect(unchecked).not.toContain("Fixture offer: PDF");
      expect(existsSync(pending)).toBe(false);

      setInventory({
        pdf: {
          status: "compatible",
          installedVersion: "1.0.0",
          availableVersion: "2.1.0",
          updateMode: "plugin-market",
        },
      });
      const manual = install(["/ExerciseDeferred=1", "/FixtureChoices=all"]);
      expect(manual).toContain("Search for PDF and choose Update");
      expect(manual).not.toContain("Fixture offer:");
      expect(existsSync(pending)).toBe(false);

      writeFileSync(pending, second);
      install(["/ExerciseDeferred=1", "/FixtureChoices=skip"]);
      expect(existsSync(pending)).toBe(false);

      writeFileSync(pending, second);
      const concurrent = JSON.stringify({
        version: 2,
        requestId: randomUUID(),
        components: [{ id: "cua-driver", action: "install" }],
      });
      writeFileSync(join(userData, "concurrent-request"), concurrent);
      install(["/ExerciseDeferred=1", "/FixtureChoices=skip"]);
      expect(readFileSync(pending, "utf8")).toBe(concurrent);

      const leased = install(["/ExerciseDeferred=1", "/FixtureChoices=skip", "/FixtureLease=1"]);
      expect(leased).toContain("The request or lease may have changed.");
      expect(readFileSync(pending, "utf8")).toBe(concurrent);
      expect(readdirSync(deferredDir)).toEqual(["pending-components.json"]);

      const backup = join(deferredDir, "fixture-backup.json");
      setInventory({ pdf: { status: "missing" } });
      renameSync(pending, backup);
      mkdirSync(pending);
      expect(install(["/ExerciseDeferred=1", "/FixtureChoices=all"])).toContain(
        "Could not commit deferred component selections.",
      );
      expect(readdirSync(deferredDir).sort()).toEqual([
        "fixture-backup.json",
        "pending-components.json",
      ]);
      rmdirSync(pending);
      renameSync(backup, pending);

      setInventory({ pdf: { status: "incompatible", availableVersion: '2.0.0"invalid' } });
      const malformed = install(["/ExerciseDeferred=1", "/FixtureChoices=all"]);
      expect(malformed).toContain("Optional component inventory was unavailable or invalid.");
      expect(malformed).not.toContain("Fixture offer:");
      expect(existsSync(pending)).toBe(false);

      const userConfig = join(deferredDir, "user-config.json");
      writeFileSync(userConfig, "fixture user data");
      writeFileSync(pending, concurrent);
      install(["/TASKS=loginautostart"]);
      expect(startup().stdout).toContain(expectedLauncher);
      expect(readFileSync(pending, "utf8")).toBe(concurrent);
      run("reg.exe", ["add", runKey, "/v", "Unrelated", "/d", "keep", "/f"]);
      const foreign = `"${join(root, "other", "Resources/app/notification-activate.exe")}" "%1"`;
      run("reg.exe", ["add", commandKey, "/ve", "/d", foreign, "/f"]);
      expect(() => install()).toThrow(/already registered to another application/);
      run(uninstaller, silent);
      expect(run("reg.exe", ["query", commandKey, "/ve"])).toContain(foreign);
      expect(startup().status).toBe(1);
      expect(run("reg.exe", ["query", runKey, "/v", "Unrelated"])).toContain("keep");
      expect(existsSync(pending)).toBe(false);
      expect(readFileSync(userConfig, "utf8")).toBe("fixture user data");
    } finally {
      if (existsSync(uninstaller)) spawnSync(uninstaller, silent, { timeout: 20_000 });
      spawnSync("reg.exe", ["delete", fixtureKey, "/f"], { windowsHide: true });
      const resolved = realpathSync(root);
      expect(dirname(resolved)).toBe(temp);
      expect(basename(resolved).startsWith(prefix)).toBe(true);
      rmSync(resolved, { recursive: true, force: true, maxRetries: 4 });
    }
  },
  90_000,
);
