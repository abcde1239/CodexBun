import { invalid } from "./errors.ts";
import { allowedKeys, record } from "./request.ts";

export type ViewportPoint = { x: number; y: number };
export type BrowserViewport = {
  id: string;
  width: number;
  height: number;
  imageWidth: number;
  imageHeight: number;
};
export const viewportIdPattern = /^[a-f0-9]{32}$/;
export const maxViewportDimension = 8192;
export const maxDragPoints = 24;
const pixel = { type: "integer", minimum: 0, maximum: maxViewportDimension - 1 };
export const viewportProperties = {
  viewport_id: {
    type: "string",
    pattern: viewportIdPattern.source,
    description:
      "Opaque ID from the current screenshot. Required for shared coordinate input and drag.",
  },
  x: pixel,
  y: pixel,
  path: {
    type: "array",
    minItems: 1,
    maxItems: maxDragPoints,
    description:
      "Ordered viewport CSS pixel points. Drag needs at least two; move_path uses no button.",
    items: {
      type: "object",
      additionalProperties: false,
      required: ["x", "y"],
      properties: { x: pixel, y: pixel },
    },
  },
};
export function readViewportPoint(record: Record<string, unknown>): ViewportPoint {
  const { x, y } = record;
  if (
    typeof x !== "number" ||
    !Number.isInteger(x) ||
    x < 0 ||
    x >= maxViewportDimension ||
    typeof y !== "number" ||
    !Number.isInteger(y) ||
    y < 0 ||
    y >= maxViewportDimension
  )
    throw invalid();
  return { x, y };
}
export function readDragPath(value: unknown, minimum = 2): ViewportPoint[] {
  if (!Array.isArray(value) || value.length < minimum || value.length > maxDragPoints)
    throw invalid();
  return Array.from(value, (point: unknown) => {
    if (!record(point) || !allowedKeys(point, ["x", "y"])) throw invalid();
    return readViewportPoint(point);
  });
}
export function readViewportId(value: unknown): string {
  if (typeof value !== "string" || !viewportIdPattern.test(value)) throw invalid();
  return value;
}
export function projectBrowserViewport(value: unknown): BrowserViewport | undefined {
  if (!record(value) || typeof value.id !== "string" || !viewportIdPattern.test(value.id)) return;
  const { id, width, height, imageWidth, imageHeight } = value;
  const dimension = (value: unknown): value is number =>
    typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= maxViewportDimension;
  if (![width, height, imageWidth, imageHeight].every(dimension)) return;
  if (!dimension(width) || !dimension(height) || !dimension(imageWidth) || !dimension(imageHeight))
    return;
  return { id, width, height, imageWidth, imageHeight };
}

export const inspectedStyleProperties = [
  "display",
  "visibility",
  "position",
  "pointerEvents",
  "overflowX",
  "overflowY",
  "opacity",
  "zIndex",
] as const;
const styleValues = {
  display:
    /^(?:none|contents|block|inline|inline-block|flex|inline-flex|grid|inline-grid|flow-root|list-item|table|inline-table|table-(?:row|cell|caption|column|header-group|footer-group|row-group|column-group)|ruby|ruby-base|ruby-text)$/,
  visibility: /^(?:visible|hidden|collapse)$/,
  position: /^(?:static|relative|absolute|fixed|sticky)$/,
  pointerEvents:
    /^(?:auto|none|visiblepainted|visiblefill|visiblestroke|visible|painted|fill|stroke|bounding-box|all)$/i,
  overflowX: /^(?:visible|hidden|clip|scroll|auto)$/,
  overflowY: /^(?:visible|hidden|clip|scroll|auto)$/,
  opacity: /^(?:0(?:\.\d{1,12})?|1(?:\.0{1,12})?)$/,
  zIndex: /^(?:auto|-?\d{1,10})$/,
};
export function projectBrowserStyles(value: unknown) {
  if (!record(value) || !record(value.styles)) return;
  const source = value.styles;
  const styles = Object.fromEntries(
    inspectedStyleProperties.flatMap((key) => {
      const entry = source[key];
      return typeof entry === "string" && styleValues[key].test(entry) ? [[key, entry]] : [];
    }),
  );
  if (!Object.keys(styles).length) return;
  return { styles };
}

export function projectDebugSummary(value: unknown) {
  if (
    !record(value) ||
    !record(value.console) ||
    !record(value.network) ||
    !record(value.performance)
  )
    return;
  const count = (value: unknown, max: number): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
  const { sampleMs, exceptions } = value;
  const { error, warning } = value.console;
  if (
    !count(sampleMs, 10_000) ||
    !count(exceptions, 10_000) ||
    !count(error, 10_000) ||
    !count(warning, 10_000)
  )
    return;
  const { success, redirect, clientError, serverError, failed } = value.network;
  if (
    !count(success, 10_000) ||
    !count(redirect, 10_000) ||
    !count(clientError, 10_000) ||
    !count(serverError, 10_000) ||
    !count(failed, 10_000)
  )
    return;
  const source = value.performance;
  const performance = Object.fromEntries(
    ["layoutCount", "styleRecalcCount", "layoutMs", "styleRecalcMs", "scriptMs", "taskMs"].flatMap(
      (key) => {
        const item = source[key];
        return count(item, 86_400_000) ? [[key, item]] : [];
      },
    ),
  );
  const kinds = ["console_error", "console_warning", "exception", "http", "failed"] as const;
  const events = Array.isArray(value.events)
    ? (value.events as unknown[]).slice(0, 12).flatMap((entry) => {
        if (!record(entry)) return [];
        const kind = kinds.find((candidate) => candidate === entry.kind);
        if (!kind) return [];
        const status =
          kind === "http" && count(entry.status, 599) && entry.status >= 100
            ? entry.status
            : undefined;
        if (kind === "http" && status === undefined) return [];
        return [
          {
            kind,
            ...(status !== undefined && { status }),
            ...(count(entry.elapsedMs, 10_000) && { elapsedMs: entry.elapsedMs }),
          },
        ];
      })
    : undefined;
  return {
    sampleMs,
    console: { error, warning },
    exceptions,
    network: { success, redirect, clientError, serverError, failed },
    performance,
    ...(events && { events }),
  };
}
