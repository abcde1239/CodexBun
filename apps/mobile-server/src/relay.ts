import { isSnapshot, type Snapshot, type View } from "@codexbun/mobile-protocol";

// One process is one grant. Never replace its share, even after a socket disconnects.
export function createRelay(now = Date.now) {
  let snapshot: Snapshot | null = null;
  let lastSeenAt: number | null = null;
  let connected = false;
  return {
    receive(raw: string) {
      let next: unknown;
      try {
        next = JSON.parse(raw);
      } catch {
        return false;
      }
      if (!isSnapshot(next)) return false;
      if (snapshot) {
        if (
          snapshot.shareId !== next.shareId ||
          snapshot.device !== next.device ||
          snapshot.task !== next.task
        )
          return false;
        if (next.revision < snapshot.revision) return true;
        if (
          next.revision === snapshot.revision &&
          (next.state !== snapshot.state || next.updatedAt !== snapshot.updatedAt)
        )
          return false;
        if (
          next.revision > snapshot.revision &&
          ["completed", "interrupted", "failed", "unknown"].includes(snapshot.state)
        )
          return false;
      }
      snapshot = next;
      lastSeenAt = now();
      connected = true;
      return true;
    },
    disconnect() {
      connected = false;
    },
    view(): View {
      return {
        snapshot,
        lastSeenAt,
        online: connected && lastSeenAt !== null && now() - lastSeenAt < 30000,
      };
    },
  };
}
