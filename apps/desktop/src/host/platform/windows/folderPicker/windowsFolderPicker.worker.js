// Bundled as text so both development and packaged hosts can start the same Bun worker.
import { CFunction, dlopen, ptr, read, toArrayBuffer } from "bun:ffi";
import { homedir } from "node:os";

const ole = dlopen("ole32.dll", {
  CoInitializeEx: { args: ["ptr", "u32"], returns: "i32" },
  CoUninitialize: { args: [], returns: "void" },
  CoCreateInstance: { args: ["ptr", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
  CoTaskMemFree: { args: ["ptr"], returns: "void" },
});
const shell = dlopen("shell32.dll", {
  SHCreateItemFromParsingName: { args: ["ptr", "ptr", "ptr", "ptr"], returns: "i32" },
});
const user = dlopen("user32.dll", {
  GetWindowThreadProcessId: { args: ["ptr", "ptr"], returns: "u32" },
});
const kernel = dlopen("kernel32.dll", {
  GetDriveTypeW: { args: ["ptr"], returns: "u32" },
});

const wide = (text) => Buffer.from(`${text}\0`, "utf16le");
const guid = (hex) => Buffer.from(hex, "hex"); // Win32 GUID byte order, not textual UUID order.
// DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7
const fileOpenDialog = guid("9c5a1cdc8ae8de4da5a160f82a20aef7");
const iidFileOpenDialog = guid("88727cd5add46847be029d969532d960");
const iidShellItem = guid("1e6d824318e7ee42bc55a1e261c37bfe");
const cancelled = 0x800704c7 | 0;

// IUnknown, IModalWindow, IFileDialog and IShellItem vtable slots from shobjidl_core.h.
// Bun for Windows is 64-bit; COM objects never leave this STA worker.
const release = (object) => call(object, 2, [], "u32");
function bind(object, slot, args, returns) {
  return CFunction({
    ptr: read.ptr(read.ptr(object, 0), slot * 8),
    args: ["ptr", ...args],
    returns,
  });
}
function call(object, slot, args, returns, ...values) {
  const method = bind(object, slot, args, returns);
  try {
    return method(object, ...values);
  } finally {
    method.close();
  }
}

function checked(hr) {
  if (hr < 0) throw new Error(`Folder picker HRESULT 0x${(hr >>> 0).toString(16)}`);
}

let apartment = false;
let dialog = 0;
let showDialog;

function prepare() {
  const out = new Uint8Array(8);
  checked(
    ole.symbols.CoCreateInstance(ptr(fileOpenDialog), 0, 1, ptr(iidFileOpenDialog), ptr(out)),
  );
  dialog = read.ptr(ptr(out), 0);
  if (!dialog) throw new Error("Missing file dialog");
  const flags = new Uint32Array(1);
  checked(call(dialog, 10, ["ptr"], "i32", ptr(flags))); // GetOptions
  checked(call(dialog, 9, ["u32"], "i32", flags[0] | 0x20 | 0x40)); // PICKFOLDERS | FORCEFILESYSTEM
  checked(call(dialog, 17, ["ptr"], "i32", wide("Select Project Root")));

  // Supply only a fixed-drive default; do not probe saved projects or force a path over Shell MRU.
  const home = homedir();
  if (/^[a-z]:\\/i.test(home) && kernel.symbols.GetDriveTypeW(ptr(wide(home.slice(0, 3)))) === 3) {
    out.fill(0);
    const hr = shell.symbols.SHCreateItemFromParsingName(
      ptr(wide(home)),
      0,
      ptr(iidShellItem),
      ptr(out),
    );
    const item = hr >= 0 ? read.ptr(ptr(out), 0) : 0;
    if (item) {
      try {
        call(dialog, 11, ["ptr"], "i32", item); // SetDefaultFolder is only a hint.
      } finally {
        release(item);
      }
    }
  }
  showDialog = bind(dialog, 3, ["ptr"], "i32"); // IModalWindow::Show
}

function selection() {
  const out = new Uint8Array(8);
  checked(call(dialog, 20, ["ptr"], "i32", ptr(out))); // GetResult
  const item = read.ptr(ptr(out), 0);
  if (!item) throw new Error("Missing folder selection");
  try {
    out.fill(0);
    checked(call(item, 5, ["u32", "ptr"], "i32", 0x80058000, ptr(out))); // SIGDN_FILESYSPATH
    const path = read.ptr(ptr(out), 0);
    if (!path) throw new Error("Missing folder path");
    try {
      for (let length = 0; length < 32_768; length++) {
        if (read.u16(path, length * 2) === 0) {
          if (!length) throw new Error("Empty folder path");
          return Buffer.from(toArrayBuffer(path, 0, length * 2)).toString("utf16le");
        }
      }
      throw new Error("Folder path is too long");
    } finally {
      ole.symbols.CoTaskMemFree(path);
    }
  } finally {
    release(item);
  }
}

function releaseDialog() {
  showDialog?.close();
  showDialog = undefined;
  if (dialog) release(dialog);
  dialog = 0;
}

function dispose() {
  releaseDialog();
  if (apartment) ole.symbols.CoUninitialize();
  apartment = false;
  self.onmessage = null;
  postMessage({ type: "disposed" });
}

self.onmessage = ({ data }) => {
  if (data.type === "dispose") return dispose();
  if (data.type !== "pick") return;
  let showing = false;
  try {
    const pid = new Uint32Array(1);
    if (
      !data.owner ||
      !user.symbols.GetWindowThreadProcessId(data.owner, ptr(pid)) ||
      pid[0] !== process.pid
    ) {
      throw new Error("Invalid picker owner");
    }
    if (!dialog) prepare();
    postMessage({ type: "showing" });
    showing = true;
    const hr = showDialog(dialog, data.owner);
    if (hr !== cancelled) checked(hr);
    postMessage({ type: "result", paths: hr === cancelled ? [] : [selection()] });
  } catch {
    postMessage({ type: "failed", showing });
  } finally {
    releaseDialog();
  }
};

try {
  checked(ole.symbols.CoInitializeEx(0, 0x2 | 0x4)); // APARTMENTTHREADED | DISABLE_OLE1DDE
  apartment = true;
  prepare();
  postMessage({ type: "ready" });
} catch {
  postMessage({ type: "failed", showing: false });
  dispose();
}
