import { openAppServer } from "../client/appServer.ts";

/** Verify the staged binary with the same stdio handshake used by the desktop. */
export async function verifyCliAppServer(binary: string, isolatedHome: string) {
  const server = await openAppServer({
    binary,
    workspace: isolatedHome,
    purpose: "cli-update-probe",
    signal: AbortSignal.timeout(20_000),
    onNotification() {},
    onDisconnect() {},
  });
  try {
    const result = await server.request("config/read", { cwd: isolatedHome, includeLayers: false });
    if (!result?.config || typeof result.config !== "object" || Array.isArray(result.config))
      throw new Error("CLI 未返回可用的配置。");
  } finally {
    await server.close();
  }
}
