// Read-only UI Automation identity probe. COM objects stay on this dedicated worker.
import { CFunction, dlopen, ptr, read, toArrayBuffer } from "bun:ffi";

const ole = dlopen("ole32.dll", {
  CoInitializeEx: { args: ["ptr", "u32"], returns: "i32" },
  CoUninitialize: { args: [], returns: "void" },
  CoCreateInstance: { args: ["ptr", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
});
const arrays = dlopen("oleaut32.dll", {
  SafeArrayDestroy: { args: ["ptr"], returns: "i32" },
  SafeArrayGetDim: { args: ["ptr"], returns: "u32" },
  SafeArrayGetLBound: { args: ["ptr", "u32", "ptr"], returns: "i32" },
  SafeArrayGetUBound: { args: ["ptr", "u32", "ptr"], returns: "i32" },
  SafeArrayGetElement: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
  VariantClear: { args: ["ptr"], returns: "i32" },
  SysStringLen: { args: ["ptr"], returns: "u32" },
});
const guid = (hex) => Buffer.from(hex, "hex");
const clsid = guid("a4db48ffef600142aa8754103eef594e"); // CUIAutomation
const iid = guid("7de5cb30d0d92a45ab137ac5ac4825ee"); // IUIAutomation

// Slots and property/pattern IDs from Windows SDK UIAutomationClient.h.
function call(object, slot, args, returns, ...values) {
  const method = CFunction({
    ptr: read.ptr(read.ptr(object, 0), slot * 8),
    args: ["ptr", ...args],
    returns,
  });
  try {
    return method(object, ...values);
  } finally {
    method.close();
  }
}
const release = (object) => object && call(object, 2, [], "u32");
function checked(result) {
  if (result < 0) throw new Error("UI Automation probe failed");
}
function pointer(object, slot, args = [], ...values) {
  const out = new Uint8Array(8);
  checked(call(object, slot, [...args, "ptr"], "i32", ...values, ptr(out)));
  return read.ptr(ptr(out), 0);
}
function integer(object, slot) {
  const out = new Int32Array(1);
  checked(call(object, slot, ["ptr"], "i32", ptr(out)));
  return out[0];
}
function runtimeId(element) {
  const id = pointer(element, 4);
  if (!id) throw new Error("Missing UI Automation identity");
  try {
    const lower = new Int32Array(1);
    const upper = new Int32Array(1);
    if (arrays.symbols.SafeArrayGetDim(id) !== 1) throw new Error("Invalid UI Automation identity");
    checked(arrays.symbols.SafeArrayGetLBound(id, 1, ptr(lower)));
    checked(arrays.symbols.SafeArrayGetUBound(id, 1, ptr(upper)));
    const length = upper[0] - lower[0] + 1;
    if (length < 2 || length > 32) throw new Error("Invalid UI Automation identity");
    const item = new Int32Array(1);
    const result = [];
    for (const index = lower; index[0] <= upper[0]; index[0]++) {
      checked(arrays.symbols.SafeArrayGetElement(id, ptr(index), ptr(item)));
      result.push(item[0]);
    }
    return result.join(":");
  } finally {
    arrays.symbols.SafeArrayDestroy(id);
  }
}
function cachedVariant(element, property, project) {
  const value = new Uint8Array(24);
  checked(call(element, 12, ["i32", "ptr"], "i32", property, ptr(value)));
  try {
    return project(ptr(value));
  } finally {
    arrays.symbols.VariantClear(ptr(value));
  }
}
function cachedString(element, property) {
  return cachedVariant(element, property, (value) => {
    if (read.u16(value, 0) !== 8) return "";
    const string = read.ptr(value, 8);
    const length = string ? arrays.symbols.SysStringLen(string) : 0;
    if (length > 16_384) throw new Error("UI Automation value too long");
    return length ? Buffer.from(toArrayBuffer(string, 0, length * 2)).toString("utf16le") : "";
  });
}
function probe(hwnd) {
  const out = new Uint8Array(8);
  checked(ole.symbols.CoInitializeEx(0, 0)); // Multi-threaded apartment; no UI or foreground input.
  let automation, root, request, condition;
  try {
    checked(ole.symbols.CoCreateInstance(ptr(clsid), 0, 1, ptr(iid), ptr(out)));
    automation = read.ptr(ptr(out), 0);
    root = pointer(automation, 6, ["ptr"], hwnd);
    request = pointer(automation, 20);
    condition = pointer(automation, 17);
    if (!root || !request || !condition) return;
    checked(call(request, 9, ["ptr"], "i32", condition));
    checked(call(request, 7, ["i32"], "i32", 3)); // Element | Children
    checked(call(request, 3, ["i32"], "i32", 30003)); // ControlType
    checked(call(request, 3, ["i32"], "i32", 30012)); // ClassName
    checked(call(request, 3, ["i32"], "i32", 30045)); // Value.Value
    checked(call(request, 3, ["i32"], "i32", 30079)); // SelectionItem.IsSelected
    checked(call(request, 3, ["i32"], "i32", 30022)); // IsOffscreen
    const tabs = [];
    const documents = [];
    const contentHosts = [];
    let visited = 0;
    function walk(element, depth) {
      if (++visited > 800 || depth > 32) throw new Error("UI Automation probe budget exceeded");
      const role = integer(element, 53);
      if (role === 50030) {
        const offscreen = cachedVariant(
          element,
          30022,
          (value) => read.u16(value, 0) === 11 && read.u16(value, 8) !== 0,
        );
        if (offscreen) return;
        // Stop at the outer document so nested frames and page widgets are not native tabs.
        const url = cachedString(element, 30045);
        const className = cachedString(element, 30012);
        if (className === "ContentsWebView") contentHosts.push(runtimeId(element));
        // Chrome's native WebView wrappers may report Document with no Value.
        // Keep the real renderer root's ID even when its own URL is unreadable.
        if (
          (url || className === "Chrome_RenderWidgetHostHWND") &&
          url !== "chrome://omnibox-popup.top-chrome/"
        )
          documents.push({ id: runtimeId(element), url });
        return;
      }
      if (role === 50019) {
        // Chrome has other native tab widgets (side panels and search surfaces).
        if (cachedString(element, 30012) !== "Tab") return;
        const id = runtimeId(element);
        const selected = cachedVariant(element, 30079, (value) =>
          read.u16(value, 0) === 11 ? read.u16(value, 8) !== 0 : undefined,
        );
        if (selected === undefined) throw new Error("UI Automation tab selection unavailable");
        tabs.push({ id, selected });
        return;
      }
      const children = pointer(element, 19);
      if (!children) return;
      try {
        const count = integer(children, 3);
        if (count < 0 || count > 800) throw new Error("UI Automation probe budget exceeded");
        for (let index = 0; index < count; index++) {
          const child = pointer(children, 4, ["i32"], index);
          if (!child) throw new Error("Missing UI Automation element");
          let cached;
          try {
            cached = pointer(child, 9, ["ptr"], request);
            if (!cached) throw new Error("Missing cached UI Automation element");
            walk(cached, depth + 1);
          } finally {
            release(cached);
            release(child);
          }
        }
      } finally {
        release(children);
      }
    }
    const cached = pointer(root, 9, ["ptr"], request);
    if (!cached) return;
    try {
      walk(cached, 0);
    } finally {
      release(cached);
    }
    const selected = tabs.filter((tab) => tab.selected);
    if (selected.length !== 1 || documents.length > 1 || contentHosts.length > 1) return;
    return { tab: selected[0].id, document: documents[0] ?? null, contentHost: contentHosts[0] };
  } finally {
    release(condition);
    release(request);
    release(root);
    release(automation);
    ole.symbols.CoUninitialize();
  }
}

self.onmessage = ({ data }) => {
  let identity;
  try {
    identity = probe(data.windowId);
  } catch {
    // Missing, detached and inaccessible providers all mean identity is unavailable.
  }
  self.postMessage(identity);
};
