import { expect, test } from "vite-plus/test";
import { planGesture } from "../../../../src/host/tools/computer/gesture/path.ts";

test("keeps corners inside one stroke and allocates their time by distance", () => {
  const [stroke] = planGesture({
    path: [
      [0, 0],
      [30, 0],
      [30, 70],
    ],
    duration_ms: 100,
  })!;
  expect(stroke[0]).toEqual({ x: 0, y: 0, atMs: 0 });
  expect(stroke).toContainEqual({ x: 30, y: 0, atMs: 30 });
  expect(stroke).toContainEqual({ x: 30, y: 34, atMs: 64 });
  expect(stroke.at(-1)).toEqual({ x: 30, y: 70, atMs: 100 });
});

test("keeps separate strokes on one distance-weighted clock without sampling gaps as drags", () => {
  const [first, second] = planGesture({
    paths: [
      [
        [0, 0],
        [10, 0],
      ],
      [
        [50, 50],
        [90, 50],
      ],
    ],
    path_style: "linear",
    duration_ms: 3,
  })!;
  expect(first).toEqual([
    { x: 0, y: 0, atMs: 0 },
    { x: 10, y: 0, atMs: 0.6 },
  ]);
  expect(second).toEqual([
    { x: 50, y: 50, atMs: 0.6 },
    { x: 90, y: 50, atMs: 3 },
  ]);
  const segmented = planGesture({
    path: [
      [1, 1],
      [1, 2],
      [1, 11],
    ],
    path_style: "segmented",
    duration_ms: 1,
  });
  expect(segmented).toEqual([
    [
      { x: 1, y: 1, atMs: 0 },
      { x: 1, y: 2, atMs: 0.1 },
    ],
    [
      { x: 1, y: 2, atMs: 0.1 },
      { x: 1, y: 11, atMs: 1 },
    ],
  ]);
});

test("keeps cubic arcs and their shared anchor even with a sub-frame stroke", () => {
  const [stroke] = planGesture({
    path: [
      [0, 100],
      [0, 0],
      [100, 0],
      [100, 100],
      [100, 200],
      [200, 200],
      [200, 100],
    ],
    path_style: "bezier",
    duration_ms: 1,
  })!;
  expect(stroke.map(({ x, y }) => [x, y])).toEqual([
    [0, 100],
    [16, 44],
    [50, 25],
    [84, 44],
    [100, 100],
    [116, 156],
    [150, 175],
    [184, 156],
    [200, 100],
  ]);
  expect(stroke[4].atMs).toBeCloseTo(0.5);
  expect(stroke.at(-1)?.atMs).toBe(1);
  expect(stroke.slice(1).every(({ atMs }, index) => atMs > stroke[index].atMs)).toBe(true);
});

test("samples cubic progress by arc length rather than control parameter", () => {
  const [stroke] = planGesture({
    path: [
      [0, 0],
      [0, 0],
      [0, 0],
      [100, 0],
    ],
    path_style: "bezier",
    duration_ms: 100,
  })!;
  expect(stroke).toContainEqual({ x: 32, y: 0, atMs: 32 });
  expect(stroke).toContainEqual({ x: 64, y: 0, atMs: 64 });
  const [closed] = planGesture({
    path: [
      [20, 20],
      [180, 20],
      [180, 20],
      [20, 20],
    ],
    path_style: "bezier",
    duration_ms: 1,
  })!;
  expect(closed).toContainEqual({ x: 140, y: 20, atMs: 0.5 });
  expect(closed.at(-1)).toEqual({ x: 20, y: 20, atMs: 1 });
});

test("ease in/out moves more slowly at each end and does not change duration", () => {
  const [stroke] = planGesture({
    path: [
      [0, 0],
      [100, 0],
    ],
    speed_profile: "ease_in_out",
    duration_ms: 160,
  })!;
  expect(stroke).toContainEqual({ x: 3, y: 0, atMs: 16 });
  expect(stroke).toContainEqual({ x: 50, y: 0, atMs: 80 });
  expect(stroke).toContainEqual({ x: 97, y: 0, atMs: 144 });
  expect(stroke.at(-1)).toEqual({ x: 100, y: 0, atMs: 160 });
});

test("bounds samples and keeps integer pixels even for long paths at extreme coordinates", () => {
  const path = Array.from({ length: 128 }, (_, index) => [index % 2 ? 0 : 2 ** 31 - 1, index]);
  const [stroke] = planGesture({ path, duration_ms: 3000 })!;
  expect(stroke.length).toBeLessThanOrEqual(128 + Math.floor(3000 / 16));
  expect(stroke).toContainEqual({ x: 2 ** 31 - 1, y: 0, atMs: 0 });
  expect(stroke.at(-1)).toEqual({ x: 0, y: 127, atMs: 3000 });
  expect(stroke.every(({ x, y }) => Number.isInteger(x) && Number.isInteger(y))).toBe(true);
  expect(stroke.slice(1).every(({ atMs }, index) => atMs > stroke[index].atMs)).toBe(true);
  const [onePixel] = planGesture({
    path: [
      [0, 0],
      [1, 0],
    ],
    duration_ms: 3000,
  })!;
  expect(onePixel).toHaveLength(3);
  expect(onePixel.at(-1)).toEqual({ x: 1, y: 0, atMs: 3000 });
});

test("rejects malformed, conflicting, and unbounded paths without a partial plan", () => {
  const path = [
    [0, 0],
    [1, 1],
  ];
  expect(planGesture({})).toBeUndefined();
  expect(planGesture({ path, paths: [path] })).toBeUndefined();
  expect(planGesture({ path, duration_ms: 0 })).toBeUndefined();
  expect(planGesture({ path, duration_ms: 3000.1 })).toBeUndefined();
  expect(planGesture({ path, duration_ms: 3001 })).toBeUndefined();
  expect(planGesture({ path, speed_profile: null })).toBeUndefined();
  expect(planGesture({ path, path_style: "bezier" })).toBeUndefined();
  expect(planGesture({ path: [...path, [2, 2]], path_style: "linear" })).toBeUndefined();
  expect(
    planGesture({
      path: [
        [-1, 0],
        [0, 0],
      ],
    }),
  ).toBeUndefined();
  expect(
    planGesture({
      path: [
        [0, 0],
        [2 ** 31, 0],
      ],
    }),
  ).toBeUndefined();
  expect(
    planGesture({
      path: [
        [0, 0],
        [0.5, 1],
      ],
    }),
  ).toBeUndefined();
  expect(
    planGesture({
      paths: [
        path,
        [
          [1, 1],
          [1, 1],
        ],
      ],
    }),
  ).toBeUndefined();
  expect(planGesture({ paths: Array.from({ length: 9 }, () => path) })).toBeUndefined();
  expect(
    planGesture({
      paths: Array.from({ length: 8 }, (_, k) => Array.from({ length: k + 13 }, (_, i) => [i, 0])),
    }),
  ).toBeUndefined();
  expect(
    planGesture({ path: Array.from({ length: 10 }, (_, i) => [0, i]), path_style: "segmented" }),
  ).toBeUndefined();
});
