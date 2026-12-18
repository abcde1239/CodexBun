export type ChromiumBridgeCommand = {
  action: "status" | "enable" | "disable" | "openExtensionDirectory" | "revoke";
};
export type ChromiumBridgeRegistration =
  | "unsupported"
  | "unbundled"
  | "missing"
  | "registered"
  | "repair"
  | "disabled"
  | "conflict";
export type ChromiumBridgeStatus = {
  registration: ChromiumBridgeRegistration;
  share: "inactive" | "active" | "paused" | "unknown";
};
