import { Image } from "expo-image";
import { fromByteArray } from "base64-js";

// Small local 24-unit outlines. Encode once; the native image tint follows the palette.
const paths = {
  info: "M12 2a10 10 0 1 0 .01 0M12 11v6M12 7v.5",
  globe: "M12 2a10 10 0 1 0 .01 0M2 12h20M12 2q-8 10 0 20 8-10 0-20Z",
  external: "M14 3h7v7M21 3L10 14M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5",
  more: "M5 12a1 1 0 1 0 .01 0M12 12a1 1 0 1 0 .01 0M19 12a1 1 0 1 0 .01 0",
  selectText: "M3 8V5h3m12 0h3v3M3 16v3h3m12 0h3v-3M8 9h8m-4 0v7m-2 0h4",
  terminal:
    "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM6 9l3.5 3L6 15m7 0h5",
  layers: "M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  timer: "M12 6a8 8 0 1 0 .01 0M10 2h4M12 6V2M18 8l2-2M12 14l3-4",
  team: "M9 4a4 4 0 1 0 .01 0M2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1M16 4a4 4 0 0 1 0 8M18 14a5 5 0 0 1 4 5v1",
  tools: "M21 6a6 6 0 0 1-7.8 7.6l-7 7a2 2 0 0 1-3-3l7-7A6 6 0 0 1 18 3l-4 4 3 3z",
  changes:
    "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 12h6M11 9v6M8 18h7",
  shield: "M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM8 12l3 3 5-6",
  clip: "M20 11l-9 9a5.66 5.66 0 0 1-8-8l9-9a4.24 4.24 0 0 1 6 6l-9 9a2.12 2.12 0 0 1-3-3l8-8",
  clipboard:
    "M9 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3M9 2h6v5H9zM8 12h8M8 16h5",
  plugins: "M3 5h6a3 3 0 1 1 6 0h4v5a3 3 0 1 1 0 6v5h-5a3 3 0 1 0-6 0H3v-6a3 3 0 1 0 0-6z",
  skills: "M10 3q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9zM19 2v6M16 5h6M19 17v4M17 19h4",
  devices:
    "M12 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v1M9 17v4M6 21h6M15 9h7v12h-7zM18 18h1",
  projects: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  compose:
    "M11 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-6M9 15l1-4 9-9 3 3-9 9zM17 4l3 3",
};
export type DetailIconName = keyof typeof paths;
const icons = new Map(
  Object.entries(paths).map(([key, path]) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24"><path d="${path}" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`;
    return [
      key,
      {
        uri:
          "data:image/svg+xml;base64," +
          fromByteArray(Uint8Array.from(svg, (ch) => ch.charCodeAt(0))),
      },
    ] as const;
  }),
);
export function isDetailIcon(name: string): name is DetailIconName {
  return icons.has(name);
}
export function DetailIcon({
  name,
  size,
  color,
}: {
  name: DetailIconName;
  size: number;
  color: string;
}) {
  return (
    <Image
      accessible={false}
      source={icons.get(name)}
      tintColor={color}
      style={{ width: size, height: size }}
      contentFit="contain"
    />
  );
}
