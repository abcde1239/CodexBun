import { createHash } from "node:crypto";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { userInfo } from "node:os";

const waitMs = 2500;

function openActivationPipe(name: string, activate: () => void): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => {
      socket.on("error", () => socket.destroy());
      socket.setTimeout(waitMs, () => socket.destroy());
      socket.write(process.pid + "\n");
      readLine(socket, (line) => {
        if (line !== "activate") return socket.destroy();
        try {
          activate();
          socket.end("ok\n");
        } catch (error) {
          console.warn("Could not activate the existing CodexBun window", error);
          socket.destroy();
        }
      });
    });
    server.once("error", reject);
    server.listen(name, () => {
      server.removeListener("error", reject);
      server.on("error", (error) => console.warn("CodexBun activation pipe", error));
      resolve(server);
    });
  });
}

function readLine(socket: Socket, receive: (line: string) => void) {
  let message = "";
  function onData(chunk: Buffer) {
    message += chunk.toString("ascii");
    if (message.length > 32) {
      socket.destroy();
      return;
    }
    if (!message.endsWith("\n")) return;
    socket.off("data", onData);
    receive(message.slice(0, -1));
  }
  socket.on("data", onData);
}

async function requestActivation(name: string) {
  const { dlopen } = await import("bun:ffi");
  const user = dlopen("user32.dll", {
    AllowSetForegroundWindow: { args: ["u32"], returns: "i32" },
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection(name);
      socket.once("error", reject);
      socket.once("close", () => reject(new Error("已有 CodexBun 窗口未确认激活请求。")));
      socket.setTimeout(waitMs, () => socket.destroy(new Error("已有 CodexBun 窗口没有响应。")));
      readLine(socket, (pid) => {
        if (!/^[1-9]\d{0,9}$/.test(pid) || Number(pid) >= 0xffffffff) return socket.destroy();
        // The process launched by the user may transfer its foreground permission to the owner.
        user.symbols.AllowSetForegroundWindow(Number(pid));
        readLine(socket, (reply) => {
          if (reply === "ok") resolve();
          socket.destroy();
        });
        socket.write("activate\n");
      });
    });
  } finally {
    user.close();
  }
}

export async function acquireDesktopInstance(
  identity: string,
  onActivate: () => void,
): Promise<boolean> {
  const { dlopen, ptr } = await import("bun:ffi");
  const kernel = dlopen("kernel32.dll", {
    ProcessIdToSessionId: { args: ["u32", "ptr"], returns: "i32" },
  });
  const session = Buffer.alloc(4);
  try {
    if (!kernel.symbols.ProcessIdToSessionId(process.pid, ptr(session)))
      throw new Error("无法确定 Windows 桌面会话。");
  } finally {
    kernel.close();
  }
  const scope = createHash("sha256")
    .update(JSON.stringify([identity, userInfo().username, session.readUInt32LE()]))
    .digest("hex");
  const name = "\\\\.\\pipe\\codexbun-" + scope;
  // Windows releases the pipe when the owner exits, even after an abnormal termination.
  for (let attempt = 0; ; attempt++) {
    try {
      const server = await openActivationPipe(name, onActivate);
      server.unref();
      process.once("exit", () => server.close());
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EADDRINUSE" && code !== "EACCES") throw error;
    }
    try {
      await requestActivation(name);
      return false;
    } catch (error) {
      if (attempt || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // The owner may have exited between our bind and connect.
    }
  }
}
