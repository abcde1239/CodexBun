import { afterEach, expect, test, vi } from "vite-plus/test";
import { createProjectTerminals } from "@host/tools/terminal/project.ts";

const root = { path: "D:\\fixture", name: "fixture" };
const other = { path: "D:\\other", name: "other" };
const encoder = new TextEncoder();

afterEach(() => vi.restoreAllMocks());

test("rechecks registered source cwd after shell preparation before spawning", async () => {
  const source = other.path;
  const validated = new Set([source]);
  const start = vi.fn(() => ({
    write: vi.fn(),
    resize: vi.fn(),
    stop: vi.fn(async () => {}),
    exited: new Promise<number>(() => {}),
  }));
  const prepared = Promise.withResolvers<typeof start>();
  const prepare = vi.fn(() => prepared.promise);
  const terminal = createProjectTerminals({
    selectedProject: () => root,
    assertProjectRoot: vi.fn(),
    resolveSourceDirectory(path, cwd) {
      if (path !== root.path || !validated.has(cwd)) throw new Error("unregistered source");
      return cwd;
    },
    prepare,
  });
  const request = { workspacePath: root.path, sourceDirectory: source };
  await expect(
    terminal.handlers.openProjectTerminal({ ...request, sourceDirectory: "D:\\unregistered" }),
  ).rejects.toThrow("unregistered source");
  expect(prepare).not.toHaveBeenCalled();
  const pending = terminal.handlers.openProjectTerminal(request);
  expect(prepare).toHaveBeenCalledWith(source, root.path);
  validated.delete(source);
  prepared.resolve(start);
  await expect(pending).rejects.toThrow("unregistered source");
  expect(start).not.toHaveBeenCalled();
  validated.add(source);
  await expect(terminal.handlers.openProjectTerminal(request)).resolves.toHaveProperty("sessionId");
  expect(start).toHaveBeenCalledTimes(1);
  await terminal.close();
});

function fixture() {
  let owner = root;
  let emit!: (bytes: Uint8Array) => void;
  let finish!: () => void;
  const status = Promise.withResolvers<number>();
  const write = vi.fn();
  const resize = vi.fn();
  const stop = vi.fn(async () => {});
  const prepare = vi.fn(
    async () =>
      (
        _dimensions: { cols: number; rows: number },
        output: {
          data: (bytes: Uint8Array) => void;
          end: () => void;
        },
      ) => {
        emit = output.data;
        finish = output.end;
        return { write, resize, stop, exited: status.promise };
      },
  );
  const manager = createProjectTerminals({
    selectedProject(path) {
      if (path !== owner.path) throw new Error("stale workspace");
      return owner;
    },
    assertProjectRoot: vi.fn(),
    prepare,
  });
  return {
    ...manager,
    prepare,
    write,
    resize,
    stop,
    status,
    emit: (value: Uint8Array | string) =>
      emit(typeof value === "string" ? encoder.encode(value) : value),
    finish: () => finish(),
    select: (selection: typeof root) => {
      owner = selection;
    },
    async open() {
      return {
        workspacePath: root.path,
        ...(await manager.handlers.openProjectTerminal({ workspacePath: root.path })),
      };
    },
  };
}

test("streams split UTF-8 and reads the final output after both EOF and the process exit", async () => {
  const t = fixture();
  const ref = await t.open();
  const bytes = encoder.encode("ok🌿");
  t.emit(bytes.subarray(0, 4));
  expect(t.handlers.readProjectTerminal({ ...ref, cursor: 0 })).toEqual({
    data: "ok",
    cursor: 2,
    exited: false,
    exitCode: null,
    truncated: false,
  });
  t.status.resolve(7);
  await Promise.resolve();
  expect(t.handlers.readProjectTerminal({ ...ref, cursor: 2 }).exited).toBe(false);
  t.emit(bytes.subarray(4));
  t.emit(" tail");
  t.finish();
  expect(t.handlers.readProjectTerminal({ ...ref, cursor: 2 })).toEqual({
    data: "🌿 tail",
    cursor: 9,
    exited: true,
    exitCode: 7,
    truncated: false,
  });
  expect(t.handlers.readProjectTerminal({ ...ref, cursor: 9 }).data).toBe("");
  await expect(t.handlers.closeProjectTerminal(ref)).resolves.toEqual({ ok: true });
  expect(t.stop).toHaveBeenCalledTimes(1);
});

test("a stalled reader gets bounded pages, stale-cursor truncation, and no premature exit", async () => {
  const t = fixture();
  const ref = await t.open();
  t.emit("a🌿".repeat(200_000) + "tail");
  t.finish();
  t.status.resolve(0);
  await Promise.resolve();
  let read = t.handlers.readProjectTerminal({ ...ref, cursor: 0 });
  expect(read.truncated).toBe(true);
  expect(read.exited).toBe(false);
  let data = "";
  for (let i = 0; i < 12; i++) {
    expect(read.data.length).toBeLessThanOrEqual(32_768);
    expect(read.data).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    data += read.data;
    if (read.exited) break;
    read = t.handlers.readProjectTerminal({ ...ref, cursor: read.cursor });
    expect(read.truncated).toBe(false);
  }
  expect(read).toMatchObject({ exited: true, exitCode: 0, cursor: 600_004 });
  expect(data.length).toBeLessThanOrEqual(262_144);
  expect(data.endsWith("tail")).toBe(true);
  await t.close();
});

test("rejects foreign/stale ownership and malformed input, size and cursor before using the PTY", async () => {
  const t = fixture();
  await expect(
    t.handlers.openProjectTerminal({ workspacePath: root.path, cols: 0 }),
  ).rejects.toThrow();
  expect(t.prepare).not.toHaveBeenCalled();
  const ref = await t.open();
  expect(() => t.handlers.readProjectTerminal({ ...ref, cursor: -1 })).toThrow();
  expect(() => t.handlers.readProjectTerminal({ ...ref, cursor: 1 })).toThrow();
  expect(() =>
    t.handlers.writeProjectTerminal({ ...ref, sessionId: "forged", data: "a" }),
  ).toThrow();
  expect(() => t.handlers.writeProjectTerminal({ ...ref, data: "a".repeat(65_537) })).toThrow();
  expect(() => t.handlers.resizeProjectTerminal({ ...ref, cols: Infinity, rows: 24 })).toThrow();
  expect(t.write).not.toHaveBeenCalled();
  expect(t.resize).not.toHaveBeenCalled();
  expect(t.handlers.writeProjectTerminal({ ...ref, data: "\x03" })).toEqual({ ok: true });
  expect(t.write).toHaveBeenCalledExactlyOnceWith("\x03");
  expect(t.handlers.resizeProjectTerminal({ ...ref, cols: 90, rows: 30 })).toEqual({ ok: true });
  t.select(other);
  expect(() =>
    t.handlers.readProjectTerminal({ ...ref, workspacePath: other.path, cursor: 0 }),
  ).toThrow();
  expect(() => t.handlers.readProjectTerminal({ ...ref, cursor: 0 })).toThrow();
  await t.invalidateTerminal();
  expect(t.stop).toHaveBeenCalledTimes(1);
  await t.close();
});

test("waits for every retiring terminal and reports each stop failure once", async () => {
  const t = fixture();
  const failing = await t.open();
  const draining = await t.open();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  t.stop.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const failure = new Error("first stop failed");
  const peerFailure = new Error("second stop failed");
  const one = expect(t.handlers.closeProjectTerminal(failing)).rejects.toBe(failure);
  const outcomes: unknown[] = [];
  const invalidating = t.invalidateTerminal().catch((error: unknown) => outcomes.push(error));
  try {
    expect(() => t.handlers.readProjectTerminal({ ...draining, cursor: 0 })).toThrow();
    await vi.waitFor(() => expect(t.stop).toHaveBeenCalledTimes(2));
    first.reject(failure);
    await one;
    expect(outcomes).toEqual([]);
    second.reject(peerFailure);
    await invalidating;
    expect(outcomes).toEqual([expect.objectContaining({ errors: [failure, peerFailure] })]);
  } finally {
    first.resolve();
    second.resolve();
    await Promise.allSettled([one, invalidating]);
    await t.close();
  }
});

test("invalidates a pending launch and releases a window-owned session exactly once", async () => {
  const t = fixture();
  const spawn = vi.fn();
  const gate = Promise.withResolvers<Awaited<ReturnType<typeof t.prepare>>>();
  t.prepare.mockImplementationOnce(() => gate.promise);
  const pending = t.open();
  const peer = await t.open();
  expect(peer.sessionId).toBeTruthy();
  await t.invalidateTerminal();
  gate.resolve(spawn);
  await expect(pending).rejects.toThrow();
  expect(spawn).not.toHaveBeenCalled();
  const ref = await t.open();
  await Promise.all([t.close(), t.close()]);
  expect(t.stop).toHaveBeenCalledTimes(2);
  expect(() => t.handlers.readProjectTerminal({ ...ref, cursor: 0 })).toThrow();
  await expect(t.open()).rejects.toThrow();
});
