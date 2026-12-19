import type { DevicePermissionChange } from "@codexbun/mobile-protocol/pairing";
import type { catalogGrant } from "./catalogGrant.ts";
import type { Grants } from "./session.ts";

type Clearable = { clear(): void };
type PushAccess = { invalidate(clearRegistration?: boolean): void; persist(): void };

// Keep grant mutations and their effects on in-flight work together, independent of HTTP and CLI.
export function pairingAccess(
  grants: ReturnType<typeof catalogGrant>,
  commits: Clearable,
  chats: Clearable,
  push: PushAccess,
  temporary: boolean,
) {
  function invalidateClients(clearRegistration?: boolean) {
    push.invalidate(clearRegistration);
    chats.clear();
  }
  function invalidateBinding() {
    commits.clear();
    invalidateClients(true);
  }
  function invalidateOrigin(clearRegistration?: boolean) {
    commits.clear();
    chats.clear();
    push.invalidate(clearRegistration);
  }
  const sessionGrants: Grants = {
    get: grants.get,
    set(hash, allowFull) {
      grants.set(hash, allowFull);
      invalidateBinding();
    },
    clear() {
      grants.clear();
      invalidateBinding();
    },
  };
  const adminGrants = {
    get: grants.get,
    active: grants.active,
    permissions: grants.permissions,
    persistent: grants.persistent,
    updatePermission(change: DevicePermissionChange) {
      if (!grants.updatePermission(change)) return false;
      commits.clear();
      return true;
    },
    setPersistent(value: boolean) {
      grants.setPersistent(!temporary && value);
      push.persist();
    },
  };
  return {
    sessionGrants,
    adminGrants,
    invalidateClients,
    originChanged: () => invalidateOrigin(true),
    originUnavailable: () => invalidateOrigin(),
    resumeSharing() {
      if (!grants.get()) return false;
      grants.enable(true);
      return true;
    },
    pauseSharing() {
      grants.enable(false);
      commits.clear();
      invalidateClients();
    },
  };
}
