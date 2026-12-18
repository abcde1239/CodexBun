import { expect, test } from "vite-plus/test";
import { windowsStartupFrame } from "@host/platform/windowFrame.ts";

test("centers the first Windows frame and fits it proportionally within the work area", () => {
  expect(windowsStartupFrame({ x: 0, y: 0, width: 1646, height: 1029 })).toEqual({
    x: 23,
    y: 75,
    width: 1600,
    height: 880,
  });
  expect(windowsStartupFrame({ x: 200, y: 30, width: 1200, height: 800 })).toEqual({
    x: 200,
    y: 100,
    width: 1200,
    height: 660,
  });
  expect(windowsStartupFrame({ x: 0, y: 0, width: 1600, height: 720 })).toEqual({
    x: 146,
    y: 0,
    width: 1309,
    height: 720,
  });
  expect(windowsStartupFrame({ x: 0, y: 0, width: 0, height: 0 })).toEqual({
    x: 48,
    y: 32,
    width: 1600,
    height: 880,
  });
});
