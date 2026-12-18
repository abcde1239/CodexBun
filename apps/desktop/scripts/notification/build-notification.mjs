import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const output =
  process.argv[2] ??
  fileURLToPath(new URL("../../build/notification-activate.exe", import.meta.url));
mkdirSync(dirname(output), { recursive: true });
execFileSync(join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"), [
  "/nologo",
  "/target:winexe",
  "/platform:x64",
  "/optimize+",
  "/out:" + output,
  fileURLToPath(new URL("./NotificationActivate.cs", import.meta.url)),
]);
