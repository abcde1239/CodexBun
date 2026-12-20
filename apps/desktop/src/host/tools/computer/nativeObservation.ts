import { MAX_COMPUTER_TEXT_BYTES } from "../../platform/toolContract.ts";
import { type SyntheticPenGeometry } from "../../platform/windows/input/syntheticPointer.ts";
import { type DailyVisualPage, type DailyVisualLookup } from "../browser/sessionContract.ts";
import { type ComputerTarget } from "../../platform/computer/target.ts";
import { type NativeToolReply } from "../../platform/windows/cua/nativeReply.ts";
import { maxNativeReply } from "../../platform/windows/cua/nativeTransport.ts";

export const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export const rows = (value: unknown) => (Array.isArray(value) ? value.map(object) : []);
export const number = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
export const text = (value: unknown, length = 512) =>
  typeof value === "string" ? value.slice(0, length) : "";
export const clean = (value: string) => value.trim().toLowerCase();
export const chromeExecutable = (label?: string) =>
  label !== undefined && clean(label) === "chrome.exe";

export type WindowIdentity = {
  is_on_screen?: boolean;
  pid: number;
  window_id: number;
  app_name: string;
  title: string;
};
export type Point = [number, number];
type Rect = { x: number; y: number; width: number; height: number };
const axStateFields = ["enabled", "selected"] as const;
type AxStateField = (typeof axStateFields)[number];
type AxState = Partial<Record<AxStateField, boolean>>;
type AxChange = { index: number } & (
  | { field: AxStateField; before: boolean; after: boolean }
  | { field: "value_changed" }
);
export type AxComparison = {
  status: "comparable" | "no_match" | "no_shared_fields" | "incomplete" | "unsupported";
  changes: AxChange[];
};
const maxAxChanges = 8;
// Leave room for a comparison status without displacing any published controls.
const captureContentBudget = MAX_COMPUTER_TEXT_BYTES - 96;
const maxSelectedControls = 16;
const selectedControlsBudget = 2048;
export type Element = {
  index: number;
  role: string;
  label: string;
  value?: string;
  axState: AxState;
  supportsSetValue?: boolean;
  comparisonKey?: string;
  comparableValue?: string;
  token: string;
  frame?: Rect;
};
export type LocalizedWindow = {
  selector: string;
  aumid: string;
  executable: string;
  instance: string;
};
export type BoundWindow = WindowIdentity & {
  localized?: LocalizedWindow;
  elements: Map<number, Element>;
  completeAx?: boolean;
  supportsAx?: boolean;
  pixelFrame?: { width: number; height: number };
  geometry?: string;
  pointerGeometry?: SyntheticPenGeometry;
  revision?: number;
  instance?: string;
  captureContextId?: string;
  capture?: string;
  dailyPage?: DailyVisualPage;
  dailyObserved?: true;
};
export const nativeIds = ({ pid, window_id }: Pick<WindowIdentity, "pid" | "window_id">) => ({
  pid,
  window_id,
});
export const idMatches = (window: WindowIdentity, args: Record<string, unknown>) =>
  (args.pid === undefined || args.pid === window.pid) &&
  (args.window_id === undefined || args.window_id === window.window_id);

export type NativeApprovalBinding = {
  target: ComputerTarget;
  sessionScope?: string;
  daily?: ReturnType<DailyVisualLookup>;
  pin: Pick<WindowIdentity, "pid" | "window_id">;
  nativeChrome: boolean;
  revalidate: () => Promise<void>;
  geometry: () => string | undefined;
};
const tokenFormat = /^[a-z0-9_-]{1,100}:\d{1,8}$/i;
export const maxAxElements = 500;

export function toWindow(record: Record<string, unknown>): WindowIdentity[] {
  const pid = number(record.pid),
    window_id = number(record.window_id);
  return pid && pid > 0 && window_id && window_id > 0
    ? [
        {
          pid,
          window_id,
          app_name: text(record.app_name),
          title: text(record.title),
          ...(typeof record.is_on_screen === "boolean" && { is_on_screen: record.is_on_screen }),
        },
      ]
    : [];
}

function rect(value: unknown): Rect | undefined {
  const r = object(value);
  const x = number(r.x),
    y = number(r.y),
    width = number(r.w ?? r.width),
    height = number(r.h ?? r.height);
  return x !== undefined && y !== undefined && width && height && width > 0 && height > 0
    ? { x, y, width, height }
    : undefined;
}

function withUsableReadback(receipt: Record<string, unknown>) {
  const verdict = object(receipt.verdict);
  const unknownDispatch = verdict.status === "refused" && receipt.dispatch === "unknown";
  if (
    typeof verdict.guidance !== "string" ||
    (!unknownDispatch && verdict.status !== "unverified") ||
    receipt.code === "background_route_unverified"
  )
    return receipt;
  return {
    ...receipt,
    verdict: {
      ...verdict,
      recommended: "inspect_readback",
      guidance: [
        "Inspect the returned observation first; capture again only if it is insufficient.",
        unknownDispatch
          ? "Dispatch is unknown. Do not replay or escalate based on this receipt. If the observation shows the goal is unmet, consider a separate action within the user’s delivery constraints. Clarify if uncertain."
          : "Do not repeat or escalate based on this receipt alone.",
      ].join(" "),
    },
  };
}

export function boundedCaptureJson(
  value: Record<string, unknown> & { observations: unknown[]; elements: unknown[] },
  coordinate: boolean,
  canAddress: boolean,
  comparison: AxComparison | undefined,
  unchangedIndexes?: ReadonlySet<number>,
) {
  const encode = ({ elements, observations, ...summary }: typeof value, compact = false) => {
    const hasReadback = coordinate || elements.length > 0 || observations.length > 0;
    return JSON.stringify({
      ...(hasReadback ? withUsableReadback(summary) : summary),
      ...(hasReadback &&
        summary.action === "sequence" &&
        Array.isArray(summary.steps) && {
          steps: summary.steps.map((step) => withUsableReadback(object(step))),
        }),
      addressing: {
        element: canAddress && elements.length > 0,
        coordinate: canAddress && coordinate,
      },
      replaces_previous_observation: true,
      ...(compact && {
        element_format: {
          compact_row: ["index", "role", "label"],
          guidance:
            "All rows contain current indexes. Omitted properties on compact rows are unknown. To read all returned fields, capture this window again in AX mode.",
        },
      }),
      elements: compact
        ? elements.map((element) => {
            const { index, role, label } = object(element);
            return typeof index === "number" && unchangedIndexes?.has(index)
              ? [index, role, label]
              : element;
          })
        : elements,
      observations,
    });
  };
  let result = value;
  if (Buffer.byteLength(encode(result)) > captureContentBudget) {
    // Prefer indexed controls over unbound observations and retain complete UTF-8 rows.
    result = { ...value, truncated: true };
    for (const key of ["observations", "elements"] as const) {
      const items = result[key];
      result[key] = [];
      if (Buffer.byteLength(encode(result)) > captureContentBudget) continue;
      let lo = 0;
      let hi = items.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        result[key] = items.slice(0, mid);
        if (Buffer.byteLength(encode(result)) <= captureContentBudget) lo = mid;
        else hi = mid - 1;
      }
      result[key] = items.slice(0, lo);
      break;
    }
  }
  let encoded = encode(result);
  if (comparison) {
    const lostElements = result.elements.length !== value.elements.length;
    const status =
      lostElements && comparison.status !== "unsupported" ? "incomplete" : comparison.status;
    const changes = lostElements ? [] : comparison.changes;
    for (let count = Math.min(changes.length, maxAxChanges); count >= 0; count--) {
      const enriched = {
        ...result,
        comparison: {
          status,
          ...(count < comparison.changes.length && { changes_truncated: true }),
        },
        ...(count > 0 && { changes: changes.slice(0, count) }),
      };
      const withComparison = encode(enriched);
      if (Buffer.byteLength(withComparison) <= MAX_COMPUTER_TEXT_BYTES) {
        encoded = withComparison;
        result = enriched;
        break;
      }
    }
  }
  const selected = result.elements.flatMap((element) => {
    const row = object(element);
    return typeof row.selected === "boolean"
      ? [{ index: row.index, role: row.role, label: row.label, selected: row.selected }]
      : [];
  });
  if (selected.length > 0 || result.truncated === true) {
    // Put positively selected controls first, while preserving tree order within each group.
    selected.sort((a, b) => Number(b.selected) - Number(a.selected));
    for (let count = Math.min(selected.length, maxSelectedControls); count >= 0; count--) {
      const rows = selected.slice(0, count);
      if (Buffer.byteLength(JSON.stringify(rows)) > selectedControlsBudget) continue;
      const enriched = {
        ...result,
        ...(count > 0 && { selected_controls: rows }),
        ...((count < selected.length || result.truncated === true) && {
          selected_controls_truncated: true,
        }),
      };
      const withSelection = encode(enriched);
      if (Buffer.byteLength(withSelection) <= MAX_COMPUTER_TEXT_BYTES) {
        encoded = withSelection;
        result = enriched;
        break;
      }
    }
  }
  if (unchangedIndexes?.size && result.truncated !== true) {
    const compact = encode(result, true);
    if (Buffer.byteLength(compact) < Buffer.byteLength(encoded)) encoded = compact;
  }
  return { encoded, elementCount: result.elements.length };
}
export function incompleteAx(state: Record<string, unknown>, entries: unknown[]) {
  return (
    state.truncated === true ||
    state.elements_complete === false ||
    (number(state.total_element_count) ?? 0) > entries.length ||
    entries.length >= maxAxElements
  );
}

export function nativeElements(state: Record<string, unknown>) {
  const result = new Map<number, Element>();
  for (const record of rows(state.elements).slice(0, maxAxElements)) {
    const index = number(record.element_index),
      token = text(record.element_token, 120);
    if (index === undefined || !tokenFormat.test(token)) continue;
    const role = text(record.role, 70),
      label = text(record.label, 240);
    const axState: AxState = {};
    for (const field of axStateFields) {
      if (typeof record[field] === "boolean") axState[field] = record[field];
    }
    result.set(index, {
      index,
      role,
      label,
      axState,
      supportsSetValue: Array.isArray(record.actions)
        ? record.actions.includes("set_value")
        : undefined,
      comparisonKey:
        role && label && role === record.role && label === record.label
          ? JSON.stringify([role, label])
          : undefined,
      comparableValue:
        record.is_password === false &&
        typeof record.value === "string" &&
        record.value.length <= 500
          ? record.value
          : undefined,
      value:
        record.is_password === false && typeof record.value === "string"
          ? text(record.value, 500)
          : undefined,
      token,
      frame: rect(record.screenshot_frame),
    });
  }
  return result;
}

export function uniqueAxControls(elements: Iterable<Element>) {
  const controls = new Map<string, Element | undefined>();
  for (const element of elements) {
    if (!element.comparisonKey) continue;
    controls.set(element.comparisonKey, controls.has(element.comparisonKey) ? undefined : element);
  }
  return controls;
}

export function axElementRow({
  index,
  role,
  label,
  value,
  frame,
  axState,
  supportsSetValue,
}: Element) {
  return { index, role, label, value, frame, ...axState, supports_set_value: supportsSetValue };
}

export function unchangedAxIndexes(previous: Map<number, Element>, current: Element[]) {
  const old = uniqueAxControls(previous.values());
  const fresh = uniqueAxControls(current);
  const previousOrder = [...previous.values()];
  return new Set(
    current.flatMap((element, order) => {
      if (!element.comparisonKey || element.axState.selected === true) return [];
      const prior = old.get(element.comparisonKey);
      return prior &&
        prior === previousOrder[order] &&
        fresh.get(element.comparisonKey) === element &&
        JSON.stringify(axElementRow(prior)) === JSON.stringify(axElementRow(element))
        ? [element.index]
        : [];
    }),
  );
}

export function compareAx(previous: Iterable<Element>, current: Iterable<Element>): AxComparison {
  const before = uniqueAxControls(previous);
  const changes: AxChange[] = [];
  let matched = false;
  let comparable = false;
  for (const [key, currentControl] of uniqueAxControls(current)) {
    // Keep one additional change to distinguish a capped list from an exact fit.
    if (changes.length > maxAxChanges) break;
    const old = before.get(key);
    if (!old || !currentControl) continue;
    matched = true;
    const index = currentControl.index;
    for (const field of axStateFields) {
      if (changes.length > maxAxChanges) break;
      const from = old.axState[field],
        to = currentControl.axState[field];
      if (typeof from !== "boolean" || typeof to !== "boolean") continue;
      comparable = true;
      if (from !== to) changes.push({ index, field, before: from, after: to });
    }
    if (old.comparableValue !== undefined && currentControl.comparableValue !== undefined) {
      comparable = true;
      if (changes.length <= maxAxChanges && old.comparableValue !== currentControl.comparableValue)
        changes.push({ index, field: "value_changed" });
    }
  }
  return { status: comparable ? "comparable" : matched ? "no_shared_fields" : "no_match", changes };
}

export function rawImage(reply: NativeToolReply): Buffer | undefined {
  const encoded =
    reply.images.find((part) => part.mimeType === "image/png")?.data ??
    reply.state.screenshot_base64 ??
    reply.state.screenshot_png_b64 ??
    reply.state.png_b64;
  if (typeof encoded !== "string" || encoded.length > maxNativeReply) return;
  const png = Buffer.from(encoded, "base64");
  if (
    png.length >= 57 &&
    png.toString("base64") === encoded &&
    png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
  )
    return png;
}
