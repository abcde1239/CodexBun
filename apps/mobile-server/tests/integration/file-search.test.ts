import { isFileSearchQuery } from "@codexbun/mobile-protocol/chats";
import {
  protocolHeader,
  protocolRange,
  type DevicePermissions,
} from "@codexbun/mobile-protocol/pairing";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { sharedChats } from "../../src/chats/shares.ts";
import { localBridge, type DesktopChatBridge } from "../../src/desktop/loopback.ts";
import { digest, pairing } from "../../src/pairing/session.ts";
import { pairingApi } from "../../src/phone/http.ts";

const origin = "https://phone.example.test";
const token = "a".repeat(43);
const device = digest(token);
const route = "private-desktop-thread";
const headers = { Authorization: `Bearer ${token}`, [protocolHeader]: protocolRange };
const tooLong = "a".repeat(97);
const invalidQueries = [undefined, null, 1, {}, "", "  ", tooLong, "a\nb", "\tx", "x\x00", "x\x85"];
const relativePaths = Array.from({ length: 15 }, (_, index) => `src/文件-${index}.ts`);
const desktopResult = {
  paths: [
    "/etc/fixture",
    "\\root-relative",
    "C:\\absolute",
    "C:drive-relative",
    "https://example.test/a",
    "\\\\host\\share\\file",
    "../outside",
    "nested\\..\\outside",
    "",
    "bad\x00path",
    1,
    ...relativePaths,
  ],
  workspacePath: "/private/root",
};
const expected = { paths: relativePaths.slice(0, 12) };

afterEach(() => vi.unstubAllGlobals());

async function fixture(fileSearch: DesktopChatBridge["fileSearch"]) {
  const project = crypto.randomUUID();
  let policy: DevicePermissions | undefined = {
    readProjects: true,
    allowFull: false,
    otherModes: false,
    createProject: false,
    createThread: false,
  };
  const chats = sharedChats(
    () => device,
    {
      ...localBridge(undefined),
      fileSearch,
      threads: async () => [{ id: route, name: "Fixture" }],
    },
    () => false,
    () => policy,
  );
  const session = pairing("Fixture", origin, { get: () => device, set: vi.fn(), clear: vi.fn() });
  const http = pairingApi(session, vi.fn(), Date.now, (req, bearer) => chats.http(req, bearer));
  const list = await http(new Request(`${origin}/v1/projects/${project}/threads`, { headers }));
  expect(list.status).toBe(200);
  const { threads } = (await list.json()) as { threads: { id: string }[] };
  const base = `${origin}/v1/threads/${threads[0].id}`;
  return {
    chats,
    http,
    base,
    post: (body: object, contentType = "application/json", baseUrl = base) =>
      http(
        new Request(`${baseUrl}/file-search`, {
          method: "POST",
          headers: { ...headers, "Content-Type": contentType },
          body: JSON.stringify(body),
        }),
      ),
    revokePermission: () => {
      policy = { ...policy!, readProjects: false };
    },
    removePermissionRecord: () => {
      policy = undefined;
    },
  };
}

it("validates nonempty trimmed queries up to 96 UTF-16 units without control characters", () => {
  for (const value of invalidQueries) expect(isFileSearchQuery(value)).toBe(false);
  expect(isFileSearchQuery("文")).toBe(true);
  expect(isFileSearchQuery(` ${"x".repeat(96)} `)).toBe(true);
});

it("sends only the trimmed query and mapped desktop route, returning at most 12 relative paths", async () => {
  const fetch = vi.fn(async (_url: string, _request: RequestInit) => Response.json(desktopResult));
  vi.stubGlobal("fetch", fetch);
  const desktop = localBridge("a".repeat(64), 8791);
  const relay = await fixture((route, query) => desktop.fileSearch!(route, query));
  const inaccessible = await relay.post(
    { query: "src" },
    undefined,
    `${origin}/v1/threads/${crypto.randomUUID()}`,
  );
  expect(inaccessible.status).toBe(404);
  expect(fetch).not.toHaveBeenCalled();
  const response = await relay.post({ query: ` ${"x".repeat(96)} ` });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual(expected);
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe("http://127.0.0.1:8791/chat");
  expect(JSON.parse(init.body as string)).toEqual({
    action: "fileSearch",
    route,
    text: "x".repeat(96),
  });
});

it("does not dispatch malformed searches or searches without explicit readProjects", async () => {
  const search = vi.fn(async () => ({ paths: [] }));
  const relay = await fixture(search);
  for (const query of invalidQueries) expect((await relay.post({ query })).status).toBe(400);
  expect((await relay.post({ query: "src" }, "text/plain")).status).toBe(415);
  expect((await relay.http(new Request(`${relay.base}/file-search`, { headers }))).status).toBe(
    405,
  );
  relay.revokePermission();
  expect((await relay.post({ query: "src" })).status).toBe(403);
  relay.removePermissionRecord();
  expect((await relay.post({ query: "src" })).status).toBe(403);
  expect(search).not.toHaveBeenCalled();
});

it.each(["permission", "share", "desktop error"] as const)(
  "suppresses an in-flight search after revocation (%s)",
  async (revocation) => {
    const entered = Promise.withResolvers<void>();
    const result = Promise.withResolvers<{ paths: string[] }>();
    const relay = await fixture(async () => {
      entered.resolve();
      return result.promise;
    });
    const pending = relay.post({ query: "src" });
    // A missing route should fail this test immediately rather than leave it waiting for the bridge.
    expect(await Promise.race([entered.promise.then(() => "dispatched"), pending])).toBe(
      "dispatched",
    );
    if (revocation === "share") relay.chats.clear();
    else relay.revokePermission();
    if (revocation === "desktop error") result.reject(new Error("unavailable"));
    else result.resolve({ paths: ["private.ts"] });
    const response = await pending;
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({});
  },
);
