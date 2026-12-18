import type { ElectrobunConfig } from "electrobun";
import desktop from "./package.json" with { type: "json" };

export default {
  app: { name: "CodexBun", identifier: "com.xiaoyou.codexbun", version: desktop.version },
  build: {
    buildFolder: "build/native",
    mainProcess: "bun",
    bun: { entrypoint: "src/host/index.ts" },
    copy: {
      "../chromium-extension/manifest.json": "chromium-extension/manifest.json",
      "../chromium-extension/worker.mjs": "chromium-extension/worker.mjs",
      "../chromium-extension/document.mjs": "chromium-extension/document.mjs",
      "../chromium-extension/popup.html": "chromium-extension/popup.html",
      "../chromium-extension/popup.css": "chromium-extension/popup.css",
      "../chromium-extension/popup.mjs": "chromium-extension/popup.mjs",
      "../chromium-extension/_locales": "chromium-extension/_locales",
      "../chromium-extension/icons/16.png": "chromium-extension/icons/16.png",
      "../chromium-extension/icons/24.png": "chromium-extension/icons/24.png",
      "../chromium-extension/icons/32.png": "chromium-extension/icons/32.png",
      "../chromium-extension/icons/48.png": "chromium-extension/icons/48.png",
      "../chromium-extension/icons/128.png": "chromium-extension/icons/128.png",
      "native/chromium/bridge.mjs": "chromium-native/bridge.mjs",
      "native/chromium/relay.mjs": "chromium-native/relay.mjs",
      "native/chromium/windows-pipe.mjs": "chromium-native/windows-pipe.mjs",
      "native/chromium/launcher.cmd": "chromium-native/launcher.cmd",
      "native/chromium/install-host.ps1": "chromium-native/install-host.ps1",
      dist: "views/mainview",
      "build/mobile-server/pair.js": "mobile-server/pair.js",
      "build/installer-inventory.js": "installer-inventory.js",
      "build/office": "office",
      "node_modules/unpdf/LICENSE": "licenses/unpdf/LICENSE",
      "node_modules/unpdf/dist/licenses": "licenses/unpdf/pdfjs",
      "build/notification-activate.exe": "notification-activate.exe",
      "../../asset/pets/bun": "pets/bun",
    },
    win: { defaultRenderer: "native", bundleCEF: false, icon: "public/app.ico" },
  },
} satisfies ElectrobunConfig;
