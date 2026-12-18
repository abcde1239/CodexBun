import { getDesktopRpc } from "../platform/electrobun";

export const fullAccessChanged = "codexbun-full-access-changed";

export async function readFullAccessAvailability() {
  return (await getDesktopRpc()).request.getFullAccessAvailability();
}

export async function setFullAccessAvailability(enabled: boolean) {
  const saved = await (await getDesktopRpc()).request.setFullAccessAvailability({ enabled });
  window.dispatchEvent(new Event(fullAccessChanged));
  return saved;
}
