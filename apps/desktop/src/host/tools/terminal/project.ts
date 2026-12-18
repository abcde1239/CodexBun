import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { win32 } from "node:path";
import { join } from "node:path";
import { homedir } from "node:os";
import { environmentStore } from "../../platform/storage/environmentStore.ts";
import { releaseResources } from "../../platform/storage/resourceCleanup.ts";
import { installedCommand } from "../../platform/process/commandProcess.ts";
import type { OpenProjectTerminalRequest, Workspace } from "@shared/workspace/workspace.ts";

export type TerminalDimensions = { cols: number; rows: number };
export type TerminalOutput = { data: (bytes: Uint8Array) => void; end: () => void };
export type ProjectPty = {
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  stop: () => Promise<void>;
  exited: Promise<number | null>;
};
type PreparedTerminal = (dimensions: TerminalDimensions, output: TerminalOutput) => ProjectPty;
type TerminalRoute = { workspacePath: string; sessionId: string };

const localDirectory = (path: string | undefined): path is string =>
  !!path && /^[a-z]:[\\/]/i.test(path);

function outsideProject(root: string, file: string) {
  const rel = win32.relative(root, file);
  return win32.isAbsolute(rel) || rel.startsWith("..\\");
}

async function installedShell(cwd: string, projectRoot: string) {
  const root = await realpath(cwd);
  const programFiles = process.env.ProgramFiles;
  const systemRoot = process.env.SystemRoot;
  const pathDirs = (process.env.PATH ?? "").split(";").map((dir) => dir.replace(/^"(.*)"$/, "$1"));
  const candidates = [
    ...(localDirectory(programFiles)
      ? [win32.join(programFiles, "PowerShell", "7", "pwsh.exe")]
      : []),
    ...pathDirs.filter(localDirectory).map((dir) => win32.join(dir, "pwsh.exe")),
    ...(localDirectory(systemRoot)
      ? [win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")]
      : []),
  ];
  for (const candidate of new Set(candidates)) {
    try {
      if (
        !outsideProject(cwd, candidate) ||
        !outsideProject(root, candidate) ||
        !outsideProject(projectRoot, candidate)
      )
        continue;
      const file = await realpath(candidate);
      if (win32.basename(file).toLowerCase() !== win32.basename(candidate).toLowerCase()) continue;
      if (
        outsideProject(root, file) &&
        outsideProject(projectRoot, file) &&
        (await stat(file)).isFile()
      )
        return file;
    } catch {
      // Missing installation or stale PATH entry. Never search relative to the project.
    }
  }
  throw new Error("未找到可用的 PowerShell。请检查 PowerShell 安装。");
}

export async function prepareProjectTerminal(
  cwd: string,
  projectRoot = cwd,
): Promise<PreparedTerminal> {
  if (process.platform !== "win32") throw new Error("项目终端仅支持 Windows 桌面。");
  if (!win32.isAbsolute(cwd) || cwd.includes("\0")) throw new Error("项目目录无效。");
  const config = await environmentStore(join(homedir(), ".codexbun", "environments")).read(
    projectRoot,
  );
  const file =
    config.shell === "powershell"
      ? await installedShell(cwd, projectRoot)
      : await installedCommand(projectRoot, config.shell);
  if (
    config.shell !== "powershell" &&
    (!outsideProject(await realpath(cwd), file) ||
      !outsideProject(await realpath(projectRoot), file))
  )
    throw new Error("终端必须使用安装在项目和来源目录之外的 Shell。");
  const args =
    config.shell === "cmd"
      ? ["/d"]
      : config.shell === "wsl"
        ? ["--cd", cwd]
        : config.shell === "bash"
          ? ["--noprofile", "--norc"]
          : undefined;
  const { startWindowsPty } = await import("./windows.ts");
  return (size, output) =>
    args
      ? startWindowsPty(file, cwd, size, output, args)
      : startWindowsPty(file, cwd, size, output);
}

const OUTPUT_LIMIT = 262_144;
const PAGE_LIMIT = 32_768;
const INPUT_LIMIT = 65_536;
const isLowSurrogate = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;
const ok = { ok: true } as const;

function dimensions(cols: number, rows: number) {
  if (
    !Number.isInteger(cols) ||
    cols < 1 ||
    cols > 500 ||
    !Number.isInteger(rows) ||
    rows < 1 ||
    rows > 300
  )
    throw new Error("终端尺寸无效。");
  return { cols, rows };
}

function createOutputBuffer() {
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let data = "";
  let start = 0;
  let eof = false;
  let processExited = false;
  let exitCode: number | null = null;

  function push(text: string) {
    data += text;
    let discard = data.length - OUTPUT_LIMIT;
    if (discard > 0) {
      if (isLowSurrogate(data.charCodeAt(discard))) discard++;
      data = data.slice(discard);
      start += discard;
    }
  }

  return {
    get stopped() {
      return eof || processExited;
    },
    output: {
      data(bytes: Uint8Array) {
        if (!eof) push(decoder.decode(bytes, { stream: true }));
      },
      end() {
        if (eof) return;
        push(decoder.decode());
        eof = true;
      },
    },
    setExit(code: number | null) {
      processExited = true;
      exitCode = code;
    },
    read(cursor: number) {
      const tail = start + data.length;
      if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > tail)
        throw new Error("终端读取位置无效。");
      const offset = Math.max(cursor - start, 0);
      if (isLowSurrogate(data.charCodeAt(offset))) throw new Error("终端读取位置无效。");
      let end = Math.min(data.length, offset + PAGE_LIMIT);
      if (isLowSurrogate(data.charCodeAt(end))) end--;
      // Report exit only on the last readable page and only once PTY EOF has flushed the decoder.
      const exited = processExited && eof && end === data.length;
      return {
        data: data.slice(offset, end),
        cursor: start + end,
        exited,
        exitCode: exited ? exitCode : null,
        truncated: cursor < start,
      };
    },
  };
}

/** Bounded, independently revocable terminals per owning window lane. */
export function createProjectTerminals({
  selectedProject,
  assertProjectRoot,
  resolveSourceDirectory,
  prepare = prepareProjectTerminal,
}: {
  selectedProject: (path: string) => Workspace;
  assertProjectRoot: (path: string) => void;
  resolveSourceDirectory?: (path: string, source: string) => string;
  prepare?: (cwd: string, projectRoot?: string) => Promise<PreparedTerminal>;
}) {
  type Session = {
    id: string;
    workspacePath: string;
    pty: ProjectPty;
    buffer: ReturnType<typeof createOutputBuffer>;
  };
  const sessions = new Map<string, Session>();
  let launching = 0;
  const retiring = new Map<ProjectPty, Promise<void>>();
  let generation = 0;
  let closed = false;

  function retire(pty: ProjectPty) {
    const existing = retiring.get(pty);
    if (existing) return existing;
    const task = Promise.resolve()
      .then(() => pty.stop())
      .finally(() => {
        retiring.delete(pty);
      });
    retiring.set(pty, task);
    return task;
  }

  function invalidateTerminal() {
    generation++;
    const previous = [...sessions.values()];
    sessions.clear();
    // Navigation must revoke access immediately, even if Windows is still closing ConPTY.
    for (const { pty } of previous) void retire(pty);
    return releaseResources(...Array.from(retiring.values(), (task) => () => task));
  }

  function owned(route: TerminalRoute) {
    const owner = selectedProject(route?.workspacePath);
    const session = sessions.get(route?.sessionId);
    if (
      closed ||
      !session ||
      route?.sessionId !== session.id ||
      owner.path !== session.workspacePath
    )
      throw new Error("终端已关闭或不属于当前项目。");
    return session;
  }

  return {
    invalidateTerminal,
    close() {
      closed = true;
      return invalidateTerminal();
    },
    handlers: {
      async openProjectTerminal(request: OpenProjectTerminalRequest) {
        const owner = selectedProject(request?.workspacePath);
        const source = request.sourceDirectory;
        if (closed || sessions.size + launching + retiring.size >= 8)
          throw new Error("每个窗口最多同时打开 8 个终端，请先关闭不用的终端。");
        const size = dimensions(
          request.cols === undefined ? 80 : request.cols,
          request.rows === undefined ? 24 : request.rows,
        );
        const ticket = generation;
        const assertOwner = () => {
          if (closed || generation !== ticket || selectedProject(owner.path).path !== owner.path)
            throw new Error("项目已切换，请重新打开终端。");
          assertProjectRoot(owner.path);
        };
        function resolveCwd() {
          assertOwner();
          if (source === undefined) return owner.path;
          if (!resolveSourceDirectory) throw new Error("该来源目录未登记在当前项目中。");
          return resolveSourceDirectory(owner.path, source);
        }
        const cwd = resolveCwd();
        launching++;
        try {
          const start = source === undefined ? await prepare(cwd) : await prepare(cwd, owner.path);
          const id = randomUUID();
          const buffer = createOutputBuffer();
          // No yield between validating the route and spawning the pinned, prepared command.
          if (resolveCwd() !== cwd) throw new Error("来源目录已更改，请重新打开终端。");
          const pty = start(size, buffer.output);
          void pty.exited.then(
            (code) => buffer.setExit(code),
            () => buffer.setExit(null),
          );
          try {
            assertOwner();
          } catch (error) {
            await retire(pty);
            throw error;
          }
          sessions.set(id, { id, workspacePath: owner.path, pty, buffer });
          return { sessionId: id };
        } finally {
          launching--;
        }
      },
      readProjectTerminal(request: TerminalRoute & { cursor: number }) {
        return owned(request).buffer.read(request.cursor);
      },
      writeProjectTerminal(request: TerminalRoute & { data: string }) {
        const active = owned(request);
        if (active.buffer.stopped) throw new Error("终端进程已退出。");
        if (
          typeof request.data !== "string" ||
          request.data.length > INPUT_LIMIT ||
          Buffer.byteLength(request.data) > INPUT_LIMIT
        )
          throw new Error("终端输入过长或无效。");
        if (request.data) active.pty.write(request.data);
        return ok;
      },
      resizeProjectTerminal(request: TerminalRoute & TerminalDimensions) {
        const active = owned(request);
        if (active.buffer.stopped) throw new Error("终端进程已退出。");
        const { cols, rows } = dimensions(request.cols, request.rows);
        active.pty.resize(cols, rows);
        return ok;
      },
      async closeProjectTerminal(request: TerminalRoute) {
        const session = owned(request);
        sessions.delete(session.id);
        await retire(session.pty);
        return ok;
      },
    },
  };
}
