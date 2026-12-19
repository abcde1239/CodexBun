import { defineConfig } from "vite-plus";

import { configDefaults } from "vite-plus/test/config";

import { desktopAliases } from "./apps/desktop/vite.config.ts";

const localHutchState = "**/.hutch/**";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    alias: desktopAliases,
    maxWorkers: 4,
    exclude: [...configDefaults.exclude, localHutchState, "artifacts/**"],
  },
  staged: {
    "*": "vp check --fix",
  },
  fmt: {
    ignorePatterns: [localHutchState],
  },
  lint: {
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    overrides: [
      {
        files: [
          "apps/desktop/src/renderer/**/*.{js,jsx,ts,tsx,mjs,mts,cjs,cts}",
          "apps/mobile/{src,web}/**/*.{ts,tsx,js}",
        ],
        plugins: ["import"],
        rules: {
          "import/no-nodejs-modules": "error",
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                {
                  regex:
                    "^(?:@host/|node:|bun(?::|/|$)|electrobun(?:$|/(?:main|bun)(?:/|$))|electron(?:/|$)|@electron/|@openai/codex(?:[-/]|$))|(?:^|/)(?:learn-codex|codex-rs|host)(?:/|$)",
                  message: "Access privileged operations through the typed host interface.",
                },
              ],
            },
          ],
        },
      },
    ],
    options: { typeAware: true, typeCheck: true },
  },
  run: {
    cache: true,
    tasks: {
      "package:android": {
        command:
          "powershell.exe -NoProfile -ExecutionPolicy Bypass -File apps/mobile/scripts/package-android.ps1",
        cache: false,
      },
      "package:android:arm64": {
        command: "node scripts/package-release.mjs android-arm64",
        cache: false,
      },
    },
  },
});
