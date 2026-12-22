// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { ComputerStorageSettings } from "@renderer/features/settings/components/storage/ComputerStorageSettings";
import type {
  ComputerStorageEntry,
  ComputerStorageInventory,
  ComputerStorageRequest,
  ComputerStorageResult,
} from "@shared/computer/computerStorage";

const manage = vi.hoisted(() =>
  vi.fn<(input: ComputerStorageRequest) => Promise<ComputerStorageResult>>(),
);
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: { manageComputerStorage: manage } }),
}));
const base = { application: "播放器", bytes: 1024, lastUsedAt: null, protection: null } as const;
const entries = {
  driver: {
    ...base,
    application: null,
    kind: "driver",
    key: "driver",
    purpose: "cua-driver",
    protection: "readOnly",
  },
  component: { ...base, kind: "component", key: "c", purpose: "窗口桥接" },
  temporary: { ...base, kind: "temporary", key: "t", purpose: "临时截帧" },
  protected: { ...base, kind: "temporary", key: "busy", purpose: "任务暂存", protection: "active" },
  retained: {
    ...base,
    kind: "diagnostic",
    key: "record",
    purpose: "错误记录",
    retainedReason: "用户保留",
  },
} satisfies Record<string, ComputerStorageEntry>;
function inventory(
  rows: ComputerStorageEntry[],
  status: ComputerStorageInventory["status"] = "ready",
): ComputerStorageInventory {
  return {
    status,
    entries: rows,
    totalBytes: rows.length * 1024,
    reclaimableBytes: rows.filter((r) => !r.protection && r.kind !== "diagnostic").length * 1024,
    componentBytes: rows.filter((r) => r.kind === "component").length * 1024,
    policy: { budgetMiB: 100, unusedDays: 30 },
    overBudget: false,
  };
}
async function render(rows: ComputerStorageEntry[], status?: ComputerStorageInventory["status"]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  manage.mockResolvedValueOnce({ action: "inventory", inventory: inventory(rows, status) });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<ComputerStorageSettings />));
  return {
    host,
    cleanup: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}
function button(host: HTMLElement, name: string) {
  const node = [...host.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === name || b.textContent === name,
  );
  if (!node) throw Error(`Missing button: ${name}`);
  return node;
}
const click = async (node: HTMLElement) => act(async () => node.click());
const preview = (rows: ComputerStorageEntry[]): ComputerStorageResult => ({
  action: "preview",
  version: "verified-preview",
  entries: rows,
  estimatedBytes: rows.length * 1024,
});
afterEach(() => {
  vi.unstubAllGlobals();
  manage.mockReset();
});

test("the driver stays read-only and is not treated as a task file", async () => {
  const { host, cleanup } = await render([entries.driver]);
  try {
    expect(host.textContent).toContain("基础驱动");
    expect(host.textContent).toContain("只读，不参与清理");
    expect(host.textContent).toContain("暂无应用组件或任务文件");
    expect(host.textContent).toContain("可释放 0 B");
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
    expect(host.textContent).not.toContain("预览清理");
    expect(manage.mock.calls).toEqual([[{ action: "inventory" }]]);
  } finally {
    await cleanup();
  }
});

test("a keyboard cancellation returns focus, and batch cleanup passes the preview token without protected or retained rows", async () => {
  const { host, cleanup } = await render(Object.values(entries));
  try {
    const group = host.querySelector<HTMLDetailsElement>("details")!;
    group.open = true;
    const [all, component, , protectedRow] = [
      ...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    ];
    const single = button(host, "预览清理 窗口桥接");
    expect(protectedRow!.disabled).toBe(true);
    expect(button(host, "预览清理 任务暂存").disabled).toBe(true);
    await click(component!);
    expect(all!.indeterminate).toBe(true);
    manage.mockResolvedValueOnce(preview([entries.component]));
    await click(single);
    expect(document.activeElement).toBe(button(host, "取消"));
    await act(async () =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(document.activeElement).toBe(single);
    expect(manage.mock.calls.map(([request]) => request.action)).toEqual(["inventory", "preview"]);
    await click(all!);
    expect(all!.checked).toBe(true);
    const bulk = button(host, "预览清理所选（2）");
    manage.mockResolvedValueOnce(preview([entries.component, entries.temporary]));
    await click(bulk);
    expect(manage).toHaveBeenLastCalledWith({ action: "preview", keys: ["c", "t"] });
    expect(host.textContent).toContain("下次使用时可能需要重新准备组件");
    let finish: (value: ComputerStorageResult) => void = () => {};
    manage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const confirm = button(host, "确认清理");
    await act(async () => {
      confirm.click();
      confirm.click();
    });
    expect(confirm.disabled).toBe(true);
    expect(manage.mock.calls.filter(([r]) => r.action === "confirm")).toEqual([
      [{ action: "confirm", version: "verified-preview", keys: ["c", "t"] }],
    ]);
    await act(async () =>
      finish({
        action: "confirm",
        status: "completed",
        deletedBytes: 1024,
        deletedCount: 1,
        skipped: [],
        failed: ["t"],
        inventory: inventory([
          entries.driver,
          entries.temporary,
          entries.protected,
          entries.retained,
        ]),
      }),
    );
    expect(host.textContent).toContain("已删除 1 项，释放 1 KiB");
    expect(document.querySelector('.app-notification [role="alert"]')!.textContent).toContain(
      "可重新预览",
    );
    expect(document.activeElement).toBe(button(host, "刷新应用组件与任务文件"));
    expect(button(host, "预览清理 临时截帧").disabled).toBe(false);
  } finally {
    await cleanup();
  }
});

test("stale cleanup refreshes eligibility; retained records can be previewed only by themselves", async () => {
  const { host, cleanup } = await render([entries.component, entries.retained], "partial");
  try {
    expect(host.textContent).toContain("已占用 至少 2 KiB");
    const record = button(host, "预览清理 错误记录");
    manage.mockResolvedValueOnce(preview([entries.retained]));
    await click(record);
    expect(host.textContent).toContain("保留的记录删除后无法重建");
    expect(manage).toHaveBeenLastCalledWith({ action: "preview", keys: ["record"] });
    await click(button(host, "取消"));
    manage.mockResolvedValueOnce(preview([entries.component]));
    await click(button(host, "预览清理 窗口桥接"));
    manage.mockResolvedValueOnce({
      action: "confirm",
      status: "stale",
      deletedBytes: 0,
      deletedCount: 0,
      skipped: [],
      failed: [],
      inventory: inventory([{ ...entries.component, protection: "modified" }, entries.retained]),
    });
    await click(button(host, "确认清理"));
    expect(document.querySelector('.app-notification [role="alert"]')!.textContent).toContain(
      "清理预览已失效，未删除文件",
    );
    expect(button(host, "预览清理 窗口桥接").disabled).toBe(true);
    expect(document.activeElement).toBe(button(host, "刷新应用组件与任务文件"));
  } finally {
    await cleanup();
  }
});

test("the preview discloses omitted files and only submits the remaining keys", async () => {
  const { host, cleanup } = await render([entries.component, entries.temporary]);
  try {
    const all = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await click(all);
    manage.mockResolvedValueOnce(preview([entries.temporary]));
    await click(button(host, "预览清理所选（2）"));
    expect(host.textContent).toContain("有 1 项已变化或不可清理，未纳入本次预览");
    manage.mockResolvedValueOnce({
      action: "confirm",
      status: "completed",
      deletedBytes: 1024,
      deletedCount: 1,
      skipped: [],
      failed: [],
      inventory: inventory([{ ...entries.component, protection: "active" }]),
    });
    await click(button(host, "确认清理"));
    expect(manage).toHaveBeenLastCalledWith({
      action: "confirm",
      version: "verified-preview",
      keys: ["t"],
    });
  } finally {
    await cleanup();
  }
});

test("a policy write uses the entered values and restores the acknowledged policy on failure", async () => {
  const { host, cleanup } = await render([]);
  try {
    const budget = host.querySelector<HTMLInputElement>('input[type="number"]')!;
    expect(budget.value).toBe("100");
    await act(async () => {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
      descriptor.set!.call(budget, "75");
      budget.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(budget.value).toBe("75");
    manage.mockRejectedValueOnce(Error("write failed"));
    await click(button(host, "保存"));
    expect(manage).toHaveBeenLastCalledWith({
      action: "savePolicy",
      policy: { budgetMiB: 75, unusedDays: 30 },
    });
    expect(budget.value).toBe("100");
    expect(document.querySelector('.app-notification [role="alert"]')!.textContent).toContain(
      "已恢复原设置",
    );
  } finally {
    await cleanup();
  }
});
