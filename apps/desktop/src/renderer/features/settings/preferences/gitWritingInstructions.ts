import { useSyncExternalStore } from "react";

export function gitWritingInstructions(key: string, limit: number) {
  const changes = new EventTarget();
  function read() {
    try {
      const text = window.localStorage.getItem(key) ?? "";
      return text.length <= limit ? text : null;
    } catch {
      return null;
    }
  }

  function subscribe(notify: () => void) {
    function sync(event: StorageEvent) {
      if (event.key === key || event.key === null) notify();
    }
    changes.addEventListener("change", notify);
    window.addEventListener("storage", sync);
    return () => {
      changes.removeEventListener("change", notify);
      window.removeEventListener("storage", sync);
    };
  }

  const useValue = () => useSyncExternalStore(subscribe, read, () => null);

  function save(expected: string, text: string) {
    if (text.length > limit || expected !== read())
      throw new Error("已保存的指令发生变化，请重新载入。");
    if (text) window.localStorage.setItem(key, text);
    else window.localStorage.removeItem(key);
    changes.dispatchEvent(new Event("change"));
  }

  return { read, useValue, save, limit };
}
