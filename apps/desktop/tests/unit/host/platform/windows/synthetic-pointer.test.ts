import { expect, test } from "vite-plus/test";
import {
  runSyntheticPenPath,
  type PenActivity,
  type PenFrame,
  type PenWindow,
  type Pixel,
  type SyntheticPenTarget,
  type SyntheticPenOptions,
  type WindowsPen,
} from "@host/platform/windows/input/syntheticPointer";
import { captureRect, writePenFrame } from "@host/platform/windows/input/windowsPen";

const capture = { x: -1550, y: -25, width: 900, height: 600 };
const client = { x: -1540, y: 0, width: 880, height: 560 };
const desktop = { x: -1800, y: -40, width: 4000, height: 1200 };
const geometry = { thread: 1, dpi: 144, outer: capture, capture, client, desktop };
const target: SyntheticPenTarget = {
  pid: 1,
  windowId: 2,
  geometry,
  screenshot: { width: 450, height: 300 },
};
const points = [
  { x: 10, y: 20, atMs: 0 },
  { x: 30, y: 24, atMs: 0.25 },
  { x: 15, y: 40, atMs: 40 },
];

function fixture() {
  let time = 0;
  const controller = new AbortController();
  const events: { frame: PenFrame; point: Pixel; time: number }[] = [];
  const state = {
    window: { geometry, foreground: target.windowId } as PenWindow,
    activity: { x: 99, y: 99, tick: 12, nowTick: 1000, blocked: false } as PenActivity,
    hit: (_point: Pixel) => true,
    send: (_frame: PenFrame) => true,
    afterSleep: () => {},
    started: 0,
  };
  const pen: WindowsPen = {
    window: () => state.window,
    hit: (point) => state.hit(point),
    activity: () => ({ ...state.activity, nowTick: 1000 + time }),
    start() {
      state.started++;
      return true;
    },
    send(frame, { x, y }) {
      events.push({ frame, point: { x, y }, time });
      return state.send(frame);
    },
    close() {},
  };
  return {
    state,
    events,
    controller,
    run: (
      foreground: boolean,
      path = points,
      guard?: () => void,
      targetedMessage = false,
      batch?: SyntheticPenOptions["batch"],
    ) =>
      runSyntheticPenPath(
        pen,
        target,
        path,
        { foreground, signal: controller.signal, guard, batch },
        () => time,
        async (ms) => {
          time += ms;
          state.afterSleep();
        },
        targetedMessage,
      ),
  };
}

test("keeps a single physical contact across every sampled point, including closely timed knots", async () => {
  const { run, events } = fixture();
  await expect(run(true)).resolves.toEqual({ status: "dispatched" });
  expect(events).toEqual([
    { frame: "down", point: { x: -1530, y: 15 }, time: 0 },
    { frame: "move", point: { x: -1490, y: 23 }, time: 4 },
    { frame: "move", point: { x: -1520, y: 55 }, time: 40 },
    { frame: "up", point: { x: -1520, y: 55 }, time: 44 },
  ]);
});

test("refuses an ordinary background target and never creates a contact for an obscured or non-client point", async () => {
  const { run, state, events } = fixture();
  state.window = { ...state.window, foreground: 5 };
  await expect(run(false)).resolves.toEqual({ status: "refused", code: "background_unavailable" });
  await expect(run(true)).resolves.toEqual({ status: "refused", code: "foreground_changed" });
  state.hit = ({ x }) => x !== -1520;
  state.window = { ...state.window, foreground: target.windowId };
  await expect(run(true)).resolves.toEqual({ status: "refused", code: "target_obscured" });
  await expect(run(false, [{ ...points[0], x: 0 }, points[1]])).resolves.toEqual({
    status: "refused",
    code: "invalid_path",
  });
  expect(state.started).toBe(0);
  expect(events).toEqual([]);
});

test.each([
  [
    "foreground_changed",
    (state: ReturnType<typeof fixture>["state"]) => {
      state.window = { ...state.window, foreground: 5 };
    },
  ],
  [
    "stale_frame",
    (state: ReturnType<typeof fixture>["state"]) => {
      state.window = { ...state.window, geometry: { ...geometry, dpi: 192 } };
    },
  ],
  [
    "user_input",
    (state: ReturnType<typeof fixture>["state"]) => {
      state.activity = { ...state.activity, tick: 13 };
    },
  ],
  [
    "target_obscured",
    (state: ReturnType<typeof fixture>["state"]) => {
      state.hit = () => false;
    },
  ],
] as const)("stops and cancels the original contact on %s", async (code, update) => {
  const { run, state, events } = fixture();
  state.afterSleep = () => update(state);
  await expect(run(true)).resolves.toEqual({ status: "interrupted", code });
  expect(events.map(({ frame, point }) => [frame, point])).toEqual([
    ["down", { x: -1530, y: 15 }],
    ["cancel", { x: -1530, y: 15 }],
  ]);
});

test("cancels after revocation or a failed update, retaining the last accepted position", async () => {
  const first = fixture();
  first.state.afterSleep = () => first.controller.abort();
  await expect(first.run(true)).resolves.toEqual({ status: "interrupted", code: "cancelled" });
  expect(first.events.map(({ frame }) => frame)).toEqual(["down", "cancel"]);

  const second = fixture();
  second.state.send = (frame) => frame !== "move";
  await expect(second.run(true)).resolves.toEqual({
    status: "interrupted",
    code: "pointer_injection_failed",
  });
  expect(second.events.map(({ frame, point }) => [frame, point])).toEqual([
    ["down", { x: -1530, y: 15 }],
    ["move", { x: -1490, y: 23 }],
    ["cancel", { x: -1530, y: 15 }],
  ]);
});

test("uses the driver crop for origin and encodes virtual-screen-relative pen coordinates", () => {
  expect(captureRect(capture, { x: -1545, y: -25, width: 890, height: 595 })).toEqual({
    x: -1544,
    y: -24,
    width: 888,
    height: 593,
  });
  const bytes = Buffer.alloc(152);
  writePenFrame(bytes, "down", { x: -1490, y: 23 }, desktop);
  expect(bytes.readUInt32LE(0)).toBe(3);
  expect(bytes.readUInt32LE(8)).toBe(3);
  expect(bytes.readUInt32LE(20)).toBe(0x10006);
  expect(bytes.readInt32LE(40)).toBe(310);
  expect(bytes.readInt32LE(44)).toBe(63);
  expect(bytes.readUInt32LE(112)).toBe(512);
  writePenFrame(bytes, "cancel", { x: -1490, y: 23 }, desktop);
  expect(bytes.readUInt32LE(20)).toBe(0x48000);
  expect(bytes.readUInt32LE(112)).toBe(0);
});

test("allows recent pen promotion at the last sent point, while cancelling on a later physical click", async () => {
  const f = fixture();
  f.state.afterSleep = () => {
    const last = f.events.at(-1)!;
    if (last.frame === "up" || last.frame === "cancel") return;
    const tick = 1000 + last.time;
    f.state.activity = { ...last.point, tick, nowTick: tick + 4, blocked: last.frame === "move" };
  };
  await expect(f.run(true)).resolves.toEqual({ status: "interrupted", code: "user_input" });
  expect(f.events.map(({ frame }) => frame)).toEqual(["down", "move", "cancel"]);
});

test("the same authorized foreground request can start a second stroke after its own pen input", async () => {
  const f = fixture();
  f.state.afterSleep = () => {
    const last = f.events.at(-1)!;
    if (last.frame === "up" || last.frame === "cancel") return;
    const tick = 1000 + last.time;
    f.state.activity = { ...last.point, tick, nowTick: tick + 4, blocked: false };
  };
  await expect(f.run(true)).resolves.toEqual({ status: "dispatched" });
  await expect(f.run(true)).resolves.toEqual({ status: "dispatched" });
  expect(f.events.map(({ frame }) => frame)).toEqual([
    "down",
    "move",
    "move",
    "up",
    "down",
    "move",
    "move",
    "up",
  ]);
});

test("a revoked authorization cancels before sending the next addressed or foreground frame", async () => {
  for (const targetedMessage of [false, true]) {
    const f = fixture();
    let revoked = false;
    f.state.afterSleep = () => {
      revoked = true;
    };
    if (targetedMessage) f.state.window = { ...f.state.window, foreground: 72 };
    await expect(
      f.run(
        !targetedMessage,
        points,
        () => {
          if (revoked) throw new Error("revoked");
        },
        targetedMessage,
      ),
    ).resolves.toEqual({ status: "interrupted", code: "cancelled" });
    expect(f.events.map(({ frame }) => frame)).toEqual(["down", "cancel"]);
  }
});

test("allows outside pointer activity during targeted delivery and cancels when the user moves into the target", async () => {
  const f = fixture();
  f.state.window = { ...f.state.window, foreground: 72 };
  f.state.activity = { ...f.state.activity, tick: 998 };
  f.state.afterSleep = () => {
    const moved = f.events.at(-1)!.frame === "move";
    f.state.activity = { ...f.state.activity, x: moved ? -1530 : 120, y: 15, tick: 1002 };
  };
  await expect(f.run(false, points, undefined, true)).resolves.toEqual({
    status: "interrupted",
    code: "user_input",
  });
  expect(f.events.map(({ frame }) => frame)).toEqual(["down", "move", "cancel"]);
});

test("refuses a batch before the first press when a later stroke crosses the locked child", async () => {
  const f = fixture();
  f.state.window = { ...f.state.window, foreground: 72 };
  f.state.hit = (point) => point.x < -1400;
  const batch = [
    points,
    [
      { x: 120, y: 60, atMs: 100 },
      { x: 130, y: 75, atMs: 120 },
    ],
  ];
  await expect(f.run(false, points, undefined, true, batch)).resolves.toEqual({
    status: "refused",
    code: "background_unavailable",
  });
  expect(f.state.started).toBe(0);
  expect(f.events).toEqual([]);
});

test("routes successive calls for the same batch in order and rejects rewriting a planned stroke", async () => {
  const f = fixture();
  f.state.window = { ...f.state.window, foreground: 72 };
  const second = [
    { x: 50, y: 55, atMs: 0 },
    { x: 60, y: 70, atMs: 20 },
  ];
  const batch = [points, second.map((p) => ({ ...p, atMs: p.atMs + 100 }))];
  await expect(f.run(false, points, undefined, true, batch)).resolves.toEqual({
    status: "dispatched",
  });
  await expect(f.run(false, second, undefined, true, batch)).resolves.toEqual({
    status: "dispatched",
  });
  expect(f.events.map(({ frame }) => frame)).toEqual([
    "down",
    "move",
    "move",
    "up",
    "down",
    "move",
    "up",
  ]);
  await expect(f.run(false, second, undefined, true, batch)).resolves.toEqual({
    status: "refused",
    code: "invalid_path",
  });
});

test("allows an idle cursor resting inside a window until it moves", async () => {
  const f = fixture();
  f.state.activity = { ...f.state.activity, x: -1530, y: 15 };
  f.state.afterSleep = () => {
    if (f.events.at(-1)?.frame === "move") f.state.activity = { ...f.state.activity, x: -1531 };
  };
  await expect(f.run(false, points, undefined, true)).resolves.toEqual({
    status: "interrupted",
    code: "user_input",
  });
  expect(f.events.map(({ frame }) => frame)).toEqual(["down", "move", "cancel"]);
});
