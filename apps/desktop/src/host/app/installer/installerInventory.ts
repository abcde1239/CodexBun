import { isAbsolute, parse, sep } from "node:path";
import { inspectInstallerCloudflared } from "./installerCloudflared.ts";
import { inspectInstallerCuaDriver } from "../../platform/windows/cua/cuaDriverRuntime.ts";
import { inspectInstallerPdf } from "./installerPdf.ts";
import type {
  InstallerComponentRow,
  InstallerInventoryOptions,
} from "../../platform/windows/installerInventoryTypes.ts";

export async function installerInventory(userData: string, offline: boolean, binary?: string) {
  const options: InstallerInventoryOptions = {
    userData,
    offline,
    signal: AbortSignal.timeout(5500),
  };
  const component = (
    inspect: (options: InstallerInventoryOptions) => Promise<InstallerComponentRow>,
  ) => {
    const stop = Promise.withResolvers<InstallerComponentRow>();
    const timeout = () => stop.resolve({ status: "unknown" });
    options.signal.addEventListener("abort", timeout, { once: true });
    return Promise.race([
      Promise.resolve()
        .then(() => inspect(options))
        .catch((): InstallerComponentRow => ({ status: "unknown" })),
      stop.promise,
    ]).finally(() => options.signal.removeEventListener("abort", timeout));
  };
  const [cua, cloudflared, pdf] = await Promise.all([
    component(inspectInstallerCuaDriver),
    component(inspectInstallerCloudflared),
    component((options) => inspectInstallerPdf(options, binary)),
  ]);
  return {
    version: 1,
    components: { "cua-driver": cua, cloudflared, pdf },
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const userData = args[1];
  if (
    args[0] !== "--user-data" ||
    !userData ||
    !isAbsolute(userData) ||
    (sep === "\\" && parse(userData).root.length < 3) ||
    !(args.length === 2 || (args.length === 3 && args[2] === "--offline"))
  ) {
    process.exitCode = 2;
  } else {
    // Flush the one machine-readable response before exiting even if a child is still closing.
    process.stdout.write(
      JSON.stringify(await installerInventory(userData, args[2] === "--offline")) + "\n",
      () => process.exit(0),
    );
  }
}
