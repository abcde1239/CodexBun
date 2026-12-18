export type DailyChromeProfileSettings = {
  /** Empty preserves Chrome's normal startup. "last-used" selects Chrome's most recent profile. */
  chromeProfile: string;
  chromeProfiles: { id: string; name: string; recent: boolean }[];
};
