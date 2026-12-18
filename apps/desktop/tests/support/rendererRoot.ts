import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vite-plus/test";

export function createRendererRoot() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  return { container, root: createRoot(container) };
}

export async function removeRendererRoot(root: Root, container: HTMLDivElement) {
  try {
    await act(async () => root.unmount());
  } finally {
    container.remove();
  }
}
