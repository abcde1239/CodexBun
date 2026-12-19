import type { Binding } from "@codexbun/mobile-protocol/pairing";

export type RelayTarget = Pick<Binding, "origin" | "lanPin">;

export function sameBinding(a: Binding | null | undefined, b: Binding) {
  return a?.origin === b.origin && a.token === b.token && a.lanPin === b.lanPin;
}
