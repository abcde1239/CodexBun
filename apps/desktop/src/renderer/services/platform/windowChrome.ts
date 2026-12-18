import type { WindowChromeState } from "@shared/desktopRpc.ts";
import { getDesktopRpc, isDesktop } from "./electrobun";

export async function getWindowChromeState(): Promise<WindowChromeState> {
  if (!isDesktop) return { custom: false, maximized: false };
  return (await getDesktopRpc()).request.getWindowChromeState();
}

export async function reportRendererReady(): Promise<void> {
  if (!isDesktop) return;
  const attempt = Number(new URLSearchParams(window.location.search).get("startupAttempt") ?? 0);
  await (await getDesktopRpc()).request.rendererReady({ attempt });
}

export async function minimizeWindow(): Promise<void> {
  if (isDesktop) await (await getDesktopRpc()).request.minimizeWindow();
}

export async function toggleMaximizeWindow(): Promise<void> {
  if (isDesktop) await (await getDesktopRpc()).request.toggleMaximizeWindow();
}

export async function closeWindow(): Promise<void> {
  if (isDesktop) await (await getDesktopRpc()).request.closeWindow();
}
