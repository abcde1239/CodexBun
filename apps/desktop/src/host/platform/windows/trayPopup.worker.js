// TrackPopupMenu runs a modal message loop. Own both the popup and its hidden
// window on this short-lived thread so the Bun host keeps serving requests.
import { dlopen, ptr } from "bun:ffi";
const { symbols: win } = dlopen("user32.dll", {
  CreateWindowExW: {
    args: ["u32", "ptr", "ptr", "u32", "i32", "i32", "i32", "i32", "ptr", "ptr", "ptr", "ptr"],
    returns: "ptr",
  },
  DestroyWindow: { args: ["ptr"], returns: "i32" },
  SetForegroundWindow: { args: ["ptr"], returns: "i32" },
  GetCursorPos: { args: ["ptr"], returns: "i32" },
  CreatePopupMenu: { args: [], returns: "ptr" },
  AppendMenuW: { args: ["ptr", "u32", "usize", "ptr"], returns: "i32" },
  DestroyMenu: { args: ["ptr"], returns: "i32" },
  TrackPopupMenu: { args: ["ptr", "u32", "i32", "i32", "i32", "ptr", "ptr"], returns: "u32" },
});
const actions = [];
function createMenu(items) {
  const menu = win.CreatePopupMenu();
  if (!menu) throw new Error("CreatePopupMenu failed");
  try {
    for (const item of items) {
      const label = Buffer.from((item.label ?? "") + "\0", "utf16le");
      const child = item.submenu ? createMenu(item.submenu) : null;
      const flags = child ? 0x10 : item.type === "separator" ? 0x800 : 0;
      const id = child ?? (item.action ? actions.push(item.action) : 0);
      if (!win.AppendMenuW(menu, flags, id, ptr(label))) {
        if (child) win.DestroyMenu(child);
        throw new Error("AppendMenuW failed");
      }
    }
    return menu;
  } catch (error) {
    win.DestroyMenu(menu);
    throw error;
  }
}
function show(items) {
  const point = new Int32Array(2);
  if (!win.GetCursorPos(ptr(point))) throw new Error("GetCursorPos failed");
  const cls = Buffer.from("STATIC\0", "utf16le");
  const owner = win.CreateWindowExW(
    0,
    ptr(cls),
    null,
    0x80000000,
    0,
    0,
    0,
    0,
    null,
    null,
    null,
    null,
  );
  if (!owner) throw new Error("CreateWindowExW failed");
  let menu;
  try {
    menu = createMenu(items);
    win.SetForegroundWindow(owner);
    // TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON | TPM_BOTTOMALIGN
    const id = win.TrackPopupMenu(menu, 0x1a2, point[0], point[1], 0, owner, null);
    return actions[id - 1] ?? null;
  } finally {
    if (menu) win.DestroyMenu(menu);
    win.DestroyWindow(owner);
  }
}
self.onmessage = ({ data }) => self.postMessage(show(data));
