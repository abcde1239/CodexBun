import assert from "node:assert/strict";
import { mkdtemp, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { zipSync } from "fflate";
import { wallpaperThemeRequests } from "@host/app/window/rpc/wallpaperThemeRequests";
import { defaultWallpaperTheme, parseWallpaperTheme } from "@shared/app/workbenchTheme";

const dir = process.argv[2]!;
const original = join(dir, "原图.png");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jM1sAAAAASUVORK5CYII=",
  "base64",
);
await writeFile(original, png);
let selected: string | undefined;
const source = wallpaperThemeRequests(
  join(dir, "source"),
  async () => (selected ? [selected] : []),
  async () => [dir],
);
assert.equal(await source.pickThemeWallpaper(), null);
selected = original;
const image = await source.pickThemeWallpaper();
assert.ok(image);
const settings = {
  ...defaultWallpaperTheme,
  palette: "paper-blue" as const,
  name: "夜色 主题",
  cover: "contain" as const,
  position: "top" as const,
  showInChat: true,
  chatWallpaperOpacity: 42,
  overlayOpacity: 25,
  showWelcome: false,
  sidebarBlur: 14,
  projectListOpacity: 38,
  readingOpacity: 87,
  readingBlur: 16,
  topbarOpacity: 89,
  frameInPane: true,
  colors: {
    dark: { "rail-background": "#24212d", "workbench-project-list-background": "#332a40" },
  },
};
const legacy = parseWallpaperTheme({
  ...settings,
  showWelcome: undefined,
  sidebarBlur: undefined,
  projectListOpacity: undefined,
  readingOpacity: undefined,
  readingBlur: undefined,
  topbarOpacity: undefined,
  frameInPane: undefined,
  colors: undefined,
});
assert.equal(legacy.showWelcome, true);
assert.equal(legacy.sidebarBlur, 0);
assert.equal(legacy.projectListOpacity, 0);
assert.equal(legacy.readingOpacity, 100);
assert.equal(legacy.topbarOpacity, 100);
assert.equal(legacy.readingBlur, 0);
assert.equal(legacy.frameInPane, false);
assert.throws(() => parseWallpaperTheme({ ...settings, readingBlur: 25 }));
assert.throws(() => parseWallpaperTheme({ ...settings, projectListOpacity: 101 }));
assert.deepEqual(legacy.colors, {});
for (const colors of [
  { light: { width: "#ffffff" } },
  { dark: { "surface-page": "url(external)" } },
]) {
  assert.throws(() => parseWallpaperTheme({ ...settings, colors }));
}
const saved = await source.saveWallpaperTheme({ settings, image });
await unlink(original);
assert.deepEqual(await source.readWallpaperTheme({ id: saved.id }), saved);
const path = await source.exportWallpaperTheme({ id: saved.id });
assert.ok(path?.endsWith(".codexbun-theme"));
selected = path!;
const destination = await mkdtemp(join(dir, "destination-"));
const target = wallpaperThemeRequests(
  destination,
  async () => [selected!],
  async () => [],
);
const copied = await target.importWallpaperTheme();
assert.ok(copied);
assert.notEqual(copied.id, saved.id);
assert.deepEqual(copied.settings, settings);
assert.equal(copied.image, image);
const thumbnail = await target.readWallpaperTheme({ id: copied.id, thumbnail: true });
assert.match(thumbnail.image!, /^data:image\/webp;base64,/);
assert.equal((await target.readWallpaperTheme({ id: copied.id })).image, image);
assert.deepEqual(await target.listWallpaperThemes(), [{ id: copied.id, name: settings.name }]);
assert.equal(await target.exportWallpaperTheme({ id: copied.id }), null);

const broken = join(dir, "bad.codexbun-theme");
selected = broken;
await writeFile(
  broken,
  zipSync({
    "theme.json": new TextEncoder().encode(
      JSON.stringify({ version: 1, settings, wallpaper: "wallpaper.png" }),
    ),
    "extra.txt": new TextEncoder().encode("Unexpected file"),
  }),
);
await assert.rejects(target.importWallpaperTheme());
assert.equal((await target.listWallpaperThemes()).length, 1);
await assert.rejects(
  source.saveWallpaperTheme({ settings: { ...settings, sidebarOpacity: -1 }, image }),
);
await assert.rejects(
  source.saveWallpaperTheme({
    settings: { ...settings, palette: "unknown" as "paper-blue" },
    image,
  }),
);
await assert.rejects(source.readWallpaperTheme({ id: "../destination" }));
assert.ok((await readFile(path!)).length > png.length);

selected = path!;
const [second, third] = await Promise.all([
  target.importWallpaperTheme(),
  target.importWallpaperTheme(),
]);
assert.ok(second && third);
assert.deepEqual([second.settings.name, third.settings.name].sort(), [
  "夜色 主题（2）",
  "夜色 主题（3）",
]);
assert.ok("originalName" in second && second.originalName === settings.name);
assert.deepEqual((await target.readWallpaperTheme({ id: copied.id })).settings, settings);
await assert.rejects(target.deleteWallpaperTheme({ id: "default" }));
await assert.rejects(target.deleteWallpaperTheme({ id: "../source" }));
const extra = join(destination, copied.id, "keep.txt");
await writeFile(extra, "keep");
await assert.rejects(target.deleteWallpaperTheme({ id: copied.id }));
assert.equal(await readFile(extra, "utf8"), "keep");
await unlink(extra);
assert.equal(await target.deleteWallpaperTheme({ id: copied.id }), true);
await assert.rejects(target.readWallpaperTheme({ id: copied.id }));
assert.equal(await target.deleteWallpaperTheme({ id: copied.id }), false);
assert.equal((await target.importWallpaperTheme())?.settings.name, settings.name);
assert.equal((await target.readWallpaperTheme({ id: third.id })).image, image);
const saveName = async (name: string) =>
  (await target.saveWallpaperTheme({ settings: { ...settings, name } })).settings.name;
assert.equal(await saveName("默认"), "默认（2）");
assert.equal(await saveName("Glass"), "Glass");
assert.equal(await saveName(" ＧＬＡＳＳ "), "ＧＬＡＳＳ（2）");
const longName = "星".repeat(56) + "🌟🌟";
assert.equal(await saveName(longName), longName);
assert.equal(await saveName(longName), "星".repeat(56) + "（2）");
