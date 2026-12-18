import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  isDailyChromeProfileId,
  listDailyChromeProfiles,
} from "../../platform/windows/browser/dailyChromeProfiles.ts";

function readSelection(input: unknown) {
  if (
    !input ||
    typeof input !== "object" ||
    !Object.hasOwn(input, "chromeProfile") ||
    Object.keys(input).length !== 1
  )
    throw new Error("日常 Chrome 资料设置无效。");
  const { chromeProfile } = input as { chromeProfile: unknown };
  if (
    chromeProfile !== "" &&
    chromeProfile !== "last-used" &&
    !isDailyChromeProfileId(chromeProfile)
  )
    throw new Error("日常 Chrome 资料设置无效。");
  return chromeProfile;
}

export function createComputerUseSettings(
  userData: string,
  listProfiles = listDailyChromeProfiles,
) {
  const path = join(userData, "computer-use-settings.json");
  async function readChromeProfile() {
    try {
      return readSelection(JSON.parse(await readFile(path, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw new Error("无法读取日常 Chrome 资料设置。", { cause: error });
    }
  }
  async function choices() {
    return (await listProfiles()).map(({ id, name, recent }) => ({ id, name, recent }));
  }
  return {
    readChromeProfile,
    async get() {
      const [chromeProfile, chromeProfiles] = await Promise.all([readChromeProfile(), choices()]);
      return { chromeProfile, chromeProfiles };
    },
    async set(input: unknown) {
      const chromeProfile = readSelection(input);
      const chromeProfiles = await choices();
      if (
        isDailyChromeProfileId(chromeProfile) &&
        !chromeProfiles.some(({ id }) => id === chromeProfile)
      )
        throw new Error("日常 Chrome 资料已不可用。请重新选择。");
      if (chromeProfile === "last-used" && !chromeProfiles.some(({ recent }) => recent))
        throw new Error("目前无法确认最近使用的日常 Chrome 资料。请重新选择。");
      await mkdir(userData, { recursive: true });
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify({ chromeProfile }) + "\n", {
          flag: "wx",
          mode: 0o600,
        });
        await rename(temporary, path);
      } finally {
        await unlink(temporary).catch(() => {});
      }
      return { chromeProfile, chromeProfiles };
    },
  };
}
