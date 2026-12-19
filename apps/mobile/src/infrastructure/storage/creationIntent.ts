import * as Store from "expo-secure-store";
import { isOp } from "@codexbun/mobile-protocol/chats";
import type { Binding } from "@codexbun/mobile-protocol/pairing";
import { sameBinding } from "../relay/relayBinding";

let writing = Promise.resolve();
function serial<T>(action: () => Promise<T>) {
  const next = writing.then(action);
  writing = next.then(
    () => {},
    () => {},
  );
  return next;
}

function storageHash(signature: string) {
  // SecureStore keys are restricted to ASCII. Validate the full identity inside storage.
  let hash = 2166136261;
  for (let i = 0; i < signature.length; i++)
    hash = Math.imul(hash ^ signature.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16);
}

// Keep the legacy slot for unpinned bindings. A LAN receipt belongs to the exact
// binding, even when a new certificate uses the same address and thread share ID.
export function messageReceipt(thread: string, binding?: Binding) {
  const owner = binding?.lanPin !== undefined ? binding : undefined;
  const slot = owner
    ? `codexbun.op.lan.${thread}.${storageHash(JSON.stringify([owner.origin, owner.token, owner.lanPin]))}`
    : "codexbun.op." + thread;
  async function read() {
    const raw = await Store.getItemAsync(slot);
    if (!owner || !raw) return raw;
    const value = JSON.parse(raw);
    if (!sameBinding(value?.owner, owner) || !isOp(value?.op)) throw Error("Invalid send receipt");
    return value.op as string;
  }
  return {
    read: () => serial(read),
    save: (op: string) =>
      serial(async () => {
        const current = await read();
        if (current && current !== op) throw Error("A previous send is still pending");
        await Store.setItemAsync(slot, owner ? JSON.stringify({ owner, op }) : op);
      }),
    confirm: (op: string) =>
      serial(async () => {
        const current = await read();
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
    ...(binding.lanPin === undefined ? [] : ["lan", binding.lanPin]),
    binding.origin,
    binding.token,
    project,
    name,
    ...(firstMessage === undefined ? [] : [firstMessage]),
  ]);
  const slot = "codexbun.create.v1." + storageHash(signature);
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
