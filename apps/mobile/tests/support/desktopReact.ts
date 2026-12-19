import type { ReactNode } from "react";
import { vi } from "vite-plus/test";

type FixtureRoot = { render: (node: ReactNode) => void; unmount: () => void };

// The jsdom suites use the desktop renderer and its matching React instance.
// Call this from vi.hoisted before mocking mobile's React import.
export async function loadDesktopReact() {
  return {
    react: await vi.importActual<typeof import("react")>(
      "../../../desktop/node_modules/react/index.js",
    ),
    dom: await vi.importActual<{ createRoot: (host: HTMLElement) => FixtureRoot }>(
      "../../../desktop/node_modules/react-dom/client.js",
    ),
  };
}
