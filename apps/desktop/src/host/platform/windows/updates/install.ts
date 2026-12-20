import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export async function launchVerifiedUpdate(installer: string) {
  const root = resolve(dirname(process.execPath), "..");
  if (process.platform !== "win32" || !existsSync(join(root, "bin", "launcher.exe")))
    throw Error("Missing CodexBun installation");
  // Start the signed-release installer first. Its PrepareToInstall waits for normal host shutdown.
  const child = spawn(
    installer,
    [
      "/SILENT",
      "/NORESTART",
      "/NOCLOSEAPPLICATIONS",
      "/NORESTARTAPPLICATIONS",
      `/DIR=${root}`,
      `/CODEXBUNUPDATE=${process.pid}`,
    ],
    { cwd: dirname(installer), detached: true, stdio: "ignore", windowsHide: false },
  );
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
