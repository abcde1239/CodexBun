import { useState, useEffect } from "react";
import { fileReadErrors, localizedFileReadError } from "../readErrors";
export type FileLocation = { workspacePath: string; relativePath: string };
type Read<T> =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; value: T };

// Callers key each reader to its location. Unmounting a collapsed branch, previous
// selection or workspace invalidates its promise, including a late rejection.
export function useProjectRead<T>(
  { workspacePath, relativePath }: FileLocation,
  load: (workspace: string, path: string) => Promise<T>,
  generation = 0,
) {
  const [result, setResult] = useState<Read<T>>({ phase: "loading" });
  useEffect(() => {
    let current = true;
    void load(workspacePath, relativePath).then(
      (value) => {
        if (current) setResult({ phase: "ready", value });
      },
      (cause) => {
        if (!current) return;
        const message = localizedFileReadError(cause) ?? fileReadErrors.unavailable;
        setResult({ phase: "error", message });
      },
    );
    return () => {
      current = false;
    };
  }, [workspacePath, relativePath, load, generation]);
  return result;
}
