import { expect, test } from "vite-plus/test";
import { parseWallpaperTheme } from "@shared/app/workbenchTheme";
import { imagePalette, initialTuning, createImageTheme } from "@shared/app/imageTheme";

test("transparent backgrounds do not outweigh visible colors or create a phantom theme", () => {
  const colors = imagePalette(
    new Uint8ClampedArray([
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 242, 240, 244, 255, 243, 241, 245, 255, 15, 63, 191, 255,
    ]),
  );
  expect(colors).toEqual(["#f3f1f5", "#0f3fbf"]);
  expect(initialTuning(colors).accent).toBe("#0f3fbf");
  expect(() => imagePalette(new Uint8ClampedArray(128))).toThrow("没有可见");
});

function ratio(a: string, b: string) {
  const l = (color: string) =>
    [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
      const x = parseInt(color.slice(i * 2 + 1, i * 2 + 3), 16) / 255;
      return sum + weight * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
    }, 0.05);
  return Math.max(l(a), l(b)) / Math.min(l(a), l(b));
}
test.each(["#000000", "#ffffff", "#808080", "#ffe400", "#184fe5"])(
  "a single-color %s image yields portable, readable light and dark themes",
  (color) => {
    for (const level of [-4, 0, 4]) {
      const theme = createImageTheme("试色", color, {
        ...initialTuning([color]),
        brightness: level,
        sidebar: level,
        contrast: -3,
      });
      expect(parseWallpaperTheme(JSON.parse(JSON.stringify(theme)))).toEqual(theme);
      for (const p of [theme.colors.light!, theme.colors.dark!]) {
        for (const [fg, bg] of [
          ["text-primary", "surface-page"],
          ["text-muted", "input-surface"],
          ["nav-text", "rail-background"],
          ["send-ink", "send-fill"],
          ["text-selected", "rail-selected"],
          ["accent", "surface-page"],
        ] as const)
          expect(ratio(p[fg]!, p[bg]!), fg + " on " + bg).toBeGreaterThanOrEqual(4.5);
      }
    }
  },
);
