import * as Store from "expo-secure-store";
import { isOp } from "@codexbun/mobile-protocol/chats";
import type { Binding } from "@codexbun/mobile-protocol/pairing";

let writing = Promise.resolve();
function serial<T>(action: () => Promise<T>) {
  const next = writing.then(action);
  writing = next.then(
    () => {},
    () => {},
  );
  return next;
}

// Keep the legacy per-share slot. A delayed completion can only clear its own operation.
export function messageReceipt(thread: string) {
  const slot = "codexbun.op." + thread;
  return {
    read: () => serial(() => Store.getItemAsync(slot)),
    save: (op: string) =>
      serial(async () => {
        const current = await Store.getItemAsync(slot);
        if (current && current !== op) throw Error("A previous send is still pending");
        await Store.setItemAsync(slot, op);
      }),
    confirm: (op: string) =>
      serial(async () => {
        const current = await Store.getItemAsync(slot);
        if (current !== op) return current ?? "";
        await Store.deleteItemAsync(slot);
        return "";
      }),
  };
}

export function creationIntent(
  binding: Binding,
  project: string,
  name: string,
  firstMessage?: string,
) {
  const signature = JSON.stringify([
    binding.origin,
    binding.token,
    project,
    name,
    ...(firstMessage === undefined ? [] : [firstMessage]),
  ]);
  // SecureStore keys are restricted to ASCII. Validate the full identity inside encrypted storage.
  let hash = 2166136261;
  for (let i = 0; i < signature.length; i++)
    hash = Math.imul(hash ^ signature.charCodeAt(i), 16777619);
  const slot = "codexbun.create.v1." + (hash >>> 0).toString(16);
  async function read() {
    const raw = await Store.getItemAsync(slot);
    if (!raw) return;
    const record = JSON.parse(raw);
    if (record.signature !== signature || !isOp(record.op)) throw Error("Invalid creation receipt");
    return record.op as string;
  }
  return {
    prepare: () =>
      serial(async () => {
        const pending = await read();
        if (pending) return pending;
        const op = `create-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
        await Store.setItemAsync(slot, JSON.stringify({ signature, op }));
        return op;
      }),
    confirm: (op: string) =>
      serial(async () => {
        if ((await read()) === op) await Store.deleteItemAsync(slot);
      }),
  };
}
