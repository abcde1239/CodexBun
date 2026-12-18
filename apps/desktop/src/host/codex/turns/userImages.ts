import { lstat, open, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { MAX_IMAGE_BYTES, validateImageInputs } from "@shared/composer/imageInput.ts";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import { openAppServer } from "../client/appServer.ts";
import { historyLocation, verifiedHistoryPage } from "../threads/projectThreads/historyPages.ts";
import { readValidatedThread } from "../threads/projectThreads.ts";
import { listProjectThreads } from "../threads/projectThreads/discovery.ts";

export async function readHistoricalUserImage(
  cwd: string,
  binary: string | undefined,
  signal: AbortSignal,
  threadId: string,
  turnId: string,
  index: number,
) {
  if (!isCodexThreadId(threadId)) throw new Error("会话标识无效。");
  if (!Number.isSafeInteger(index) || index < 0 || index > 100) throw new Error("附件序号无效。");
  const server = await openAppServer({
    workspace: cwd,
    binary,
    signal,
    purpose: "thread-history",
    onNotification() {},
    onDisconnect() {},
  });
  try {
    const hint = historyLocation(cwd, threadId, turnId);
    const page =
      hint &&
      (await verifiedHistoryPage(server, cwd, threadId, true, signal, hint, () =>
        readValidatedThread(server, cwd, signal, threadId, false),
      ));
    const thread = page?.thread.turns.some((t) => (t as { id: string }).id === turnId)
      ? page.thread
      : await readValidatedThread(server, cwd, signal, threadId);
    if (
      thread.archived !== false &&
      !(await listProjectThreads(server, cwd, signal, threadId, true)).some(
        (row) => row.id === threadId,
      )
    )
      throw new Error("会话归属已变化。");
    const turn = Array.isArray(thread.turns)
      ? thread.turns.find((value) => value?.id === turnId)
      : undefined;
    const images = (Array.isArray(turn?.items) ? turn.items : [])
      .filter((item: { type?: string }) => item.type === "userMessage")
      .flatMap((item: { content?: unknown[] }) => item.content ?? [])
      .filter(
        (value: unknown): value is Record<string, unknown> =>
          !!value &&
          typeof value === "object" &&
          "type" in value &&
          ["image", "localImage"].includes(String(value.type)),
      );
    const image = images[index];
    if (!image) throw new Error("找不到此历史附件。");
    if (image.type === "image") return { url: validateImageInputs([image.url])[0]! };
    if (typeof image.path !== "string" || !/\.(png|jpe?g)$/i.test(image.path))
      throw new Error("历史附件格式不支持。");
    const file = resolve(cwd, image.path);
    if (process.platform === "win32" && file.slice(parse(file).root.length).includes(":"))
      throw new Error("历史附件路径无效。");
    const roots = [
      await realpath(cwd),
      join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "sessions", threadId),
    ];
    if (
      !roots.some((root) => {
        const part = relative(root, file);
        return !!root && !!part && !isAbsolute(part) && !part.split(sep).includes("..");
      })
    )
      throw new Error("历史附件不在当前项目或引擎会话媒体目录中。");
    let current = parse(file).root;
    for (const segment of file.slice(current.length).split(sep)) {
      current = join(current, segment);
      if ((await lstat(current)).isSymbolicLink()) throw new Error("历史附件路径已变化。");
    }
    const expected = await lstat(file);
    if (relative(file, await realpath(file)) !== "" || !expected.isFile())
      throw new Error("历史附件路径已变化。");
    const handle = await open(
      file,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const before = await handle.stat();
      if (
        !before.isFile() ||
        before.nlink !== 1 ||
        before.size > MAX_IMAGE_BYTES ||
        before.dev !== expected.dev ||
        before.ino !== expected.ino
      )
        throw new Error("历史附件过大或不可读取。");
      const bytes = Buffer.alloc(before.size + 1);
      let length = 0;
      while (length < bytes.length) {
        const next = await handle.read(bytes, length, bytes.length - length, length);
        if (!next.bytesRead) break;
        length += next.bytesRead;
      }
      const after = await handle.stat();
      const currentFile = await lstat(file);
      if (
        length !== before.size ||
        after.mtimeMs !== before.mtimeMs ||
        after.size !== before.size ||
        currentFile.dev !== before.dev ||
        currentFile.ino !== before.ino ||
        relative(file, await realpath(file)) !== ""
      )
        throw new Error("历史附件已变化。");
      signal.throwIfAborted();
      const mime = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        ? "image/png"
        : "image/jpeg";
      return {
        url: validateImageInputs([
          `data:${mime};base64,${bytes.subarray(0, length).toString("base64")}`,
        ])[0]!,
      };
    } finally {
      await handle.close();
    }
  } finally {
    await server.close();
  }
}
