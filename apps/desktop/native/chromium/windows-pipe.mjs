import { dlopen, ptr, read, toArrayBuffer } from "bun:ffi";
import { maxMessageBytes } from "./bridge.mjs";

const H = "u64"; // Win32 HANDLE is an integer on x64/arm64.
const P = "ptr";
const U = "u32";
const I = "i32";
const signature = (args, returns = I) => ({ args, returns });
const { symbols: kernel } = dlopen("kernel32.dll", {
  GetCurrentProcess: signature([], H),
  GetLastError: signature([], U),
  LocalFree: signature([P], P),
  CloseHandle: signature([H]),
  CreateEventW: signature([P, I, I, P], H),
  ResetEvent: signature([H]),
  CreateNamedPipeW: signature([P, U, U, U, U, U, U, P], H),
  ConnectNamedPipe: signature([H, P]),
  DisconnectNamedPipe: signature([H]),
  ReadFile: signature([H, P, U, P, P]),
  WriteFile: signature([H, P, U, P, P]),
  GetOverlappedResult: signature([H, P, P, I]),
  CancelIoEx: signature([H, P]),
});
const { symbols: security } = dlopen("advapi32.dll", {
  OpenProcessToken: signature([H, U, P]),
  GetTokenInformation: signature([H, I, P, U, P]),
  ConvertSidToStringSidW: signature([P, P]),
  ConvertStringSecurityDescriptorToSecurityDescriptorW: signature([P, U, P, P]),
});
const win = {
  invalidHandle: 0xffffffffffffffffn,
  duplex: 0x00000003,
  overlapped: 0x40000000,
  firstInstance: 0x00080000,
  rejectRemote: 0x00000008,
  pipeConnected: 535,
  pending: 997,
  incomplete: 996,
  tokenQuery: 0x0008,
  tokenUser: 1,
};
const wide = (text) => Buffer.from(`${text}\0`, "utf16le");

function currentUserSid() {
  const token = new BigUint64Array(1);
  if (!security.OpenProcessToken(kernel.GetCurrentProcess(), win.tokenQuery, ptr(token))) {
    throw new Error("Cannot read current Windows token");
  }
  try {
    const size = new Uint32Array(1);
    security.GetTokenInformation(token[0], win.tokenUser, null, 0, ptr(size));
    if (!size[0] || size[0] > 65536) throw new Error("Invalid Windows token size");
    const data = new Uint8Array(size[0]);
    if (!security.GetTokenInformation(token[0], win.tokenUser, ptr(data), size[0], ptr(size))) {
      throw new Error("Cannot read current Windows user SID");
    }
    const out = new BigUint64Array(1);
    if (!security.ConvertSidToStringSidW(read.ptr(ptr(data), 0), ptr(out))) {
      throw new Error("Cannot stringify current Windows user SID");
    }
    const address = Number(out[0]);
    try {
      let length = 0;
      while (length < 184 && read.u16(address, length * 2) !== 0) length++;
      const sid = Buffer.from(toArrayBuffer(address, 0, length * 2)).toString("utf16le");
      if (!/^S-1-(?:\d+-)*\d+$/.test(sid)) throw new Error("Invalid Windows user SID");
      return sid;
    } finally {
      kernel.LocalFree(address);
    }
  } finally {
    kernel.CloseHandle(token[0]);
  }
}

function openForCurrentUser(name, first) {
  const descriptor = new BigUint64Array(1);
  const dacl = wide(`D:P(A;;GA;;;${currentUserSid()})`);
  if (
    !security.ConvertStringSecurityDescriptorToSecurityDescriptorW(
      ptr(dacl),
      1,
      ptr(descriptor),
      null,
    )
  ) {
    throw new Error("Cannot create the shared tab pipe access control list");
  }
  const address = Number(descriptor[0]);
  // SECURITY_ATTRIBUTES for 64-bit Windows; the handle is not inheritable.
  const attrs = Buffer.alloc(24);
  attrs.writeUInt32LE(attrs.length);
  attrs.writeBigUInt64LE(descriptor[0], 8);
  try {
    const handle = kernel.CreateNamedPipeW(
      ptr(wide(name)),
      win.duplex | win.overlapped | (first ? win.firstInstance : 0),
      win.rejectRemote,
      3,
      maxMessageBytes + 1,
      maxMessageBytes + 1,
      0,
      ptr(attrs),
    );
    if (handle === win.invalidHandle)
      throw new Error(`Cannot open shared tab pipe: ${kernel.GetLastError()}`);
    return handle;
  } finally {
    kernel.LocalFree(address);
  }
}

// One pipe instance and one in-flight request. Overlapped Windows I/O keeps the
// browser disconnect/revoke path responsive even when a local client stalls.
function listenInstance(name, onRequest, onClose, first) {
  if (process.platform !== "win32" || !["x64", "arm64"].includes(process.arch)) {
    throw new Error("Chrome shared tab relay requires 64-bit Windows");
  }
  const handle = openForCurrentUser(name, first);
  const event = kernel.CreateEventW(null, 1, 0, null);
  if (!event) {
    kernel.CloseHandle(handle);
    throw new Error("Cannot create shared tab pipe event");
  }
  const overlap = Buffer.alloc(32);
  const count = new Uint32Array(1);
  const buffer = Buffer.alloc(maxMessageBytes + 1);
  let phase = "connect";
  let pending = false;
  let closed = false;
  let connection = 0;
  let offset = 0;
  let deadline = 0;
  let response;
  let finish;
  let postResponse;

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    if (pending) {
      kernel.CancelIoEx(handle, ptr(overlap));
      kernel.GetOverlappedResult(handle, ptr(overlap), ptr(count), 1);
    }
    kernel.CloseHandle(handle);
    kernel.CloseHandle(event);
    onClose();
  }

  function reset() {
    kernel.DisconnectNamedPipe(handle);
    phase = "connect";
    connection++;
    deadline = 0;
    offset = 0;
    response = undefined;
    finish = undefined;
    postResponse = undefined;
  }

  function succeeded() {
    if (phase === "connect") {
      phase = "read";
      deadline = Date.now() + 1500;
    } else if (phase === "read") {
      offset += count[0];
      const lineEnd = buffer.subarray(0, offset).indexOf(10);
      if (lineEnd < 0 && offset < buffer.length && count[0] > 0) return;
      if (lineEnd < 0 || lineEnd !== offset - 1) {
        reset();
        return;
      }
      phase = "command";
      deadline = Date.now() + 5000;
      const requestConnection = connection;
      onRequest(buffer.toString("utf8", 0, lineEnd), (reply, afterWrite) => {
        if (closed || phase !== "command" || requestConnection !== connection) return;
        response = Buffer.from(reply);
        finish = afterWrite;
        if (response.length > buffer.length) {
          close();
          return;
        }
        phase = "write";
        deadline = Date.now() + 1500;
        offset = 0;
      });
    } else if (phase === "write") {
      offset += count[0];
      if (offset < response.length && count[0] > 0) return;
      // The peer parses the newline first, then closes. Keep the pipe open
      // until the peer closes so DisconnectNamedPipe cannot discard the reply.
      phase = "drain";
      postResponse = finish;
      deadline = Date.now() + 1500;
    } else {
      const done = postResponse;
      reset();
      done?.();
    }
  }

  function failed() {
    if (phase === "connect") {
      close();
      return;
    }
    const done = finish;
    reset();
    done?.();
  }

  function cycle() {
    if (closed) return;
    if (deadline !== 0 && Date.now() > deadline) {
      if (!pending) {
        failed();
        return;
      }
      kernel.CancelIoEx(handle, ptr(overlap));
    }
    if (pending) {
      if (kernel.GetOverlappedResult(handle, ptr(overlap), ptr(count), 0)) {
        pending = false;
        succeeded();
      } else if (kernel.GetLastError() !== win.incomplete) {
        pending = false;
        failed();
      }
    }
    if (closed || pending || phase === "command") return;
    overlap.fill(0);
    overlap.writeBigUInt64LE(BigInt(event), 24);
    kernel.ResetEvent(event);
    count[0] = 0;
    const result =
      phase === "connect"
        ? kernel.ConnectNamedPipe(handle, ptr(overlap))
        : phase === "write"
          ? kernel.WriteFile(
              handle,
              ptr(response) + offset,
              response.length - offset,
              ptr(count),
              ptr(overlap),
            )
          : kernel.ReadFile(
              handle,
              ptr(buffer) + (phase === "read" ? offset : 0),
              phase === "read" ? buffer.length - offset : 1,
              ptr(count),
              ptr(overlap),
            );
    const code = result ? 0 : kernel.GetLastError();
    if (result || (phase === "connect" && code === win.pipeConnected)) succeeded();
    else if (code === win.pending) pending = true;
    else failed();
  }

  const timer = setInterval(cycle, 10);
  cycle();
  return close;
}

export function listenWindowsPipe(name, onRequest, onClose) {
  const instances = [];
  let closing = false;
  function close() {
    if (closing) return;
    closing = true;
    for (const stop of instances) stop();
    onClose();
  }
  try {
    // Reserve the endpoint exclusively before adding spare acceptors. A reply
    // can still be draining when the desktop starts the next serial request.
    for (let i = 0; i < 3; i++) instances.push(listenInstance(name, onRequest, close, i === 0));
  } catch (error) {
    closing = true;
    for (const stop of instances) stop();
    throw error;
  }
  return close;
}
