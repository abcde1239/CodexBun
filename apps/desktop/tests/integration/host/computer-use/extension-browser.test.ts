import { createComputerTurn } from "@host/workspace/turns/computerTurn.ts";
import { createComputerApprovalGate } from "@host/workspace/turns/computerApprovalGate.ts";
import { describe, expect, test, vi } from "vite-plus/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { ConfirmExtensionShare } from "@host/tools/browser/extension/session.ts";
import { desktopToolErrorMessage } from "@host/platform/toolContract.ts";
import {
  ExtensionRelayDisconnected,
  ExtensionRelayUnavailable,
  type ExtensionRelay,
} from "@host/tools/browser/extension/relay.ts";
import { readComputerStepOutcome } from "@shared/computer/computerStepOutcome.ts";
import {
  browserSpec,
  createBrowserRouter,
  parseBrowserToolArguments,
  type ComputerPermission,
} from "@host/tools/browser/router.ts";

const lease = {
  shareId: "43ef72e1-d94b-4bd9-bd04-d5ef555ca348",
  tabId: 7,
  generation: 0,
  documentId: "99821ADB6BF459FAA21913789F530855",
  url: "https://browser-fixture.example/media",
  title: "Browser fixture",
};
const screenshot =
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAIAAAD4YuoOAAAAHUlEQVR4nGNwmuJIU8QwasGoBaMWjFowasFQsAAA2yUuHyr7uacAAAAASUVORK5CYII=";
const control = { selector: "#play", label: "Play clip", role: "button" };
const ok = (value: unknown) => ({ ok: true as const, value });

function client(
  relay: ExtensionRelay,
  permission: ComputerPermission,
  signal = new AbortController().signal,
  confirm?: ConfirmExtensionShare,
) {
  const native = { calls: 0 };
  const router = createBrowserRouter({
    extensionRelay: relay,
    async resolveDriver() {
      native.calls++;
      throw new Error("Must not use native driver for extension requests");
    },
  });
  const batch = (actions: unknown[]) => {
    const request = parseBrowserToolArguments({ profile: "user", target: "extension", actions });
    if (request.kind !== "extension") throw new Error("Expected extension route");
    return router.call(request, signal, permission, undefined, confirm);
  };
  const call = (action: string, fields: Record<string, unknown> = {}) =>
    batch([{ action, ...fields }]);
  const page = async () => {
    const { page_id } = JSON.parse((await call("page_info")).text) as { page_id: string };
    return { page_id };
  };
  return { call, batch, page, close: () => router.close(), native };
}

describe("explicit user Chrome extension route", () => {
  test("does not lose the current page when there is no popup screenshot grant", async () => {
    let grant = false;
    const browser = client(
      async (request) => {
        if (request.op === "identity") return ok(lease);
        if (request.op === "controls") return ok({ controls: [control] });
        if (request.op === "capture_screenshot") {
          expect(request).toMatchObject({ tabId: lease.tabId, documentId: lease.documentId });
          if (!grant) return { ok: false, error: "not_shared" };
          grant = false;
          return ok({ mimeType: "image/png", data: screenshot, width: 32, height: 16 });
        }
        throw Error("Unexpected relay call");
      },
      async (_target, capabilities, command, _signal, options) => {
        if (!command.includes("capture_screenshot")) return;
        expect(capabilities).toEqual(["screenshot"]);
        expect(options?.scope).toBeUndefined();
      },
    );
    const page = await browser.page();
    await expect(browser.call("capture_screenshot", page)).rejects.toMatchObject({
      code: "extension_capture_not_allowed",
      message: expect.stringContaining("CodexBun Chrome popup"),
    });
    expect(JSON.parse((await browser.call("list_controls", page)).text).controls).toEqual([
      control,
    ]);
    grant = true;
    expect((await browser.call("capture_screenshot", page)).image).toBe(
      `data:image/png;base64,${screenshot}`,
    );
    await expect(browser.call("capture_screenshot", page)).rejects.toThrow(
      "No approved screenshot",
    );
    expect(JSON.parse((await browser.call("list_controls", page)).text).controls).toEqual([
      control,
    ]);
  });

  test("binds viewport input to the approved screenshot and consumes it on an uncertain drag", async () => {
    const viewport = { id: "7".repeat(32), width: 32, height: 16, imageWidth: 32, imageHeight: 16 };
    const path = [
      { x: 3, y: 4 },
      { x: 12, y: 8 },
    ];
    let effects = 0;
    let approvals = 0;
    const browser = client(
      async (request) => {
        if (request.op === "identity") return ok(lease);
        if (request.op === "capture_screenshot")
          return ok({ mimeType: "image/png", data: screenshot, viewport });
        if (request.op === "drag") {
          effects++;
          expect(request).toMatchObject({
            documentId: lease.documentId,
            viewportId: viewport.id,
            path,
          });
          return { ok: false, error: "operation_uncertain" };
        }
        throw Error("Unexpected relay call");
      },
      async (_target, capabilities, command, _signal, options) => {
        if (!command.includes('"drag"')) return;
        approvals++;
        expect(capabilities).toEqual(["submit"]);
        expect(options?.scope).toBeUndefined();
        await options?.binding?.revalidate?.();
      },
    );
    let page = await browser.page();
    await expect(
      browser.call("drag", { ...page, viewport_id: viewport.id, path }),
    ).rejects.toMatchObject({
      code: "extension_viewport_changed",
      message: expect.stringMatching(
        /fresh page_info.*authorized screenshot of the same tab.*No input was dispatched/,
      ),
    });
    expect({ effects, approvals }).toEqual({ effects: 0, approvals: 0 });
    page = await browser.page();
    expect(JSON.parse((await browser.call("capture_screenshot", page)).text).viewport).toEqual(
      viewport,
    );
    await expect(
      browser.call("drag", { ...page, viewport_id: viewport.id, path }),
    ).rejects.toThrow();
    const fresh = await browser.page();
    await browser.call("capture_screenshot", fresh);
    await expect(
      browser.call("drag", { ...fresh, viewport_id: viewport.id, path }),
    ).rejects.toThrow();
    expect({ effects, approvals }).toEqual({ effects: 1, approvals: 1 });
  });

  test("uses observed control identity for style reads and filters unsafe debugger output", async () => {
    const debug = {
      sampleMs: 350,
      console: { error: 1, warning: 0 },
      exceptions: 0,
      network: { success: 1, redirect: 0, clientError: 1, serverError: 0, failed: 0 },
      performance: { taskMs: 12 },
      events: [{ kind: "http", status: 404, elapsedMs: 25 }, { kind: "console_error" }],
    };
    const browser = client(
      async (request) => {
        if (request.op === "identity") return ok(lease);
        if (request.op === "controls") return ok({ controls: [control] });
        if (request.op === "inspect_styles") {
          expect(request).toMatchObject({
            tabId: lease.tabId,
            selector: control.selector,
            expectedLabel: control.label,
            expectedRole: control.role,
          });
          return ok({
            styles: { display: "flex", position: "https://private.test/", content: "private" },
          });
        }
        if (request.op === "diagnostics")
          return ok({
            resourceCount: 0,
            durationMs: { total: 0, max: 0 },
            statusCounts: {
              success: 0,
              redirect: 0,
              clientError: 0,
              serverError: 0,
              unavailable: 0,
            },
            observedErrors: { windowErrors: 0, resourceErrors: 0, unhandledRejections: 0 },
            debug: {
              ...debug,
              performance: { ...debug.performance, secret: "private" },
              events: [
                { ...debug.events[0], url: "https://private.test/" },
                { ...debug.events[1], message: "private" },
                { kind: "http", status: 999 },
              ],
            },
          });
        throw Error("Unexpected relay call");
      },
      async (_target, capabilities) => {
        expect(capabilities).toEqual(["read"]);
      },
    );
    const page = await browser.page();
    await browser.call("list_controls", page);
    expect(
      JSON.parse(
        (await browser.call("inspect_styles", { ...page, selector: control.selector })).text,
      ).styles,
    ).toEqual({ display: "flex" });
    expect(JSON.parse((await browser.call("diagnostics", page)).text).debug).toEqual(debug);
    expect(() => browser.call("diagnostics", { ...page, method: "Network.getCookies" })).toThrow();
    expect(() =>
      browser.call("move_path", {
        ...page,
        viewport_id: "7".repeat(32),
        path: [{ x: 3, y: 4, method: "Runtime.evaluate" }],
      }),
    ).toThrow();
  });

  test("projects only aggregate diagnostics and requires safe selectors and file picker input", async () => {
    const diagnostics = {
      resourceCount: 2,
      durationMs: { total: 15, max: 10 },
      statusCounts: { success: 1, redirect: 0, clientError: 1, serverError: 0, unavailable: 0 },
      observedErrors: { windowErrors: 2, resourceErrors: 0, unhandledRejections: 1 },
    };
    const file = { selector: "#attachment", label: "Choose attachment", role: "file" };
    let nativeActivation = false;
    const browser = client(
      async (request) => {
        if (request.op === "identity") return ok(lease);
        if (request.op === "diagnostics")
          return ok({
            ...diagnostics,
            networkEntries: [{ url: "https://private.test/" }],
            console: ["secret"],
          });
        if (request.op === "wait_for_element") {
          expect(request.selector).toBe(".result > #visible");
          return ok({ found: true });
        }
        if (request.op === "controls") return ok({ controls: [file] });
        if (request.op === "choose_file") {
          expect(request).toMatchObject({ selector: file.selector, expectedRole: file.role });
          expect(request).not.toHaveProperty("path");
          return nativeActivation
            ? ok({ dispatched: true })
            : { ok: false, error: "file_picker_requires_user" };
        }
        throw Error("Unexpected relay call");
      },
      async () => {},
    );
    const page = await browser.page();
    expect(JSON.parse((await browser.call("diagnostics", page)).text)).toEqual({
      ...page,
      ...diagnostics,
    });
    expect(() => browser.call("wait_for_element", { ...page, selector: "input[value]" })).toThrow();
    expect(
      JSON.parse(
        (await browser.call("wait_for_element", { ...page, selector: ".result > #visible" })).text,
      ).found,
    ).toBe(true);
    expect(() =>
      browser.call("choose_file", { ...page, selector: file.selector, path: "secret.txt" }),
    ).toThrow();
    await browser.call("list_controls", page);
    expect(
      JSON.parse((await browser.call("choose_file", { ...page, selector: file.selector })).text),
    ).toMatchObject({ dispatched: false, requires_user: true });
    const fresh = await browser.page();
    nativeActivation = true;
    await browser.call("list_controls", fresh);
    expect(
      JSON.parse((await browser.call("choose_file", { ...fresh, selector: file.selector })).text),
    ).toMatchObject({ dispatched: true });
  });

  test("a second router cannot obtain the same share until the first closes", async () => {
    let ready!: () => void;
    let resolve!: () => void;
    const pending = new Promise<void>((done) => {
      ready = done;
    });
    const hold = new Promise<void>((done) => {
      resolve = done;
    });
    const relay: ExtensionRelay = async () => ok(lease);
    const first = client(relay, async () => {
      ready();
      await hold;
    });
    const second = client(relay, async () => {});
    const reading = first.page();
    await pending;
    await expect(second.page()).rejects.toThrow();
    resolve();
    await reading;
    await expect(second.page()).rejects.toThrow();
    first.close();
    expect((await second.page()).page_id).toMatch(/^[a-f0-9]{32}$/);
    second.close();
  });

  test("permits only same-document read batches and reruns templates without cached data or permission", async () => {
    let value = "original";
    const approvals: { actions: unknown[]; scope: string | undefined }[] = [];
    const browser = client(
      async (request) => {
        if (request.op === "identity") return ok(lease);
        if (request.op === "read") return ok({ text: value, truncated: false });
        if (request.op === "controls") return ok({ controls: [control] });
        throw Error("Unexpected relay call");
      },
      async (_target, caps, details, _signal, options) => {
        expect(caps).toEqual(["read"]);
        approvals.push({ actions: JSON.parse(details).actions, scope: options?.scope });
      },
    );
    const page = await browser.page();
    const read = { action: "extract", ...page, limit: 30 };
    const controls = { action: "list_controls", ...page };
    expect(() => browser.batch([read, { ...controls, page_id: "0".repeat(32) }])).toThrow();
    expect(() => browser.batch([read, { action: "click", ...page, selector: "#play" }])).toThrow();
    expect(JSON.parse((await browser.batch([read, controls])).text).results).toMatchObject([
      { text: "original" },
      { controls: [control] },
    ]);
    expect(approvals).toHaveLength(2);
    expect(approvals[1].actions).toEqual([
      { ...read, offset: 0 },
      { ...controls, offset: 0 },
    ]);

    expect(() =>
      browser.call("workflow", {
        operation: "define",
        name: "Compare",
        steps: [{ step: "click" }],
      }),
    ).toThrow();
    await browser.call("workflow", {
      operation: "define",
      name: "Compare",
      steps: [{ step: "extract", limit: 30 }, { step: "list_controls" }],
    });
    expect(approvals).toHaveLength(2);
    for (const text of ["next", "third"]) {
      value = text;
      const receipt = await browser.call("workflow", {
        operation: "run",
        name: "Compare",
        ...page,
      });
      expect(JSON.parse(receipt.text).results).toMatchObject([{ text }, { controls: [control] }]);
    }
    expect(approvals.slice(2)).toEqual(
      [0, 1].map(() => ({
        actions: [
          { ...read, offset: 0 },
          { ...controls, offset: 0 },
        ],
        scope: undefined,
      })),
    );
  });

  test("selects only an approved listed tab and never falls back after it disappears", async () => {
    const secondary = {
      ...lease,
      tabId: 12,
      documentId: "secondary",
      url: "https://second.example/",
    };
    const origin = new URL(secondary.url).origin;
    let removed = false;
    const requests: Parameters<ExtensionRelay>[0][] = [];
    const browser = client(
      async (request) => {
        requests.push(request);
        if (request.op === "identity" && request.tabId === secondary.tabId) {
          expect(request.shareId).toBe(secondary.shareId);
          return removed ? { ok: false, error: "tab_unavailable" } : ok(secondary);
        }
        if (request.op === "identity") return ok(lease);
        if (request.op === "group_status") return ok({ active: true });
        if (request.op === "list_tabs") {
          expect(request.shareId).toBe(lease.shareId);
          return ok({
            tabs: removed
              ? [{ tabId: lease.tabId, title: lease.title, origin: new URL(lease.url).origin }]
              : [{ tabId: secondary.tabId, title: "Reports", origin }],
          });
        }
        throw Error("Unexpected relay call");
      },
      async () => {},
    );
    const initial = await browser.page();
    expect(
      JSON.parse((await browser.call("list_tabs", { query: "/private-path" })).text).tabs,
    ).toEqual([]);
    const {
      tabs: [candidate],
    } = JSON.parse((await browser.call("list_tabs", { query: "  REPORTS " })).text);
    expect(candidate).toEqual({
      tab_id: expect.stringMatching(/^[a-f0-9]{32}$/),
      title: "Reports",
      origin,
    });
    const beforeUnknown = requests.length;
    await expect(browser.call("select_tab", { tab_id: "c".repeat(32) })).rejects.toThrow();
    expect(requests).toHaveLength(beforeUnknown);
    const next = JSON.parse((await browser.call("select_tab", { tab_id: candidate.tab_id })).text);
    expect(next).toMatchObject({ origin, url: secondary.url });
    expect(next.page_id).not.toBe(initial.page_id);
    await expect(browser.call("list_controls", initial)).rejects.toThrow();
    const boundary = requests.length;
    removed = true;
    await expect(browser.call("page_info")).rejects.toThrow();
    await expect(browser.call("page_info")).rejects.toThrow();
    expect(requests.slice(boundary)).toEqual([
      { op: "identity", shareId: lease.shareId, tabId: secondary.tabId },
      { op: "identity", shareId: lease.shareId, tabId: secondary.tabId },
    ]);
    const {
      tabs: [replacement],
    } = JSON.parse((await browser.call("list_tabs", { query: "FIXTURE.EXAMPLE" })).text);
    expect(replacement).toMatchObject({ origin: new URL(lease.url).origin });
    expect(
      JSON.parse((await browser.call("select_tab", { tab_id: replacement.tab_id })).text).url,
    ).toBe(lease.url);
    expect(
      requests
        .slice(boundary)
        .filter((entry) => entry.op === "identity")
        .every((entry) => entry.tabId !== undefined),
    ).toBe(true);
  });

  test("the real approval gate never reads group tab metadata before approval or on denial", async () => {
    const calls: string[] = [];
    let selectedRemoved = false;
    let approve = true;
    const gate = createComputerApprovalGate({
      expiresAt: Date.now() + 60_000,
      turnId: "turn",
      recipient: { id: "model", label: "Model" },
      onRevoke: () => {},
    });
    const turn = createComputerTurn({
      runtime: {
        async exclusive(signal, work) {
          await work(signal);
        },
        async resolveDriver() {
          throw Error("Unexpected native path");
        },
        async extensionRelay(command) {
          calls.push(command.op);
          if (command.op === "identity")
            return selectedRemoved ? { ok: false, error: "tab_unavailable" } : ok(lease);
          if (command.op === "group_status") {
            expect(command.shareId).toBe(lease.shareId);
            return ok({ active: true });
          }
          if (command.op === "list_tabs") {
            expect(approve).toBe(true);
            return ok({
              tabs: [{ tabId: 13, title: "Approval required", origin: "https://other.example" }],
            });
          }
          throw Error("Unexpected extension relay request");
        },
      },
      direct: (_request, signal, execute) =>
        execute(
          (details) =>
            gate.authorize(details, {
              workspacePath: "workspace",
              threadId: "thread",
              checkOwner() {},
              async ask(approval) {
                if (selectedRemoved) {
                  expect(approval.scopes).toEqual(["once"]);
                  expect(calls).not.toContain("list_tabs");
                }
                // An ungranted scope is rejected after the gate performs its final revalidation.
                return { version: 1, scope: approve ? "once" : "chat" };
              },
            }),
          signal,
        ),
    });
    let callId = 0;
    const call = (action: string) =>
      turn.step(
        {
          name: "browser_exec",
          arguments: { profile: "user", target: "extension", actions: [{ action }] },
          threadId: "thread",
          turnId: "turn",
          callId: `call-${++callId}`,
        },
        new AbortController().signal,
      );
    try {
      await call("page_info");
      selectedRemoved = true;
      approve = false;
      calls.length = 0;
      await expect(call("list_tabs")).rejects.toThrow();
      expect(calls).toEqual(["group_status", "group_status"]);
      approve = true;
      const result = await call("list_tabs");
      expect(JSON.parse(result.text).tabs).toMatchObject([
        { title: "Approval required", origin: "https://other.example" },
      ]);
      expect(calls.filter((op) => op === "list_tabs")).toHaveLength(1);
    } finally {
      turn.close();
      gate.dispose();
    }
  });

  test("binds the initial document during approval and keeps its tab when a reload is busy", async () => {
    let busy = false;
    let generation = 0;
    let initialQueries = 0;
    const browser = client(
      async (request) => {
        if (request.op !== "identity") throw Error("Expected identity");
        if (request.tabId === undefined) {
          initialQueries++;
          return ok(initialQueries === 1 ? lease : { ...lease, tabId: 24 });
        }
        expect(request.tabId).toBe(lease.tabId);
        return busy ? { ok: false, error: "busy" } : ok({ ...lease, generation });
      },
      async (_target, _capabilities, _command, _signal, options) => {
        await options?.binding?.revalidate?.();
      },
    );
    await browser.page();
    busy = true;
    await expect(browser.call("page_info")).rejects.toMatchObject({ code: "changed" });
    busy = false;
    generation++;
    await browser.page();
    expect(initialQueries).toBe(1);
  });

  test("opens an approved ordinary URL once and blocks more input after uncertain delivery", async () => {
    const commands: Parameters<ExtensionRelay>[0][] = [];
    const destination = "https://target.example/reports";
    let approve = false;
    const browser = client(
      async (request) => {
        if (request.op === "identity") return ok(lease);
        commands.push(request);
        if (request.op === "open_url" && request.targetUrl === destination)
          return ok({ dispatched: true });
        return { ok: false, error: "operation_uncertain" };
      },
      async (_target, capabilities, cmd) => {
        if (!cmd.includes("open_url")) return;
        expect(capabilities).toEqual(["submit"]);
        if (!approve) throw Error("denied");
      },
    );
    const first = await browser.page();
    for (const url of [
      "javascript:alert(1)",
      "https://name:pw@target.example/",
      "https:///target.example/",
    ])
      expect(() => browser.call("open_url", { ...first, url })).toThrow();
    await expect(browser.call("open_url", { ...first, url: destination })).rejects.toThrow(
      "denied",
    );
    expect(commands).toEqual([]);
    approve = true;
    const second = await browser.page();
    const receipt = JSON.parse(
      (await browser.call("open_url", { ...second, url: destination })).text,
    );
    expect(receipt).toMatchObject({
      dispatched: true,
      guidance: expect.stringContaining("without sharing"),
    });
    expect(commands).toEqual([
      expect.objectContaining({
        op: "open_url",
        url: lease.url,
        targetUrl: destination,
        tabId: lease.tabId,
      }),
    ]);
    const third = await browser.page();
    await expect(browser.call("open_url", { ...third, url: destination })).rejects.toThrow();
    await expect(
      browser.call("open_url", { ...third, url: `${destination}/other` }),
    ).rejects.toThrow();
    const fourth = await browser.page();
    await expect(
      browser.call("open_url", { ...fourth, url: `${destination}/other` }),
    ).rejects.toThrow();
    expect(commands).toHaveLength(2);
  });

  test("does not commit a selected tab if its document changes during approval", async () => {
    const secondary = {
      ...lease,
      tabId: 12,
      documentId: "secondary",
      url: "https://second.example/",
    };
    let navigated = false;
    const browser = client(
      async (request) => {
        if (request.op === "identity" && request.tabId === secondary.tabId)
          return ok(navigated ? { ...secondary, documentId: "other", generation: 1 } : secondary);
        if (request.op === "identity") return ok(lease);
        if (request.op === "group_status") return ok({ active: true });
        if (request.op === "list_tabs")
          return ok({
            tabs: [
              {
                tabId: secondary.tabId,
                title: secondary.title,
                origin: new URL(secondary.url).origin,
              },
            ],
          });
        throw Error("Unexpected relay call");
      },
      async (_target, _capabilities, command) => {
        if (command.includes("select_tab")) navigated = true;
      },
    );
    await browser.page();
    const {
      tabs: [candidate],
    } = JSON.parse((await browser.call("list_tabs")).text);
    await expect(browser.call("select_tab", { tab_id: candidate.tab_id })).rejects.toThrow();
    expect(JSON.parse((await browser.call("page_info")).text).url).toBe(lease.url);
  });

  test("waits for an explicit share confirmation before asking for permission to read", async () => {
    const events: string[] = [];
    let shared = false;
    let confirm!: (accepted: boolean) => void;
    let started!: () => void;
    const confirming = new Promise<void>((resolve) => {
      started = resolve;
    });
    const browser = client(
      async () => (shared ? ok(lease) : { ok: false, error: "not_shared" }),
      async () => {
        events.push("read");
      },
      undefined,
      async (reason) => {
        events.push(reason);
        return new Promise<boolean>((resolve) => {
          confirm = resolve;
          started();
        });
      },
    );
    const pending = browser.page();
    await confirming;
    expect(events).toEqual(["share"]);
    await expect(browser.call("page_info")).rejects.toThrow();
    shared = true;
    confirm(true);
    expect((await pending).page_id).toMatch(/^[a-f0-9]{32}$/);
    expect(events).toEqual(["share", "read"]);
  });

  test.each([ExtensionRelayUnavailable, ExtensionRelayDisconnected])(
    "reports an unverified share on %s without a daily Chrome outcome",
    async (RelayError) => {
      const permission = vi.fn<ComputerPermission>();
      const confirm = vi.fn<ConfirmExtensionShare>(async () => false);
      const browser = client(
        async () => {
          throw new RelayError();
        },
        permission,
        undefined,
        confirm,
      );
      try {
        const { text } = await browser.call("page_info");
        expect(text).toMatch(/could not verify an active Chrome extension share/i);
        expect(text).toContain("the intended tab");
        expect(text).toContain("Do not replay input or switch profiles, routes, or tabs.");
        expect(
          readComputerStepOutcome([{ type: "inputText", text }], "browser_exec", false),
        ).toBeUndefined();
        expect(confirm).toHaveBeenCalledExactlyOnceWith("share", expect.any(AbortSignal));
        expect(permission).not.toHaveBeenCalled();
        expect(browser.native.calls).toBe(0);
      } finally {
        browser.close();
      }
    },
  );

  test("reports unconfirmed resumption when waiting for the user to resume times out", async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
    const permission = vi.fn<ComputerPermission>();
    const confirm = vi.fn<ConfirmExtensionShare>(async () => true);
    let probes = 0;
    const browser = client(
      async () => {
        if (++probes === 2) deadline.abort();
        return { ok: false, error: "paused", shareId: lease.shareId };
      },
      permission,
      undefined,
      confirm,
    );
    try {
      const { text } = await browser.call("page_info");
      expect(text).toContain("reported paused");
      expect(text).toContain("could not be confirmed");
      expect(text).toContain("resume sharing on the original tab");
      expect(text).toContain("fresh page_info");
      expect(text).toContain("Do not replay input or switch profiles, routes, or tabs.");
      expect(
        readComputerStepOutcome([{ type: "inputText", text }], "browser_exec", false),
      ).toBeUndefined();
      expect(confirm).toHaveBeenCalledExactlyOnceWith("resume", expect.any(AbortSignal));
      expect(probes).toBe(2);
      expect(permission).not.toHaveBeenCalled();
      expect(browser.native.calls).toBe(0);
    } finally {
      timeout.mockRestore();
      browser.close();
    }
  });

  test("a disconnected pinned share cannot authorize input or be recovered in the same turn", async () => {
    let connected = true;
    const relay = vi.fn<ExtensionRelay>(async ({ op }) => {
      if (!connected) throw new ExtensionRelayDisconnected();
      if (op === "identity") return ok(lease);
      if (op === "controls") return ok({ controls: [control] });
      throw new Error(`Unexpected relay request: ${op}`);
    });
    const permission = vi.fn<ComputerPermission>();
    const confirm = vi.fn<ConfirmExtensionShare>();
    const browser = client(relay, permission, undefined, confirm);
    try {
      const { page_id } = await browser.page();
      await browser.call("list_controls", { page_id });
      permission.mockClear();
      connected = false;
      const text = desktopToolErrorMessage("extension_share_lost");
      await expect(browser.call("click", { page_id, selector: "#play" })).rejects.toMatchObject({
        code: "extension_share_lost",
        message: text,
      });
      expect(text).toContain("may be disconnected");
      expect(text).toContain("the intended tab");
      expect(text).toContain("new turn");
      expect(text).toContain("Do not replay input or switch profiles, routes, or tabs.");
      expect(
        readComputerStepOutcome([{ type: "inputText", text }], "browser_exec", true),
      ).toBeUndefined();
      const observed = relay.mock.calls.length;
      connected = true;
      await expect(browser.page()).rejects.toMatchObject({ code: "extension_share_lost" });
      expect(relay).toHaveBeenCalledTimes(observed);
      expect(relay.mock.calls.map(([{ op }]) => op)).not.toContain("click");
      expect(confirm).not.toHaveBeenCalled();
      expect(permission).not.toHaveBeenCalled();
      expect(browser.native.calls).toBe(0);
    } finally {
      browser.close();
    }
  });

  test("refuses to resume a different share without requesting document authorization", async () => {
    let state: "active" | "paused" | "replacement" = "active";
    const replaced = { ...lease, shareId: "61ae3760-438e-4d17-998d-ef83cfaa4596" };
    const permissions: string[] = [];
    const browser = client(
      async () =>
        state === "active"
          ? ok(lease)
          : state === "paused"
            ? { ok: false, error: "paused", shareId: lease.shareId }
            : ok(replaced),
      async () => {
        permissions.push("read");
      },
      undefined,
      async (reason) => {
        expect(reason).toBe("resume");
        state = "replacement";
        return true;
      },
    );
    await browser.page();
    state = "paused";
    await expect(browser.call("page_info")).rejects.toThrow();
    await expect(browser.call("page_info")).rejects.toThrow();
    expect(permissions).toEqual(["read"]);
  });

  test("separates profile, route and single-action contracts", () => {
    expect(Buffer.byteLength(browserSpec.description)).toBeLessThanOrEqual(2048);
    const pageInfo = { action: "page_info" };
    const parse = (profile: string, target: string | undefined, actions: unknown[]) =>
      parseBrowserToolArguments({ profile, ...(target && { target }), actions });
    expect(parse("user", "extension", [pageInfo]).kind).toBe("extension");
    const extract = { action: "extract", page_id: "a".repeat(32) };
    expect(() => parse("user", "extension", [{ ...extract, limit: 2001 }])).toThrow(
      /limit must be an integer from 1 to 2000/,
    );
    expect(() => parse("user", "extension", [{ ...extract, offset: 8192 }])).toThrow(
      /offset must be an integer from 0 to 8191/,
    );
    for (const args of [
      ["fresh", "extension", [pageInfo]],
      ["saved", "extension", [pageInfo]],
      ["user", "extension", [pageInfo, pageInfo]],
      ["user", "extension", [{ ...pageInfo, pid: 321 }]],
      ["user", "extension", [{ action: "js", expression: "document.title" }]],
      [
        "user",
        "extension",
        [{ action: "click", page_id: "a".repeat(32), selector: "a".repeat(257) }],
      ],
      ["user", undefined, [pageInfo]],
    ] as const) {
      expect(() => parse(args[0], args[1], [...args[2]])).toThrow();
    }
  });

  test("approves read and submit separately; dispatches once with the observed selector and semantics", async () => {
    const approvals: string[] = [];
    const sent: string[] = [];
    const desktop = client(
      async (request) => {
        sent.push(request.op);
        if (request.op === "identity") return ok(lease);
        if (request.op === "controls") return ok({ controls: [control] });
        if (request.op === "read") return ok({ text: "visible text", truncated: true });
        expect(request).toEqual({
          op: "click",
          shareId: lease.shareId,
          tabId: lease.tabId,
          documentId: lease.documentId,
          generation: lease.generation,
          url: lease.url,
          selector: "#play",
          expectedLabel: "Play clip",
          expectedRole: "button",
        });
        return ok({ dispatched: true });
      },
      async (_target, capabilities, _command, _signal, options) => {
        approvals.push(capabilities.join(","));
        expect(options?.binding?.target.contextId).toBe(
          JSON.stringify([lease.documentId, lease.generation]),
        );
        expect(Boolean(options?.scope)).toBe(capabilities.includes("read"));
        await options?.binding?.revalidate?.();
      },
    );
    try {
      await expect(
        desktop.call("click", { page_id: "f".repeat(32), selector: "#play" }),
      ).rejects.toMatchObject({ code: "changed" });
      const { page_id } = await desktop.page();
      const data = JSON.parse(
        (await desktop.call("extract", { page_id, offset: 2, limit: 4 })).text,
      );
      expect(data).toMatchObject({ text: "sibl", next_offset: 6, source_truncated: true });
      await desktop.call("list_controls", { page_id });
      expect(
        JSON.parse((await desktop.call("click", { page_id, selector: "#play" })).text).dispatched,
      ).toBe(true);
      await expect(desktop.call("click", { page_id, selector: "#play" })).rejects.toMatchObject({
        code: "changed",
      });
      expect(approvals).toEqual(["read", "read", "read", "submit"]);
      expect(sent.filter((op) => op === "click")).toHaveLength(1);
      expect(desktop.native.calls).toBe(0);
    } finally {
      desktop.close();
    }
  });

  test("stops stale approval and refuses a replacement share in the same turn", async () => {
    let current = lease;
    let clicked = false;
    let identities = 0;
    const desktop = client(
      async ({ op }) => {
        if (op === "identity") {
          identities++;
          return ok(current);
        }
        if (op === "controls") return ok({ controls: [control] });
        clicked = true;
        return ok({ dispatched: true });
      },
      async (_target, capabilities) => {
        // Same URL and title; the tab's actual document changed while approval was open.
        if (capabilities.includes("submit")) current = { ...lease, documentId: randomUUID() };
      },
    );
    try {
      const { page_id } = await desktop.page();
      await desktop.call("list_controls", { page_id });
      await expect(desktop.call("click", { page_id, selector: "#play" })).rejects.toMatchObject({
        code: "extension_share_lost",
        message: expect.stringMatching(/sharing on the intended tab.*new turn.*Do not replay/),
      });
      const observed = identities;
      current = lease;
      await expect(desktop.page()).rejects.toMatchObject({ code: "extension_share_lost" });
      expect(identities).toBe(observed);
      expect(clicked).toBe(false);
      expect(desktop.native.calls).toBe(0);
    } finally {
      desktop.close();
    }
  });

  test("same-origin document changes require new page evidence, fresh read consent and fresh selectors", async () => {
    const box = { selector: "#field", role: "textbox", label: "Fixture name" };
    let current = lease;
    let navigateWhileApproving = true;
    let identityStale = false;
    let staleReceipts = 0;
    const submissions: unknown[] = [];
    const reads = new Set<string>();
    const desktop = client(
      async (request) => {
        if (request.op === "identity") {
          if (identityStale) {
            identityStale = false;
            staleReceipts++;
            return { ok: false, error: "stale_share" };
          }
          return ok(current);
        }
        if (request.op === "revoke") throw new Error("Unexpected revoke");
        expect(request).toMatchObject({
          shareId: current.shareId,
          tabId: current.tabId,
          documentId: current.documentId,
          generation: current.generation,
          url: current.url,
        });
        if (request.op === "controls") return ok({ controls: [box] });
        submissions.push(request);
        return ok({ dispatched: true, ...(request.op === "fill" && { matched: true }) });
      },
      async (_target, capabilities, _command, _signal, options) => {
        if (capabilities.includes("read")) {
          expect(options?.scope).toBeDefined();
          reads.add(options!.scope!);
        } else {
          expect(options?.scope).toBeUndefined();
          if (navigateWhileApproving && capabilities.includes("draft")) {
            navigateWhileApproving = false;
            identityStale = true;
            current = {
              ...lease,
              documentId: randomUUID(),
              generation: 1,
              url: new URL("next", lease.url).href,
            };
          }
        }
        await options?.binding?.revalidate?.();
      },
    );
    try {
      const old = await desktop.page();
      await desktop.call("list_controls", old);
      await expect(
        desktop.call("fill", { ...old, selector: box.selector, text: "hello" }),
      ).rejects.toMatchObject({ code: "changed" });
      expect(staleReceipts).toBe(1);
      expect(submissions).toHaveLength(0);
      const fresh = await desktop.page();
      expect(old.page_id).not.toBe(fresh.page_id);
      await expect(desktop.call("list_controls", old)).rejects.toMatchObject({ code: "changed" });
      await expect(
        desktop.call("fill", { ...fresh, selector: box.selector, text: "hello" }),
      ).rejects.toMatchObject({ code: "changed" });
      const rebound = await desktop.page();
      await desktop.call("list_controls", rebound);
      const filled = await desktop.call("fill", {
        ...rebound,
        selector: box.selector,
        text: "hello",
      });
      expect(JSON.parse(filled.text)).toMatchObject({ dispatched: true, matched: true });
      const reObserved = await desktop.page();
      await desktop.call("list_controls", reObserved);
      await desktop.call("press_key", { ...reObserved, selector: box.selector, key: "Enter" });
      expect(reads.size).toBe(2);
      expect(submissions).toMatchObject([
        { op: "fill", text: "hello", generation: 1, expectedRole: "textbox" },
        { op: "press_key", key: "Enter", generation: 1, expectedRole: "textbox" },
      ]);
      current = { ...current, generation: 2, url: "https://another.example/" };
      await expect(desktop.page()).rejects.toMatchObject({ code: "extension_share_lost" });
    } finally {
      desktop.close();
    }
  });

  test("uncertain click is blocked from replay while same-share observations continue", async () => {
    let inputs = 0;
    const desktop = client(
      async ({ op }) => {
        if (op === "identity") return ok(lease);
        if (op === "controls") return ok({ controls: [control] });
        if (op === "click") inputs++;
        throw new Error("Pipe closed before reply");
      },
      async () => {},
    );
    try {
      const { page_id } = await desktop.page();
      await desktop.call("list_controls", { page_id });
      await expect(desktop.call("click", { page_id, selector: "#play" })).rejects.toMatchObject({
        code: "computer_stopped",
      });
      const { page_id: fresh } = await desktop.page();
      await desktop.call("list_controls", { page_id: fresh });
      await expect(
        desktop.call("click", { page_id: fresh, selector: "#play" }),
      ).rejects.toMatchObject({ code: "computer_stopped" });
      expect(inputs).toBe(1);
    } finally {
      desktop.close();
    }
  });
});

test.skipIf(process.platform !== "win32")(
  "desktop Bun client exchanges exact messages with the real Chrome relay",
  () => {
    const script = fileURLToPath(new URL("./fixtures/extension-relay.bun.ts", import.meta.url));
    const desktop = fileURLToPath(new URL("../../../../", import.meta.url));
    execFileSync("bun", ["--no-env-file", script], {
      cwd: desktop,
      stdio: "pipe",
      timeout: 8_000,
    });
  },
  10_000,
);

test("observed controls remain actionable across pages without another enumeration", async () => {
  const second = { selector: "#next", label: "Next", role: "button" };
  const scans: (number | undefined)[] = [];
  const browser = client(
    async (request) => {
      if (request.op === "identity") return ok(lease);
      if (request.op === "controls") {
        scans.push(request.controlOffset);
        return request.controlOffset === 40
          ? ok({ controls: [second], next_offset: null })
          : ok({ controls: [control], next_offset: 40 });
      }
      if (request.op === "click") {
        expect(request).toMatchObject({ selector: control.selector, expectedLabel: control.label });
        return ok({ dispatched: true });
      }
      throw Error("Unexpected relay call");
    },
    async () => {},
  );
  try {
    const page = await browser.page();
    const first = JSON.parse((await browser.call("list_controls", page)).text);
    expect(first.next_offset).toBe(40);
    const last = JSON.parse(
      (await browser.call("list_controls", { ...page, offset: first.next_offset })).text,
    );
    expect(last).toMatchObject({ controls: [second], next_offset: null });
    expect(() => browser.call("list_controls", { ...page, offset: last.next_offset })).toThrow();
    expect(
      JSON.parse((await browser.call("click", { ...page, selector: control.selector })).text)
        .dispatched,
    ).toBe(true);
    expect(scans).toEqual([undefined, 40]);
  } finally {
    browser.close();
  }
});
