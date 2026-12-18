const client = "SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
const download = "https://developer.microsoft.com/microsoft-edge/webview2/";
const wide = (value: string) => Buffer.from(value + "\0", "utf16le");

export async function registeredWebViewRuntime() {
  const { dlopen, ptr } = await import("bun:ffi");
  const registry = dlopen("advapi32.dll", {
    RegGetValueW: { args: ["u64", "ptr", "ptr", "u32", "ptr", "ptr", "ptr"], returns: "i32" },
  });
  const key = wide(client);
  const field = wide("pv");
  const value = Buffer.alloc(128);
  const size = new Uint32Array(1);
  try {
    // HKEY_CURRENT_USER and HKEY_LOCAL_MACHINE, sign-extended on 64-bit Windows.
    return [0xffffffff80000001n, 0xffffffff80000002n].some((root) =>
      [0x10000, 0x20000].some((view) => {
        size[0] = value.length;
        if (
          registry.symbols.RegGetValueW(
            root,
            ptr(key),
            ptr(field),
            view | 2,
            null,
            ptr(value),
            ptr(size),
          ) !== 0
        )
          return false;
        const version = value.toString("utf16le", 0, size[0]).replace(/\0+$/, "");
        return /^\d+(?:\.\d+){3}$/.test(version) && version !== "0.0.0.0";
      }),
    );
  } finally {
    registry.close();
  }
}

export async function ensureWebViewRuntime() {
  if (await registeredWebViewRuntime()) return true;
  const { dlopen, ptr } = await import("bun:ffi");
  const user = dlopen("user32.dll", {
    MessageBoxW: { args: ["ptr", "ptr", "ptr", "u32"], returns: "i32" },
  });
  const shell = dlopen("shell32.dll", {
    ShellExecuteW: { args: ["ptr", "ptr", "ptr", "ptr", "ptr", "i32"], returns: "u64" },
  });
  const title = wide("CodexBun · Microsoft Edge WebView2");
  const message = wide(
    "找不到 Microsoft Edge WebView2 Runtime。选择「确定」打开微软下载页面。安装 Evergreen Runtime 后重新启动 CodexBun。选择「取消」退出。",
  );
  try {
    if (user.symbols.MessageBoxW(null, ptr(message), ptr(title), 0x10131) === 1) {
      const verb = wide("open");
      const url = wide(download);
      shell.symbols.ShellExecuteW(null, ptr(verb), ptr(url), null, null, 1);
    }
  } finally {
    shell.close();
    user.close();
  }
  return false;
}
