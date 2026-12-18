import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import {
  assertBundledPets,
  assertPublicAssets,
  releaseEnvironment,
} from "../../../../../scripts/package-environment.mjs";

test.each(["windows", "android", "dev"])(
  "%s packaging passes only its approved inputs to children",
  (target) => {
    const source = {
      Path: "tools",
      SystemRoot: "Windows",
      JAVA_HOME: "java",
      ISCC: "iscc",
      MOBILE_PUBLIC_ORIGIN: "private",
      CODEXBUN_PUSH_ACCESS_TOKEN: "private",
      GOOGLE_APPLICATION_CREDENTIALS: "private",
      CODEXBUN_ANDROID_EXPO_PROJECT_ID: "fixture-project",
      CODEXBUN_ANDROID_GOOGLE_SERVICES_FILE: "fixture-client.json",
      Api_Token: "private",
      VITE_EXAMPLE: "private",
      EXPO_PUBLIC_HOST: "private",
      CUSTOM: "private",
      NODE_OPTIONS: "private",
      EXPO_NO_DOTENV: "0",
      EXPO_NO_CLIENT_ENV_VARS: "0",
    };
    const env = releaseEnvironment(target, source);
    expect(env).toEqual({
      Path: "tools",
      SystemRoot: "Windows",
      CI: "1",
      EXPO_NO_DOTENV: "1",
      EXPO_NO_CLIENT_ENV_VARS: "1",
      ...(target === "android" && {
        JAVA_HOME: "java",
        CODEXBUN_ANDROID_EXPO_PROJECT_ID: "fixture-project",
        CODEXBUN_ANDROID_GOOGLE_SERVICES_FILE: "fixture-client.json",
      }),
      ...(target === "windows" && { ISCC: "iscc" }),
    });
    expect(source.EXPO_NO_DOTENV).toBe("0");
  },
);

test("rejects private configuration even inside a nested asset directory", () => {
  const root = mkdtempSync(join(tmpdir(), "codexbun-assets-"));
  try {
    const dir = join(root, "nested");
    mkdirSync(dir);
    writeFileSync(join(dir, "public.json"), "{}");
    expect(() => assertPublicAssets(root)).not.toThrow();
    for (const name of [".env", ".env.production.local", "binding.sqlite", "binding.sqlite-wal"]) {
      const path = join(dir, name);
      writeFileSync(path, "private marker");
      expect(() => assertPublicAssets(root)).toThrow("Local configuration");
      rmSync(path);
    }
    writeFileSync(join(dir, "example.CODEXBUN-THEME"), "fixture");
    expect(() => assertPublicAssets(root)).toThrow("User theme packages");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Windows stages only the original Bun rabbit assets", () => {
  const root = mkdtempSync(join(tmpdir(), "codexbun-pets-"));
  try {
    const bun = join(root, "bun");
    cpSync(new URL("../../../../../asset/pets/bun/", import.meta.url), bun, { recursive: true });
    expect(() => assertBundledPets(root)).not.toThrow();
    writeFileSync(join(bun, "spritesheet.png"), "replacement");
    expect(() => assertBundledPets(root)).toThrow("does not match");
    writeFileSync(join(bun, "extra.png"), "extra");
    expect(() => assertBundledPets(root)).toThrow("only the Bun manifest");
    mkdirSync(join(root, "other"));
    expect(() => assertBundledPets(root)).toThrow("Only the Bun rabbit");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
