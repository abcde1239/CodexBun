export type Pixel = Readonly<{ x: number; y: number }>;
export type PixelRect = Readonly<Pixel & { width: number; height: number }>;
export type SyntheticPenGeometry = Readonly<{
  thread: number;
  outer: PixelRect;
  client: PixelRect;
  capture: PixelRect;
  desktop: PixelRect;
  dpi: number;
}>;
export type PenFrame = "down" | "move" | "up" | "cancel";
export type PenWindow = Readonly<{
  geometry: SyntheticPenGeometry;
  foreground: number;
}>;
export type PenActivity = Readonly<Pixel & { tick: number; nowTick: number; blocked: boolean }>;
export interface WindowsPen {
  window(): PenWindow | undefined;
  hit(point: Pixel): boolean;
  activity(): PenActivity | undefined;
  start(): boolean;
  send(frame: PenFrame, point: Pixel): boolean;
  close(): void;
  preflight?(points: readonly Pixel[]): boolean;
}
