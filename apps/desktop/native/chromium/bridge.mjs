// Shared wire constants for the Windows desktop client and Chrome native host.
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { homedir } from "node:os";

export const nativeHost = "com.codexbun.shared_tab";
export const maxMessageBytes = 64 * 1024;

export function pipeName() {
  const user = createHash("sha256").update(homedir().toLowerCase()).digest("hex").slice(0, 32);
  return `\\\\.\\pipe\\CodexBun.ChromeSharedTab.${user}`;
}

// This endpoint is owned by the running desktop, not by the Chrome native host.
// It accepts no commands and never activates a window or carries tab data.
export const desktopStatusHello = "CodexBun.ChromeBridge/1\n";

export function desktopStatusPipeName() {
  return `${pipeName()}.DesktopStatus`;
}

export async function listenDesktopStatus(address = desktopStatusPipeName()) {
  const connections = new Set();
  const server = createServer((socket) => {
    if (connections.size >= 32) return socket.destroy();
    connections.add(socket);
    socket.unref();
    socket.on("error", () => socket.destroy());
    socket.once("close", () => connections.delete(socket));
    socket.once("data", () => socket.destroy());
    socket.write(desktopStatusHello);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(address, () => {
      server.removeListener("error", reject);
      server.on("error", () => server.close());
      resolve();
    });
  });
  server.unref();
  function close() {
    server.close();
    for (const socket of connections) socket.destroy();
  }
  return close;
}
