import { closeSync, mkdirSync, openSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

type ShowMessageBox = (options: {
  type: "question";
  title: string;
  message: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
}) => Promise<{ response: number }>;

export function createWindowClosePreference(userData: string, showMessageBox: ShowMessageBox) {
  // Presence of this private marker is the entire setting. Enable and disable are atomic.
  const marker = join(userData, "confirm-window-close");
  let pending: object | undefined;
  function read() {
    return statSync(marker, { throwIfNoEntry: false })?.isFile() === true;
  }
  return {
    read,
    set(input: { enabled: boolean }) {
      if (typeof input?.enabled !== "boolean") throw new Error("无效的窗口关闭设置。");
      if (input.enabled) {
        mkdirSync(userData, { recursive: true });
        closeSync(openSync(marker, "a", 0o600));
      } else {
        try {
          unlinkSync(marker);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      return input.enabled;
    },
    cancelPending() {
      pending = undefined;
    },
    request(proceed: () => void) {
      if (pending) return;
      let confirm = true;
      try {
        confirm = read();
      } catch {
        // If the preference cannot be read, ask before closing.
      }
      if (!confirm) {
        proceed();
        return;
      }
      const attempt = (pending = {});
      // Return the native close veto before opening another modal native loop.
      setImmediate(async () => {
        if (pending !== attempt) return;
        try {
          const result = await showMessageBox({
            type: "question",
            title: "CodexBun",
            message: "关闭此窗口？",
            buttons: ["取消", "关闭窗口"],
            cancelId: 0,
            defaultId: 0,
          });
          if (pending === attempt && result.response === 1) proceed();
        } catch (error) {
          console.warn("Window close confirmation failed", error);
        } finally {
          if (pending === attempt) pending = undefined;
        }
      });
    },
  };
}
