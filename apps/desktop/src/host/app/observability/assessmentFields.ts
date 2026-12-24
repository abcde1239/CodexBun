import { assessmentId } from "./assessment.ts";
export const maxItems = 4096;
export const invalidInput = () => new Error("Invalid or oversized assessment JSONL");

export function fields(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidInput();
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw invalidInput();
  return value as Record<string, unknown>;
}

export function choice<T extends string>(value: unknown, allowed: readonly T[]): T {
  const match = allowed.find((item) => item === value);
  if (match === undefined) throw invalidInput();
  return match;
}

export function items(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > maxItems) throw invalidInput();
  return value;
}

export function anonymousId(value: unknown): string {
  if (typeof value !== "string" || value.length !== 36 || !assessmentId.test(value))
    throw invalidInput();
  return value.toLowerCase();
}
