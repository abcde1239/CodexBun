import { expect, test } from "vite-plus/test";
import {
  runSyntheticPenPath,
  type SyntheticPenTarget,
  type WindowsPen,
} from "../../../../../src/host/platform/windows/input/syntheticPointer.ts";
import {
  createWindowDrag,
  createWindowDragLock,
  type WindowDragMessages,
} from "../../../../../src/host/platform/windows/input/windowDrag.ts";

const rect = { x: 100, y: 100, width: 100, height: 100 };
const target: SyntheticPenTarget = {
  pid: 1,
  windowId: 2,
  geometry: {
    thread: 23,
    dpi: 96,
    outer: rect,
    client: rect,
    capture: rect,
    desktop: { x: 0, y: 0, width: 200, height: 200 },
  },
  screenshot: { width: 100, height: 100 },
};
const points = [
  { x: 10, y: 10, atMs: 0 },
  { x: 60, y: 15, atMs: 16 },
  { x: 12, y: 40, atMs: 32 },
];

function fixture() {
  const abort = new AbortController();
  let now = 0;
  const pen: WindowsPen = {
    window: () => ({ geometry: target.geometry, foreground: 99 }),
    hit: () => true,
    start: () => {
      throw new Error("background must never create a digitizer");
    },
    send: () => {
      throw new Error("background must never send a pen frame");
    },
    activity: () => ({ x: 5, y: 6, tick: 9, nowTick: 1500, blocked: false }),
    close() {},
  };
  const posted: number[][] = [];
  const messages: WindowDragMessages = {
    recipient: () => ({ hwnd: 3, thread: 23, classAtom: 101 }),
    client: (_, { x, y }) => ({ x: x - 100, y: y - 100 }),
    post({ hwnd }, message, buttons, position) {
      posted.push([hwnd, message, buttons, position]);
      return true;
    },
    close() {},
  };
  const open = (lock = createWindowDragLock()) => createWindowDrag(pen, messages, lock);
  const screen = (p: typeof points) => p.map(({ x, y }) => ({ x: x + rect.x, y: y + rect.y }));
  const run = (onPoint?: () => void, lease = open(), stroke = points) => {
    lease.preflight(screen(stroke));
    return runSyntheticPenPath(
      lease,
      target,
      stroke,
      { foreground: false, signal: abort.signal, onPoint },
      () => now,
      async (time) => {
        now += time;
      },
      true,
    );
  };
  return { abort, messages, posted, run, open, screen };
}

test("posts a complete curved drag to the same child's client coordinates", async () => {
  const { posted, run } = fixture();
  expect(await run()).toMatchObject({ status: "dispatched" });
  expect(posted).toEqual([
    [3, 0x0201, 1, (10 << 16) | 10],
    [3, 0x0200, 1, (15 << 16) | 60],
    [3, 0x0200, 1, (40 << 16) | 12],
    [3, 0x0202, 0, (40 << 16) | 12],
  ]);
});

test("refuses the entire stroke if a waypoint hits a different child or cannot be encoded", async () => {
  const { posted, messages, run } = fixture();
  messages.recipient = ({ x }) => ({ hwnd: x > 150 ? 4 : 3, thread: 23, classAtom: 101 });
  expect(await run()).toMatchObject({ status: "refused", code: "background_unavailable" });
  expect(posted).toEqual([]);
  messages.recipient = () => ({ hwnd: 3, thread: 23, classAtom: 101 });
  messages.client = () => ({ x: 0x8000, y: 0 });
  expect(await run()).toMatchObject({ status: "refused", code: "background_unavailable" });
  expect(posted).toEqual([]);
});

test("stops on cancellation or changed child mapping and releases only at the last accepted point", async () => {
  const cancelled = fixture();
  expect(await cancelled.run(() => cancelled.abort.abort())).toMatchObject({
    status: "interrupted",
    code: "cancelled",
  });
  expect(cancelled.posted).toEqual([
    [3, 0x0201, 1, (10 << 16) | 10],
    [3, 0x0202, 0, (10 << 16) | 10],
  ]);
  const moved = fixture();
  expect(
    await moved.run(() => {
      moved.messages.client = (_, { x, y }) => ({ x: x - 95, y: y - 100 });
    }),
  ).toMatchObject({ status: "interrupted", code: "target_obscured" });
  expect(moved.posted).toEqual(cancelled.posted);
});

test("refuses to start a batch if its later stroke resolves to another child", () => {
  const { posted, messages, open, screen } = fixture();
  messages.recipient = ({ x }) => ({ hwnd: x > 175 ? 4 : 3, thread: 23, classAtom: 101 });
  const lease = open();
  const second = points.map((point) => ({ ...point, x: point.x + 25 }));
  expect(lease.preflight(screen([...points, ...second]))).toBe(false);
  expect(lease.start()).toBe(false);
  expect(lease.send("down", screen(points)[0])).toBe(false);
  expect(lease.preflight(screen(points))).toBe(false);
  expect(posted).toEqual([]);
});

test("keeps the initial child and mapping after release between strokes", async () => {
  const { posted, messages, run, open, screen } = fixture();
  const second = points.map((point) => ({ ...point, x: point.x + 25 }));
  const lock = createWindowDragLock();
  const initial = open(lock);
  expect(initial.preflight(screen([...points, ...second]))).toBe(true);
  expect(await run(undefined, initial)).toMatchObject({ status: "dispatched" });
  initial.close();
  const lease = open(lock);
  expect(await run(undefined, lease, second)).toMatchObject({ status: "dispatched" });
  expect(posted.filter((entry) => entry[1] === 0x0201).map((entry) => entry[0])).toEqual([3, 3]);
  messages.client = (_, { x, y }) => ({ x: x - 99, y: y - 100 });
  expect(await run(undefined, lease, second)).toMatchObject({
    status: "refused",
    code: "background_unavailable",
  });
  messages.client = (_, { x, y }) => ({ x: x - 100, y: y - 100 });
  messages.recipient = () => ({ hwnd: 4, thread: 23, classAtom: 101 });
  expect(await run(undefined, lease, second)).toMatchObject({
    status: "refused",
    code: "background_unavailable",
  });
  expect(posted).toHaveLength(8);
});
