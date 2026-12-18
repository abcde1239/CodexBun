import type { ComputerTarget } from "./target.ts";

export type ComputerApprovalGuard = () => void;

// Scope shared Chrome metadata to a serialized HTTP(S) origin.
export function chromeOriginTarget(origin: string | undefined): ComputerTarget | undefined {
  if (!origin) return;
  try {
    const url = new URL(origin);
    if ((url.protocol === "http:" || url.protocol === "https:") && url.origin === origin)
      return { id: "chrome:" + origin, label: origin };
  } catch {
    // Blank and opaque origins are ineligible.
  }
}

// The settings-owned connection offers metadata for one tab. It has no input or capture path.
export type ComputerSurface = {
  readonlyPage?: boolean;
  list(): Promise<{ id: string; label: string }[]>;
  targetScope?(id: string): Promise<ComputerTarget | undefined>;
  open(id: string, guard?: ComputerApprovalGuard): Promise<void>;
  currentOrigin?(): Promise<string | undefined>;
  read(
    expectedOrigin?: string,
    guard?: ComputerApprovalGuard,
  ): Promise<{
    text: string;
    controls: unknown[];
  }>;
  close(): void | Promise<void>;
};
