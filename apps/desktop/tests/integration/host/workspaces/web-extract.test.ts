// @vitest-environment node
import { expect, test, vi } from "vite-plus/test";
import type { DesktopToolRequest, DesktopTools } from "@host/platform/toolContract.ts";
import {
  desktopManagementCatalog,
  desktopManagementForTurn,
} from "@host/workspace/resources/desktopManagementTools.ts";
import { createWebExtract, webExtractSpec } from "@host/tools/webExtract/service.ts";
import {
  resolvePublicAddress,
  validatedWebUrl,
  type Resolver,
} from "@host/tools/webExtract/network.ts";

const owner = { threadId: "thread", turnId: "turn" };
const signal = new AbortController().signal;
const url = "https://public.site/article";
const address = { address: "93.184.215.14", family: 4 as const };
const document = (text: string) => ({
  kind: "document" as const,
  mime: "text/html",
  charset: undefined,
  body: new TextEncoder().encode(text),
  truncated: false,
});

test("web extraction rejects non-public targets before connecting and rejects mixed DNS answers", async () => {
  for (const unsafe of [
    "file:///etc/passwd",
    "https://john:secret@public.site/",
    "https://@public.site/",
    "https://public.site:8080/",
    "http://localhost/",
    "http://asset.local/",
    "http://127.1/",
    "http://0x7f000001/",
    "http://2130706433/",
    "http://100.64.0.1/",
    "http://169.254.169.254/",
    "http://224.0.0.1/",
    "http://192.168.1.1/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::1]/",
    "http://[fc00::1]/",
    "http://[2002:7f00:0001::1]/",
    "http://public.site\\@127.0.0.1/",
    "https://public.site/a b",
    "https://public.site/?access%5Ftoken=credential",
    "https://public.site/?X-Amz-Signature=credential",
  ])
    expect(() => validatedWebUrl(unsafe)).toThrow(
      expect.objectContaining({ code: "web_extract_target" }),
    );
  const mixed: Resolver = async () => [address, { address: "10.0.1.1", family: 4 }];
  await expect(resolvePublicAddress(validatedWebUrl(url), signal, mixed)).rejects.toMatchObject({
    code: "web_extract_target",
  });
  const mismatch: Resolver = async () => [{ address: "2001:4860:4860::8888", family: 4 }];
  await expect(resolvePublicAddress(validatedWebUrl(url), signal, mismatch)).rejects.toMatchObject({
    code: "web_extract_target",
  });
  const publicV6: Resolver = async () => [{ address: "2606:4700:4700::1111", family: 6 }];
  await expect(resolvePublicAddress(validatedWebUrl(url), signal, publicV6)).resolves.toEqual({
    address: "2606:4700:4700::1111",
    family: 6,
  });
});

test("web extraction approves each redirect before DNS and rejects a private or downgraded hop", async () => {
  const events: string[] = [];
  const resolver = vi.fn(async (host: string) => {
    events.push(`dns:${host}`);
    return [address];
  });
  const authorize = vi.fn(async (url: string) => {
    events.push(`approve:${url}`);
  });
  const request = vi
    .fn<typeof import("@host/tools/webExtract/network.ts").requestPinned>()
    .mockImplementationOnce(async (target, peer) => {
      events.push(`get:${target.href}:${peer.address}`);
      return { kind: "redirect", location: "https://second.site/finish" };
    })
    .mockImplementationOnce(async (target, peer) => {
      events.push(`get:${target.href}:${peer.address}`);
      return document("<main>Readable</main>");
    });
  const extract = createWebExtract({ resolver, request });
  await expect(extract({ url }, owner, signal, authorize)).resolves.toMatchObject({
    url: "https://second.site/finish",
    text: "Readable",
  });
  expect(events).toEqual([
    `approve:${url}`,
    "dns:public.site",
    `get:${url}:${address.address}`,
    "approve:https://second.site/finish",
    "dns:second.site",
    `get:https://second.site/finish:${address.address}`,
  ]);
  for (const location of ["http://public.site/finish", "https://127.0.0.1/finish"]) {
    request.mockClear().mockResolvedValueOnce({ kind: "redirect", location });
    authorize.mockClear();
    resolver.mockClear();
    await expect(extract({ url }, owner, signal, authorize)).rejects.toMatchObject({
      code: "web_extract_target",
    });
    expect(authorize).toHaveBeenCalledOnce();
    expect(resolver).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
  }
});

test("web extraction returns decoded text, paginates one receipt without networking, and scopes cursors to a turn", async () => {
  const request = vi
    .fn()
    .mockResolvedValue(
      document(
        "<html><head><title>One &amp; Two &#169;</title><style>ignore CSS</style></head><body>" +
          "<nav>ignore navigation</nav><p>Visible &nbsp; text &#x1f600; &rsquo;</p><p hidden>ignore hidden text</p>" +
          "<script>alert('ignore script')</script><noscript>ignore noscript</noscript><iframe src='https://unrequested.site'>ignore subframe</iframe>" +
          "<main>" +
          "😀内容".repeat(3000) +
          "</main></body></html>",
      ),
    );
  const authorize = vi.fn(async () => {});
  const extract = createWebExtract({ resolver: async () => [address], request });
  const first = await extract({ url }, owner, signal, authorize);
  expect(first).toMatchObject({
    url,
    title: "One & Two ©",
    truncated: false,
    nextCursor: expect.any(String),
  });
  expect(first.text).toMatch(/^Visible text 😀 ’\n\n?😀内容/u);
  expect(first.text).not.toContain("ignore");
  await expect(
    extract({ url, cursor: first.nextCursor }, { ...owner, turnId: "other" }, signal, authorize),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  await expect(
    extract({ url: "https://another.site/", cursor: first.nextCursor }, owner, signal, authorize),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  let combined = first.text;
  let cursor = first.nextCursor;
  while (cursor) {
    const next = await extract({ url, cursor }, owner, signal, authorize);
    expect(next.text[0]).not.toMatch(/[\uDC00-\uDFFF]/u);
    combined += next.text;
    cursor = next.nextCursor;
  }
  expect(combined.endsWith("😀内容".repeat(3000))).toBe(true);
  expect(request).toHaveBeenCalledOnce();
  expect(authorize).toHaveBeenCalledOnce();
});

test("every enabled web extraction mode requires a current one-time desktop confirmation", async () => {
  const tools: DesktopTools = { specs: [webExtractSpec], call: vi.fn() };
  const request: DesktopToolRequest = {
    ...owner,
    callId: "call",
    name: "web_extract",
    arguments: { url },
  };
  const confirm = vi.fn().mockResolvedValue(false);
  const assertCurrent = vi.fn();
  expect(desktopManagementCatalog.some(({ name }) => name === "web_extract")).toBe(true);
  const readOnly = desktopManagementForTurn(tools, "read-only", assertCurrent, signal, confirm);
  expect(readOnly.specs).toHaveLength(0);
  await expect(readOnly.call(request, signal)).rejects.toMatchObject({ code: "not_allowed" });
  expect(confirm).not.toHaveBeenCalled();
  for (const mode of ["request-approval", "auto-review", "full-access"] as const) {
    const missing = desktopManagementForTurn(tools, mode, assertCurrent, signal);
    expect(missing.specs).toHaveLength(0);
    await expect(missing.call(request, signal)).rejects.toMatchObject({
      code: "confirmation_required",
    });
    const scoped = desktopManagementForTurn(tools, mode, assertCurrent, signal, confirm);
    expect(scoped.specs).toEqual([webExtractSpec]);
    await expect(scoped.call(request, signal)).rejects.toMatchObject({ code: "declined" });
    expect(confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: expect.stringContaining(url) }),
      expect.any(AbortSignal),
    );
    await expect(
      scoped.call({ ...request, arguments: { url: "https://127.0.0.1/" } }, signal),
    ).rejects.toMatchObject({ code: "web_extract_target" });
  }
  expect(confirm).toHaveBeenCalledTimes(3);
  const disabledDuringConfirmation = desktopManagementForTurn(
    tools,
    "auto-review",
    assertCurrent,
    signal,
    async () => {
      tools.specs = [];
      return true;
    },
  );
  await expect(disabledDuringConfirmation.call(request, signal)).rejects.toMatchObject({
    code: "not_allowed",
  });
  expect(disabledDuringConfirmation.specs).toHaveLength(0);
  await expect(disabledDuringConfirmation.call(request, signal)).rejects.toMatchObject({
    code: "not_allowed",
  });
  expect(tools.call).not.toHaveBeenCalled();
});

test("cancelling pending site authorization releases no text and opens no connection", async () => {
  const controller = new AbortController();
  const approval = Promise.withResolvers<void>();
  const resolver = vi.fn(async () => [address]);
  const request = vi.fn();
  const extract = createWebExtract({ resolver, request });
  const pending = extract({ url }, owner, controller.signal, async () => approval.promise);
  await expect(extract({ url }, owner, signal, async () => {})).rejects.toMatchObject({
    code: "busy",
  });
  controller.abort();
  approval.resolve();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(resolver).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});
