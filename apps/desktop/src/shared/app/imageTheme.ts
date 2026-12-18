import { defaultWallpaperTheme, type WallpaperTheme } from "./workbenchTheme";
import type { ThemeColorRole } from "./workbenchThemeColors";

type RGB = [number, number, number];
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));
const hex = (color: RGB) =>
  "#" + color.map((x) => Math.round(x).toString(16).padStart(2, "0")).join("");
const rgb = (color: string) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)) as RGB;
const mix = (a: RGB, b: RGB, t: number) => a.map((x, i) => x + (b[i] - x) * t) as RGB;
const chroma = (c: RGB) => Math.max(...c) - Math.min(...c);
const distance = (a: RGB, b: RGB) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// Weight visible pixels, then prefer distinctive colors over adjacent gradient stops.
export function imagePalette(pixels: Uint8ClampedArray) {
  const buckets = new Map<number, { color: RGB; weight: number }>();
  for (let i = 0; i < pixels.length; i += 4) {
    const weight = pixels[i + 3] / 255;
    if (weight < 0.1) continue;
    const color: RGB = [pixels[i], pixels[i + 1], pixels[i + 2]];
    const key = (color[0] >> 4) * 256 + (color[1] >> 4) * 16 + (color[2] >> 4);
    const bucket = buckets.get(key) ?? { color, weight: 0 };
    bucket.weight += weight;
    bucket.color = mix(bucket.color, color, weight / bucket.weight);
    buckets.set(key, bucket);
  }
  const candidates = [...buckets.values()].sort((a, b) => b.weight - a.weight);
  if (!candidates.length) throw Error("图片中没有可见的颜色，请换一张图片。");
  const selected: RGB[] = [];
  while (selected.length < 6) {
    let best: RGB | undefined;
    let score = 0;
    for (const { color, weight } of candidates) {
      const gap = selected.length ? Math.min(...selected.map((c) => distance(c, color))) : 1;
      if (selected.length && gap < 44) continue;
      const rank = Math.sqrt(weight) * gap * (selected.length ? 1 + chroma(color) / 160 : 1);
      if (rank > score) {
        score = rank;
        best = color;
      }
    }
    if (!best) break;
    selected.push(best);
  }
  return selected.map(hex);
}
export function initialTuning(colors: string[]) {
  const accent = colors.reduce((a, b) => (chroma(rgb(b)) > chroma(rgb(a)) ? b : a));
  return { accent, brightness: 0, saturation: 0, contrast: 0, warmth: 0, sidebar: 0, radius: 20 };
}
export type Tuning = ReturnType<typeof initialTuning>;
function luminance(c: RGB) {
  const [r, g, b] = c.map((channel) => {
    const v = channel / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const black: RGB = [0, 0, 0],
  white: RGB = [255, 255, 255];
function scheme(base: RGB, tuning: Tuning, dark: boolean): Record<ThemeColorRole, string> {
  const { brightness, saturation, contrast, warmth, sidebar } = tuning;
  const ink = dark ? white : black;
  function grade(color: RGB) {
    const mean = (color[0] + color[1] + color[2]) / 3;
    return color.map((channel, i) =>
      clamp(channel + ((channel - mean) * saturation) / 4 + (1 - i) * warmth * 12, 0, 255),
    ) as RGB;
  }
  const seed = grade(rgb(tuning.accent));
  const tint = mix(grade(base), seed, 0.32);
  const shade = clamp((dark ? 25 : 250) + brightness * 6, dark ? 9 : 224, dark ? 49 : 255);
  const page = mix([shade, shade, shade], tint, dark ? 0.09 : 0.055);
  const rail = mix(mix(page, tint, 0.085), sidebar > 0 ? white : black, Math.abs(sidebar) * 0.024);
  const selected = mix(rail, mix(seed, ink, 0.42), 0.12);
  if (dark && luminance(selected) > 0.16) {
    for (let i = 0; i < 3; i++) selected[i] *= 0.9;
  }
  const input = mix(page, white, dark ? 0.075 : 0.52);
  const backgrounds = [page, rail, input, selected].map(luminance);
  function readable(color: RGB) {
    let result = color;
    for (let i = 0; i < 32; i++) {
      const l = luminance(result);
      if (backgrounds.every((b) => (Math.max(l, b) + 0.05) / (Math.min(l, b) + 0.05) >= 4.65))
        break;
      result = mix(result, ink, 0.12);
    }
    return result;
  }
  const accent = readable(seed);
  const hover = mix(accent, ink, 0.16);
  const text = hex(readable(mix(page, ink, 0.88 + contrast * 0.03)));
  const muted = hex(readable(mix(page, ink, 0.6 + contrast * 0.04)));
  const border = hex(mix(page, ink, 0.135 + contrast * 0.018));
  const over = hex(mix(rail, selected, 0.56));
  return {
    "surface-page": hex(page),
    "surface-sidebar": hex(rail),
    "surface-topbar": hex(page),
    "surface-card": hex(input),
    "surface-hover": over,
    "surface-command": hex(input),
    "surface-command-panel": hex(input),
    "surface-row": hex(rail),
    "surface-active": hex(selected),
    "surface-selected": hex(selected),
    "surface-icon": over,
    "surface-message-user": hex(mix(page, seed, 0.13)),
    "rail-background": hex(rail),
    "rail-hover": over,
    "rail-selected": hex(selected),
    "nav-text": text,
    "nav-label": muted,
    "nav-caption": muted,
    "nav-emphasis": text,
    "input-surface": hex(input),
    "border-composer": border,
    "send-fill": hex(accent),
    "send-ink": hex(dark ? black : white),
    "send-hover": hex(hover),
    "send-pressed": hex(mix(hover, ink, 0.14)),
    "send-disabled-fill": hex(mix(input, ink, 0.14)),
    "send-disabled-ink": muted,
    "text-primary": text,
    "text-muted": muted,
    "text-selected": hex(ink),
    "text-transcript": text,
    "text-icon": muted,
    "text-resource-mention": hex(accent),
    accent: hex(accent),
    "accent-hover": hex(hover),
    "border-subtle": border,
    "border-strong": hex(mix(page, ink, 0.25)),
    "border-accent": hex(accent),
    "focus-ring": hex(accent),
    "scrollbar-thumb": hex(mix(page, ink, 0.34)),
    "scrollbar-hover": muted,
    "scrollbar-active": text,
    "workbench-sidebar-divider": border,
    "workbench-project-list-background": hex(rail),
    "workbench-sidebar-new-thread": hex(selected),
  };
}
export function createImageTheme(name: string, base: string, tuning: Tuning): WallpaperTheme {
  return {
    ...defaultWallpaperTheme,
    name,
    composerRadius: tuning.radius,
    sidebarOpacity: 85,
    composerOpacity: 88,
    readingOpacity: 72,
    topbarOpacity: 85,
    wallpaperOpacity: 65,
    chatWallpaperOpacity: 42,
    overlayOpacity: 32,
    colors: { light: scheme(rgb(base), tuning, false), dark: scheme(rgb(base), tuning, true) },
  };
}
