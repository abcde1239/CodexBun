export type ChromeTabCommand =
  | { action: "status" | "refresh" | "discover" | "disconnect" }
  | { action: "attach"; id: string }
  | { action: "share"; id: string; localReadConsent: true };
export type ChromeTabStatus = {
  state: "disabled" | "unsupported" | "idle" | "windows" | "tabs" | "connected";
  choices?: { id: string; label: string }[];
  origin?: string;
};
