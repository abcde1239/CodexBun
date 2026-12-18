import { dlopen } from "bun:ffi";
import { dirname, join } from "node:path";

// Electrobun 2.0.7 exposes these to its webview tag, but not its BrowserView class.
function bind() {
  return dlopen(join(dirname(process.execPath), "ElectrobunCore.dll"), {
    resizeWebview: { args: ["u32", "f64", "f64", "f64", "f64", "cstring"], returns: "void" },
    webviewSetHidden: { args: ["u32", "bool"], returns: "void" },
    webviewCanGoBack: { args: ["u32"], returns: "bool" },
    webviewCanGoForward: { args: ["u32"], returns: "bool" },
    webviewGoBack: { args: ["u32"], returns: "void" },
    webviewGoForward: { args: ["u32"], returns: "void" },
    webviewReload: { args: ["u32"], returns: "void" },
  });
}
let library: ReturnType<typeof bind> | undefined;
export function browserControls() {
  return (library ??= bind()).symbols;
}
