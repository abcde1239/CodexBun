import type * as Runtime from "./xtermRuntime";

// This function lives outside the chunk so importing the terminal panel does not initialize xterm.
export function loadXterm(): Promise<typeof Runtime> {
  return import("./xtermRuntime");
}
