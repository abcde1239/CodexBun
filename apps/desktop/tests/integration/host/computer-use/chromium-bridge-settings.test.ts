import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vite-plus/test";
import { createChromiumBridgeManager } from "@host/tools/browser/extension/bridgeManager.ts";
import { resolveChromiumBridgePaths } from "@host/platform/windows/chromiumBridge.ts";
import {
  ExtensionRelayDisconnected,
  ExtensionRelayUnavailable,
  type ExtensionRelay,
} from "@host/tools/browser/extension/relay.ts";

const binding = {
  shareId: "9d101427-023d-41fd-9122-f29fc613dfa0",
  generation: 1,
  documentId: "doc",
  tabId: 42,
  url: "https://example.test/",
};

function environment(relay: ExtensionRelay) {
  return {
    windows: true,
    bundled: async () => true,
    run: vi.fn<NonNullable<Parameters<typeof createChromiumBridgeManager>[0]>["run"]>(),
    openExtensionDirectory: vi.fn(async () => {}),
    relay,
  };
}

test("status is read-only and disabling revokes the bound share without leaking page details", async () => {
  const events: string[] = [];
  const relay = vi.fn<ExtensionRelay>().mockImplementation(async (command) => {
    events.push(command.op);
    if (command.op === "identity") return { ok: true, value: { ...binding, title: "private" } };
    expect(command).toEqual({ op: "revoke", shareId: binding.shareId });
    return { ok: true, value: { revoked: true } };
  });
  const deps = environment(relay);
  deps.run.mockImplementation(async (operation) => {
    events.push(operation);
    return operation === "Disable" ? "disabled" : "registered";
  });
  const manager = createChromiumBridgeManager(deps);
  const status = manager.manage({ action: "status" });
  const disable = manager.manage({ action: "disable" });
  expect(await status).toEqual({ registration: "registered", share: "active" });
  expect(await disable).toEqual({ registration: "disabled", share: "inactive" });
  expect(events).toEqual(["Status", "identity", "Disable", "identity", "revoke"]);
});

test("a missing bridge remains unregistered until a user enables it", async () => {
  const deps = environment(async () => {
    throw new ExtensionRelayUnavailable();
  });
  deps.run.mockResolvedValueOnce("missing").mockResolvedValueOnce("registered");
  const manager = createChromiumBridgeManager(deps);
  expect(deps.run).not.toHaveBeenCalled();
  expect(await manager.manage({ action: "status" })).toEqual({
    registration: "missing",
    share: "inactive",
  });
  expect(deps.run).toHaveBeenCalledExactlyOnceWith("Status");
  expect(await manager.manage({ action: "enable" })).toEqual({
    registration: "registered",
    share: "inactive",
  });
  expect(deps.run.mock.calls).toEqual([["Status"], ["Enable"]]);
});

test("a stale share does not confirm that sharing ended", async () => {
  const relay = vi.fn<ExtensionRelay>().mockResolvedValue({ ok: false, error: "stale_share" });
  const deps = environment(relay);
  deps.run.mockResolvedValue("disabled");
  expect(await createChromiumBridgeManager(deps).manage({ action: "disable" })).toEqual({
    registration: "disabled",
    share: "unknown",
  });
  expect(relay).toHaveBeenCalledTimes(1);
  relay.mockRejectedValueOnce(new ExtensionRelayDisconnected());
  expect(await createChromiumBridgeManager(deps).manage({ action: "disable" })).toEqual({
    registration: "disabled",
    share: "unknown",
  });
  expect(relay).toHaveBeenCalledTimes(2);
});

test("the source host finds both repository assets without using cwd", () => {
  const hostModule = new URL(
    "../../../../src/host/platform/windows/chromiumBridge.ts",
    import.meta.url,
  );
  const desktopRoot = fileURLToPath(new URL("../../../../", import.meta.url));
  expect(resolveChromiumBridgePaths(hostModule.href, process.execPath)).toEqual({
    script: resolve(desktopRoot, "native/chromium/install-host.ps1"),
    extensionDirectory: resolve(desktopRoot, "../chromium-extension"),
    sourceBun: process.execPath,
  });
});

test("a bundled host still resolves resources from its executable", () => {
  const binary = resolve(dirname(fileURLToPath(import.meta.url)), "fixture/bin/bun.exe");
  const packaged = resolve(dirname(binary), "../Resources/app");
  const bundle = new URL("file:///runtime/Resources/app/bun/index.js");
  expect(resolveChromiumBridgePaths(bundle.href, binary)).toEqual({
    script: resolve(packaged, "chromium-native/install-host.ps1"),
    extensionDirectory: resolve(packaged, "chromium-extension"),
  });
});
