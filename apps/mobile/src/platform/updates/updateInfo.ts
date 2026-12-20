import { Linking } from "react-native";
import { expo } from "../../../app.json";

export const mobileVersion = expo.version;

export type MobileUpdateState = {
  phase:
    | "idle"
    | "checking"
    | "available"
    | "latest"
    | "downloading"
    | "ready"
    | "installing"
    | "permission"
    | "error"
    | "unsupported";
  auto: boolean;
  target?: { version: string };
  saving?: boolean;
};

export async function showReleases() {
  await Linking.openURL("https://github.com/abcde1239/CodexBun/releases/latest");
}
