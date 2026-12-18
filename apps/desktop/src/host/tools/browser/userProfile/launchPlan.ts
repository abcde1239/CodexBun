import { DesktopToolError } from "../../../platform/toolContract.ts";
import { resolveDailyChromeProfile } from "../../../platform/windows/browser/dailyChromeProfiles.ts";

export type DailyLaunchPlan = {
  profile?: { id: string; name: string };
  revalidate: () => Promise<void>;
};

const changed = () => new DesktopToolError("daily_chrome_profile_changed");

/** Pin the approved profile even when the setting refers to a changing Chrome preference. */
export async function prepareDailyLaunch(
  readChromeProfile: (() => Promise<string>) | undefined,
  hasPickerChoice: boolean,
  signal: AbortSignal,
): Promise<DailyLaunchPlan> {
  const preference = (await readChromeProfile?.()) ?? "";
  signal.throwIfAborted();
  if (preference && hasPickerChoice)
    throw new DesktopToolError("daily_chrome_picker_profile_conflict");
  const selection =
    preference === "last-used"
      ? { mode: "recent" as const }
      : preference
        ? { mode: "fixed" as const, profileId: preference }
        : undefined;
  const resolved = selection && (await resolveDailyChromeProfile(selection));
  signal.throwIfAborted();
  if (selection && !resolved) throw new DesktopToolError("daily_chrome_profile_unavailable");
  const profile = resolved && { id: resolved.id, name: resolved.name };
  return {
    profile,
    async revalidate() {
      if (((await readChromeProfile?.()) ?? "") !== preference) throw changed();
      if (selection && profile) {
        const fresh = await resolveDailyChromeProfile(selection);
        if (fresh?.id !== profile.id || fresh.name !== profile.name) throw changed();
      }
      signal.throwIfAborted();
    },
  };
}
