import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, vi } from "vite-plus/test";
import {
  externalThreadWriter,
  trackThreadWriter,
  checkThreadWriter,
} from "@host/codex/threads/threadWriter";

test.runIf(process.platform === "win32")(
  "a real writer blocks resume; a stale marker or local recorder does not",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "thread-writer-"));
    const id = randomUUID();
    const dir = join(home, "thread-writer-locks");
    const path = join(dir, `${id}.lock`);
    vi.stubEnv("CODEX_HOME", home);
    try {
      await mkdir(dir);
      expect(await externalThreadWriter(id)).toBe(false);
      expect(await externalThreadWriter("../other")).toBeNull();
      await writeFile(path, "");
      const child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `$ErrorActionPreference='Stop';$f=[IO.File]::Open($env:TEST_LOCK,'Open','ReadWrite','ReadWrite');try{$f.Lock(0,1);[Console]::WriteLine('ready');[Console]::ReadLine()|Out-Null}finally{$f.Dispose()}`,
        ],
        { windowsHide: true, env: { ...process.env, TEST_LOCK: path } },
      );
      const exit = once(child, "exit");
      try {
        await Promise.race([
          once(child.stdout, "data"),
          exit.then(() => {
            throw Error("writer exited early");
          }),
        ]);
        expect(await externalThreadWriter(id)).toBe(true);
        await expect(checkThreadWriter(id)).rejects.toThrow("其他应用");
        const release = trackThreadWriter(id);
        try {
          expect(await externalThreadWriter(id)).toBe(false);
        } finally {
          release();
        }
        expect(await externalThreadWriter(id)).toBe(true);
      } finally {
        child.stdin.end("\n");
        await exit;
      }
      expect(await externalThreadWriter(id)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      await rm(home, { force: true, recursive: true });
    }
  },
  15000,
);
