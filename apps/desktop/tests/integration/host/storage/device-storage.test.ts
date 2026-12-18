import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { measureDeviceStorage } from "@host/workspace/localChat/deviceStorage";

test("measures each owned directory and SQLite sidecars without traversing project links", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-storage-")));
  const app = join(root, "app"),
    engine = join(root, "engine"),
    project = join(root, "project");
  try {
    mkdirSync(join(engine, "sessions", "2026"), { recursive: true });
    mkdirSync(join(app, "local-chats"), { recursive: true });
    mkdirSync(project);
    writeFileSync(join(project, "private"), "outside");
    symlinkSync(
      project,
      join(app, "local-chats", "link"),
      process.platform === "win32" ? "junction" : "dir",
    );
    writeFileSync(join(engine, "sessions", "2026", "turn.jsonl"), "12345");
    writeFileSync(join(app, "usage.sqlite"), "123");
    writeFileSync(join(app, "usage.sqlite-wal"), "45");
    writeFileSync(join(app, "unrelated"), "ignored");
    const archive = join(engine, "archived_sessions");
    mkdirSync(archive);
    for (const [name, age] of [
      ["rollout-old.jsonl", 200],
      ["rollout-mid.jsonl", 48],
      ["rollout-new.jsonl", 1],
      ["notes.txt", 200],
    ] as const) {
      const path = join(archive, name);
      writeFileSync(path, "123");
      const when = (Date.now() - age * 86400000) / 1000;
      utimesSync(path, when, when);
    }
    mkdirSync(join(engine, "worktrees"));
    writeFileSync(join(engine, "worktrees", "file"), "ab");
    mkdirSync(join(app, "worktrees"));
    writeFileSync(join(app, "worktrees", "managed-file"), "xyz");
    mkdirSync(join(app, "worktree-recovery", "snapshots"), { recursive: true });
    writeFileSync(join(app, "worktree-recovery", "snapshots", "retained"), "copy");
    const rows = await measureDeviceStorage(app, engine);
    const row = (category: string) => rows.find((item) => item.category === category);
    expect(row("sessions")).toMatchObject({ bytes: 5, files: 1, partial: false });
    expect(row("usage")).toMatchObject({ bytes: 5, files: 2, partial: false });
    expect(row("localChats")).toMatchObject({ bytes: 0, files: 0, partial: true });
    expect(row("archivedSessions")).toMatchObject({
      bytes: 12,
      files: 4,
      partial: false,
      archivedRollouts: [
        { days: 30, files: 2, bytes: 6 },
        { days: 90, files: 1, bytes: 3 },
        { days: 180, files: 1, bytes: 3 },
      ],
    });
    expect(row("sessions")?.archivedRollouts).toBeUndefined();
    expect(row("codexWorktrees")).toMatchObject({ files: 1, bytes: 2 });
    expect(row("managedWorktrees")).toMatchObject({ files: 1, bytes: 3 });
    expect(row("worktreeSnapshots")).toMatchObject({ files: 1, bytes: 4 });
    expect(rows.reduce((bytes, item) => bytes + item.bytes, 0)).toBe(31);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
