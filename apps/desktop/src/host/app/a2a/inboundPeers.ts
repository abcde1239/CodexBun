import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

// A label is for the local approval UI only. Identity always comes from the bearer.
export function inboundPeers(lifetime: AbortSignal) {
  lifetime.throwIfAborted();
  const peers = new Map<string, { name: string; token: string; owner: AbortController }>();
  function grant(name: string, id: string = randomUUID()) {
    if (
      typeof name !== "string" ||
      !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,31}$/u.test(name.trim()) ||
      peers.size >= 8 ||
      peers.has(id)
    )
      throw Error("无效的调用方名称或已达到授权上限");
    const label = name.trim().normalize("NFKC");
    if (
      label.length > 32 ||
      Array.from(peers.values()).some((p) => p.name.toLowerCase() === label.toLowerCase())
    )
      throw Error("请使用不同的调用方名称");
    peers.set(id, {
      name: label,
      token: randomBytes(32).toString("hex"),
      owner: new AbortController(),
    });
    return id;
  }
  grant("临时调用方", "default");
  function revoke(id: string) {
    const p = peers.get(id);
    peers.delete(id);
    p?.owner.abort();
  }
  lifetime.addEventListener(
    "abort",
    () => {
      for (const id of peers.keys()) revoke(id);
    },
    { once: true },
  );
  function authenticate(header: string) {
    const auth = Buffer.from(header);
    for (const [id, p] of peers) {
      const expected = Buffer.from("Bearer " + p.token);
      if (auth.length === expected.length && timingSafeEqual(auth, expected))
        return { id, signal: p.owner.signal };
    }
  }
  return {
    grant: (name: string) => {
      lifetime.throwIfAborted();
      return grant(name);
    },
    revoke,
    authenticate,
    token: (id: string) => peers.get(id)?.token,
    name: (id: string) => peers.get(id)?.name,
    list: () => Array.from(peers, ([id, p]) => ({ id, name: p.name })),
  };
}
