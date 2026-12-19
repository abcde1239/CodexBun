import { dirname, resolve } from "node:path";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { agentDiagnosticsRequests } from "@host/app/window/rpc/agentDiagnosticsRequests.ts";

const service = vi.hoisted(() => ({
  status: vi.fn(),
  setEnabled: vi.fn(),
  export: vi.fn(),
  cancelExport: vi.fn(),
}));
vi.mock("@host/app/observability/diagnostics.ts", () => ({ diagnostics: service }));

beforeEach(() => vi.resetAllMocks());

it("makes an unavailable window incapable of enabling or exporting diagnostics", async () => {
  const pickDirectory = vi.fn();
  const { agentDiagnostics } = agentDiagnosticsRequests({
    owner: {},
    available: () => false,
    pickDirectory,
  });
  await expect(agentDiagnostics({ action: "enable" })).rejects.toThrow("unavailable");
  await expect(agentDiagnostics({ action: "export" })).rejects.toThrow("unavailable");
  expect(service.setEnabled).not.toHaveBeenCalled();
  expect(service.export).not.toHaveBeenCalled();
  expect(pickDirectory).not.toHaveBeenCalled();
});

it("chooses a host-owned ZIP path and sends cancellation using the same owner", async () => {
  const owner = {};
  const directory = resolve("diagnostics-export");
  const pickDirectory = vi.fn<() => Promise<string[]>>().mockResolvedValue([directory]);
  const { agentDiagnostics } = agentDiagnosticsRequests({
    owner,
    available: () => true,
    pickDirectory,
  });
  const destinations: (string | undefined)[] = [];
  service.export.mockImplementation(
    async (_owner, destination: () => Promise<string | undefined>) => {
      const path = await destination();
      destinations.push(path);
      return { status: path ? "exported" : "cancelled" };
    },
  );
  service.status.mockReturnValue({ enabled: true, exporting: false });

  const injectedPath = { action: "export", destination: "not-a-host-path" } as const;
  await expect(agentDiagnostics(injectedPath)).resolves.toEqual({
    kind: "export",
    result: { status: "exported" },
  });
  expect(service.export).toHaveBeenLastCalledWith(owner, expect.any(Function), {
    includeDetails: false,
  });
  expect(dirname(destinations[0]!)).toBe(directory);
  expect(destinations[0]).toMatch(/codexbun-diagnostics-[\da-f-]+\.zip$/);
  pickDirectory.mockResolvedValueOnce([]);
  await expect(agentDiagnostics({ action: "export", includeDetails: true })).resolves.toEqual({
    kind: "export",
    result: { status: "cancelled" },
  });
  expect(service.export).toHaveBeenLastCalledWith(owner, expect.any(Function), {
    includeDetails: true,
  });
  expect(destinations[1]).toBeUndefined();
  await agentDiagnostics({ action: "cancelExport" });
  expect(service.cancelExport).toHaveBeenCalledExactlyOnceWith(owner);
  await agentDiagnostics({ action: "stop" });
  expect(service.setEnabled).toHaveBeenCalledExactlyOnceWith(false);
});
