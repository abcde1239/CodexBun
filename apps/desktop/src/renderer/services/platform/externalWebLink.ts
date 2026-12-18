import { getDesktopRpc } from "./electrobun";

export async function openExternalHttpsLink(
  url: string,
  destination: "system" | "builtin" = "system",
  remember = false,
): Promise<void> {
  if (destination === "builtin") {
    const event = new CustomEvent("codexbun-open-browser", {
      detail: { url, remember },
      cancelable: true,
    });
    if (!window.dispatchEvent(event)) return;
  }
  return (await getDesktopRpc()).request.openExternalHttpsLink({ url, destination, remember });
}
