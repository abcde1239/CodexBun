import { randomUUID } from "node:crypto";
import type { McpResourceView, McpSource } from "@shared/resources/mcpApps.ts";
import { openAppServer } from "../client/appServer.ts";
import { readValidatedThread } from "../threads/projectThreads.ts";
import { threadPolicy, verifyThreadPolicy } from "../threads/threadPolicy.ts";
import { readMcpToolCallEvent } from "../events/mcpToolCall.ts";
import { listProjectThreads } from "../threads/projectThreads/discovery.ts";
import { asRecord } from "../turns/planMode.ts";

const MAX = 1024 * 1024;
const clean = (value: unknown) => {
  const text = JSON.stringify(value ?? null, (key, data) =>
    /password|secret|api.?key|authorization|credential|token/i.test(key) ? "[已隐藏]" : data,
  );
  if (text.length > MAX) throw new Error("MCP 结果过大。");
  return JSON.parse(text);
};
function domains(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .filter(
          (part): part is string =>
            typeof part === "string" &&
            /^https:\/\/(?:\*\.)?[a-z0-9.-]+(?::\d{1,5})?\/?$/i.test(part),
        )
        .map((part) => part.replace(/\/$/, "")),
    ),
  ].slice(0, 16);
}
export function mcpApps({
  binary,
  signal,
  assertOwner,
  confirm,
}: {
  binary?: string;
  signal: AbortSignal;
  assertOwner: (source: McpSource) => void;
  confirm: (title: string, details: string, signal: AbortSignal) => Promise<boolean>;
}) {
  type Lease = {
    source: McpSource;
    server: string;
    environmentId?: string;
    uri: string;
    expires: number;
    controller: AbortController;
  };
  const leases = new Map<string, Lease>();
  async function session(source: McpSource, lifetime = signal) {
    assertOwner(source);
    signal.throwIfAborted();
    const server = await openAppServer({
      workspace: source.workspacePath,
      binary,
      signal: AbortSignal.any([signal, lifetime, AbortSignal.timeout(120000)]),
      purpose: "mcp-app",
      onNotification() {},
      onDisconnect() {},
    });
    try {
      const thread = await readValidatedThread(
        server,
        source.workspacePath,
        signal,
        source.threadId,
      );
      if (
        thread.archived !== false &&
        !(
          await listProjectThreads(server, source.workspacePath, signal, source.threadId, true)
        ).some((row) => row.id === source.threadId)
      )
        throw new Error("会话归属已变化。");
      const turn = Array.isArray(thread.turns)
        ? thread.turns.find((value) => value?.id === source.turnId)
        : undefined;
      const item = Array.isArray(turn?.items)
        ? turn.items.find((value: { id?: unknown }) => value.id === source.itemId)
        : undefined;
      if (!item || item.type !== "mcpToolCall" || item.status !== "completed")
        throw new Error("工具调用尚未完成或不属于此会话。");
      const policy = threadPolicy(source.workspacePath, "read-only");
      const receipt = await server.request("thread/resume", {
        threadId: source.threadId,
        ...policy,
        excludeTurns: true,
      });
      await verifyThreadPolicy(receipt, source.workspacePath, "read-only", source.threadId);
      assertOwner(source);
      return { server, item };
    } catch (error) {
      await server.close();
      throw error;
    }
  }
  function lease(workspacePath: string, handle: string) {
    const value = leases.get(handle);
    if (!value || value.source.workspacePath !== workspacePath || value.expires < Date.now())
      throw new Error("交互界面已过期，请重新打开。");
    assertOwner(value.source);
    return value;
  }
  async function resource(
    server: Awaited<ReturnType<typeof openAppServer>>,
    owner: Lease,
    uri: string,
  ) {
    const response = await server.request("mcpServer/resource/read", {
      threadId: owner.source.threadId,
      originCallId: owner.source.itemId,
      server: owner.server,
      ...(owner.environmentId ? { environmentId: owner.environmentId } : {}),
      uri,
    });
    if (response?.originCallId != null && response.originCallId !== owner.source.itemId)
      throw new Error("MCP 资源归属不匹配。");
    if (
      !Array.isArray(response?.contents) ||
      response.contents.length > 16 ||
      JSON.stringify(response.contents).length > MAX
    )
      throw new Error("MCP 资源无效或过大。");
    assertOwner(owner.source);
    return response.contents as Record<string, unknown>[];
  }
  return {
    async open(source: McpSource & { index: number }): Promise<McpResourceView> {
      const { server, item } = await session(source);
      try {
        const descriptor = readMcpToolCallEvent(item, source.threadId, source.turnId)?.resources?.[
          source.index
        ];
        if (!descriptor || !Number.isSafeInteger(source.index) || source.index < 0)
          throw new Error("资源不属于原工具调用。");
        const owner: Lease = {
          source,
          server: item.server,
          environmentId: item.environmentId ?? undefined,
          uri: descriptor.uri,
          expires: Date.now() + 15 * 60000,
          controller: new AbortController(),
        };
        const rows = await resource(server, owner, owner.uri);
        const content = rows.find((row) => row.uri === owner.uri);
        if (!content) throw new Error("MCP 资源为空。");
        const meta = asRecord(content._meta),
          ui = asRecord(meta?.ui),
          csp = asRecord(ui?.csp);
        const handle = randomUUID();
        const mimeType = typeof content.mimeType === "string" ? content.mimeType : "text/plain";
        const isHtml = /^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(mimeType);
        let text = typeof content.text === "string" ? content.text : undefined;
        if (
          !text &&
          typeof content.blob === "string" &&
          (isHtml || /^(text\/|application\/json)/i.test(mimeType))
        )
          text = Buffer.from(content.blob, "base64").toString("utf8");
        const html = isHtml ? text : undefined;
        const image =
          typeof content.blob === "string" && /^image\/(png|jpeg|webp|gif)$/.test(mimeType)
            ? `data:${mimeType};base64,${content.blob}`
            : undefined;
        const view: McpResourceView = {
          handle,
          uri: owner.uri,
          mimeType,
          ...(html ? { html } : text !== undefined ? { text } : {}),
          ...(image ? { image } : {}),
          resourceDomains: domains(csp?.resourceDomains),
          connectDomains: domains(csp?.connectDomains),
          toolInput: clean(item.arguments),
          toolResult: clean(item.result),
        };
        leases.set(handle, owner);
        if (leases.size > 32) {
          const oldest = leases.keys().next().value!;
          leases.get(oldest)?.controller.abort();
          leases.delete(oldest);
        }
        return view;
      } finally {
        await server.close();
      }
    },
    async call(workspacePath: string, handle: string, name: string, args: unknown) {
      const owner = lease(workspacePath, handle);
      if (
        typeof name !== "string" ||
        !/^[a-zA-Z0-9_.-]{1,128}$/.test(name) ||
        JSON.stringify(args ?? {}).length > 32768
      )
        throw new Error("工具请求无效。");
      const lifetime = AbortSignal.any([signal, owner.controller.signal]);
      const { server } = await session(owner.source, lifetime);
      try {
        let row: { tools?: unknown } | undefined, cursor: string | undefined;
        const seen = new Set<string>();
        for (let page = 0; page < 100; page++) {
          const inventory = await server.request("mcpServerStatus/list", {
            threadId: owner.source.threadId,
            detail: "toolsAndAuthOnly",
            limit: 100,
            ...(cursor ? { cursor } : {}),
          });
          row = Array.isArray(inventory?.data)
            ? inventory.data.find(
                (value) =>
                  value?.name === owner.server &&
                  (value.environmentId ?? undefined) === owner.environmentId,
              )
            : undefined;
          if (row || !inventory?.nextCursor) break;
          if (typeof inventory.nextCursor !== "string" || seen.has(inventory.nextCursor))
            throw new Error("MCP 工具列表分页无效。");
          cursor = inventory.nextCursor;
          seen.add(cursor);
        }
        const tools = asRecord(row?.tools),
          descriptor = asRecord(tools?.[name] ?? tools?.[`mcp__${owner.server}__${name}`]);
        if (!descriptor) throw new Error("该工具不属于原 MCP 服务。");
        const ui = asRecord(asRecord(descriptor._meta)?.ui);
        if (Array.isArray(ui?.visibility) && !ui.visibility.includes("app"))
          throw new Error("此工具未向交互界面开放。");
        const details = `服务：${owner.server}\n工具：${name}\n参数：${JSON.stringify(args ?? {})}`;
        if (details.length > 1000) throw new Error("工具参数超过确认窗口容量，请缩小参数后重试。");
        if (!(await confirm("MCP 工具调用", details, lifetime)))
          throw new Error("用户取消了工具调用。");
        lease(workspacePath, handle);
        return clean(
          await server.request("mcpServer/tool/call", {
            threadId: owner.source.threadId,
            server: owner.server,
            ...(owner.environmentId ? { environmentId: owner.environmentId } : {}),
            tool: name,
            arguments: args ?? {},
          }),
        );
      } finally {
        await server.close();
      }
    },
    async read(workspacePath: string, handle: string, uri: string) {
      const owner = lease(workspacePath, handle);
      // Widgets may reread their own resource. Other resources require a separately
      // advertised resource handle rather than accepting arbitrary URI authority.
      if (uri !== owner.uri) throw new Error("此资源未向当前交互界面开放。");
      const { server } = await session(owner.source, owner.controller.signal);
      try {
        return { contents: await resource(server, owner, uri) };
      } finally {
        await server.close();
      }
    },
    close(workspacePath: string, handle: string) {
      const owner = leases.get(handle);
      if (owner?.source.workspacePath === workspacePath) {
        owner.controller.abort();
        leases.delete(handle);
      }
    },
  };
}
