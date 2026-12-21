export type TrayItem =
  | { type: "separator" }
  | { type: "normal"; label: string; action: string }
  | { type: "normal"; label: string; submenu: TrayItem[] };

// Electrobun 2.0.8 applies MNS_NOTIFYBYPOS to tray popups but consumes command
// IDs. Keep the shell icon and use an ordinary return-command menu on click.
export async function showTrayPopup(menu: TrayItem[]) {
  const { default: source } = await import("./trayPopupSource.ts");
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  let worker: Worker | undefined;
  try {
    const popup = new Worker(url, { ref: false, name: "windows-tray-popup" });
    worker = popup;
    return await new Promise<string | undefined>((resolve, reject) => {
      popup.onmessage = ({ data }) => resolve(data);
      popup.onerror = (event) => {
        event.preventDefault();
        reject(new Error("Windows tray menu unavailable"));
      };
      popup.postMessage(menu);
    });
  } finally {
    worker?.terminate();
    URL.revokeObjectURL(url);
  }
}
