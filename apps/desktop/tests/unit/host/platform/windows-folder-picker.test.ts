import { describe, expect, it, vi } from "vite-plus/test";
import { createWindowsFolderPicker } from "@host/platform/windows/folderPicker/windowsFolderPicker";

function fixture() {
  const events = new EventTarget();
  const worker = Object.assign(events, { postMessage: vi.fn() });
  const fallback = vi.fn(async () => ["C:\\fallback"]);
  const startWorker = vi.fn(() => worker);
  const picker = createWindowsFolderPicker({
    owner: () => 42,
    fallback,
    startWorker,
    readyTimeoutMs: 1,
  });
  const message = (data: { type: string; paths?: string[]; showing?: boolean }) =>
    events.dispatchEvent(new MessageEvent("message", { data }));
  return { picker, worker, fallback, startWorker, message, events };
}

describe("Windows folder picker prewarm", () => {
  it("warms once without showing, and first click reuses the prepared worker", async () => {
    const { picker, worker, fallback, startWorker, message } = fixture();
    picker.warm();
    picker.warm();
    message({ type: "ready" });
    expect(startWorker).toHaveBeenCalledTimes(1);
    expect(worker.postMessage).not.toHaveBeenCalled();
    const pending = picker.pick();
    expect(picker.pick()).toBe(pending);
    expect(worker.postMessage).toHaveBeenCalledWith({ type: "pick", owner: 42 });
    message({ type: "showing" });
    message({ type: "result", paths: [] });
    await expect(pending).resolves.toEqual([]); // Cancel is not failure or fallback.
    const again = picker.pick();
    message({ type: "result", paths: ["D:\\测试"] });
    await expect(again).resolves.toEqual(["D:\\测试"]);
    expect(fallback).not.toHaveBeenCalled();
    picker.close();
    expect(worker.postMessage).toHaveBeenLastCalledWith({ type: "dispose" });
  });

  it("falls back if preparation does not finish before the early-click deadline", async () => {
    const { picker, worker, fallback, message } = fixture();
    await expect(picker.pick()).resolves.toEqual(["C:\\fallback"]);
    message({ type: "ready" });
    expect(worker.postMessage.mock.calls).toEqual([[{ type: "dispose" }]]);
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it("falls back on an explicit pre-show failure, but not on an ambiguous dispatched failure", async () => {
    const first = fixture();
    first.picker.warm();
    first.message({ type: "ready" });
    const beforeShow = first.picker.pick();
    first.message({ type: "failed", showing: false });
    await expect(beforeShow).resolves.toEqual(["C:\\fallback"]);
    const second = fixture();
    second.picker.warm();
    second.message({ type: "ready" });
    const dispatched = second.picker.pick();
    second.events.dispatchEvent(new Event("error", { cancelable: true }));
    await expect(dispatched).rejects.toThrow("Windows folder picker failed");
    expect(second.fallback).not.toHaveBeenCalled();
  });

  it("does not dispatch a late ready event or open fallback during close", async () => {
    const { picker, worker, fallback, message } = fixture();
    const pending = picker.pick();
    picker.close();
    await expect(pending).rejects.toThrow("Window closed");
    message({ type: "ready" });
    await expect(picker.pick()).rejects.toThrow("Window closed");
    expect(worker.postMessage.mock.calls).toEqual([[{ type: "dispose" }]]);
    expect(fallback).not.toHaveBeenCalled();
  });
});
