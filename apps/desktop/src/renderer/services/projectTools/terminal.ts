import type { DesktopRPC } from "@shared/desktopRpc.ts";
import { getDesktopRpc, isDesktop } from "../platform/electrobun";

type Requests = DesktopRPC["bun"]["requests"];

async function terminalRpc() {
  if (!isDesktop) throw new Error("请在 Windows 桌面应用中打开终端。");
  return getDesktopRpc();
}

export async function openProjectTerminal(params: Requests["openProjectTerminal"]["params"]) {
  return (await terminalRpc()).request.openProjectTerminal(params);
}

export async function readProjectTerminal(params: Requests["readProjectTerminal"]["params"]) {
  return (await terminalRpc()).request.readProjectTerminal(params);
}

export async function writeProjectTerminal(params: Requests["writeProjectTerminal"]["params"]) {
  return (await terminalRpc()).request.writeProjectTerminal(params);
}

export async function resizeProjectTerminal(params: Requests["resizeProjectTerminal"]["params"]) {
  return (await terminalRpc()).request.resizeProjectTerminal(params);
}

export async function closeProjectTerminal(params: Requests["closeProjectTerminal"]["params"]) {
  return (await terminalRpc()).request.closeProjectTerminal(params);
}
