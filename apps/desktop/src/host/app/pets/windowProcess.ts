import type { PetCard } from "./activityFeed.ts";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import type { PetActivity } from "../../../shared/app/pets.ts";
import { windowsPetSource } from "./windowWin32.ts";

const bootstrap = Buffer.from(
  `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
try {
    $source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
    Add-Type -AssemblyName WindowsBase, PresentationCore, System.Windows.Forms
    Add-Type -TypeDefinition $source -ReferencedAssemblies System, System.Drawing, System.Windows.Forms, System.Xaml, WindowsBase, PresentationCore
    [CodexBun.PetWindow]::Run(${process.pid})
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
`,
  "utf16le",
).toString("base64");

const startup = Buffer.from(windowsPetSource, "utf8").toString("base64") + "\n";
const requestTimeout = 15_000;

type Events = {
  onActivate?: () => void;
  onSettings?: () => void;
  onMute?: (key: string) => void;
  onOpen?: (key: string) => void;
  onHide: () => void;
  onPosition: (x: number, y: number) => void;
  onExit: () => void;
};

export function launchPetWindow({
  onHide,
  onPosition,
  onExit,
  onOpen,
  onActivate,
  onSettings,
  onMute,
}: Events) {
  const system = process.env.SystemRoot;
  if (process.platform !== "win32" || !system || !/^[A-Za-z]:\\/.test(system))
    throw new Error("The native desktop pet requires Windows");
  const exe = join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = spawn(
    exe,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", bootstrap],
    { cwd: dirname(exe), windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  let pending: { id: string; complete(error?: Error): void } | undefined;
  let nextId = 0;
  let stopping = false;
  let failure: Error | undefined;
  let stderr = "";

  function stop(error: Error) {
    failure ??= error;
    stopping = true;
    child.kill();
  }

  child.on("error", stop);
  child.stdin.on("error", (error) => {
    if (!stopping) stop(error);
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-4096);
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on("line", (line) => {
    const [type, value, detail] = line.split(" ");
    if (line === "activate") onActivate?.();
    else if (line === "settings") onSettings?.();
    else if (type === "mute" && /^[a-f0-9-]{36}$/.test(value)) onMute?.(value);
    else if (type === "open" && /^[a-f0-9-]{36}$/.test(value)) onOpen?.(value);
    else if (type === "dismissed") {
      onHide();
    } else if (type === "position" && /^-?\d+$/.test(value) && /^-?\d+$/.test(detail)) {
      onPosition(Number(value), Number(detail));
    } else if (pending && value === pending.id) {
      if (type === "ok") pending.complete();
      if (type === "error")
        pending.complete(new Error(Buffer.from(detail, "base64").toString("utf8")));
    }
  });
  const exited = new Promise<void>((resolve) => {
    child.once("close", () => {
      lines.close();
      stopping = true;
      onExit();
      pending?.complete(failure ?? new Error(stderr.trim() || "Native desktop pet exited"));
      resolve();
    });
  });
  child.stdin.write(startup);

  return {
    request(command: string) {
      if (stopping || pending)
        return Promise.reject(new Error("Native desktop pet is unavailable"));
      return new Promise<void>((resolve, reject) => {
        const id = String(++nextId);
        const timer = setTimeout(
          () => stop(new Error("Native desktop pet did not respond")),
          requestTimeout,
        );
        pending = {
          id,
          complete(error) {
            clearTimeout(timer);
            pending = undefined;
            if (error) reject(error);
            else resolve();
          },
        };
        child.stdin.write(`${id} ${command}\n`);
      });
    },
    cards(cards: PetCard[]) {
      if (stopping) return;
      const encode = (text: string) => Buffer.from(text, "utf8").toString("base64");
      const fields = cards.map((card) =>
        [
          card.key,
          card.status,
          encode(card.title),
          encode(card.detail),
          card.kind ?? "status",
        ].join(","),
      );
      child.stdin.write("0 cards " + fields.join(" ") + "\n");
    },
    activity(state: PetActivity) {
      if (!stopping) child.stdin.write(`0 activity ${state}\n`);
    },
    async close() {
      stopping = true;
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 3000);
      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
