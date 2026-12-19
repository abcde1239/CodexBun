import { devicePermissionKeys, type DevicePermissions } from "@codexbun/mobile-protocol/pairing";

export function hostPermissions(value: unknown): DevicePermissions | undefined {
  if (!value || typeof value !== "object") return;
  const record = value as Partial<DevicePermissions>;
  if (
    devicePermissionKeys.every(
      (key) =>
        typeof record[key] === "boolean" ||
        (key === "approveRequests" && record[key] === undefined),
    )
  )
    return record as DevicePermissions;
}
