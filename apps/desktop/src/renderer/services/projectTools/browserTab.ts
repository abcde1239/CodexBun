import type { BrowserTabCommand } from "@shared/computer/browserTab";
import { getDesktopRpc } from "../platform/electrobun";

export async function sendBrowserTab(command: BrowserTabCommand) {
  return (await getDesktopRpc()).request.browserTab(command);
}
