import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";
import { electrobunViteAliases } from "./.hutch/devkit/api/config/electrobun-vite.ts";

export const desktopAliases = electrobunViteAliases(
  fileURLToPath(new URL("./.hutch/devkit/", import.meta.url)),
);

export default defineConfig({
  envDir: false,
  envPrefix: [],
  run: {
    tasks: {
      // Native packagers must run outside the task runner's filesystem tracing.
      "release:windows": {
        command: "node ../../scripts/package-release.mjs windows",
        cache: false,
      },
      "release:dev": { command: "node ../../scripts/package-release.mjs dev", cache: false },
      "windows:installer": { command: "node scripts/windows-installer/package.mjs", cache: false },
    },
  },
  resolve: { tsconfigPaths: true, alias: desktopAliases },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react-runtime",
              test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
            },
          ],
        },
      },
    },
  },
});
