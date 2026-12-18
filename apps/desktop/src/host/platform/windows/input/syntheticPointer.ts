import { setTimeout as delay } from "node:timers/promises";
import { openWindowsPen } from "./windowsPen";
import { createWindowDragLock, openWindowsWindowDrag, type WindowDragLock } from "./windowDrag";

export type PenPoint = Readonly<{ x: number; y: number; atMs: number }>;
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
export type SyntheticPenTarget = Readonly<{
  pid: number;
  windowId: number;
  geometry: SyntheticPenGeometry;
  screenshot: Readonly<{ width: number; height: number }>;
}>;
export type SyntheticPenOptions = Readonly<{
  foreground: boolean;
  signal: AbortSignal;
  onPoint?: (point: Pixel) => void;
  guard?: () => void;
  batch?: readonly (readonly PenPoint[])[];
}>;
export type SyntheticPenResult =
  | { status: "dispatched" }
  | { status: "refused" | "interrupted"; code: SyntheticPenFailure };

type SyntheticPenFailure =
  | "invalid_path"
  | "stale_frame"
  | "background_unavailable"
  | "foreground_changed"
  | "target_obscured"
  | "user_input"
  | "cancelled"
  | "pointer_unavailable"
  | "pointer_injection_failed";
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

const maxFrames = 512;
const maxStrokes = 8;
const maxDuration = 12_000;
const minFrameInterval = 4;
const guardInterval = 16;
const penSettleMs = 32;
let busy = false;

type PenDispatch = { point: Pixel; tick: number };
type PenInput = { observed: PenActivity; lastDispatch?: PenDispatch };
type PenBatch = NonNullable<SyntheticPenOptions["batch"]>;
// Reuse the activity baseline across strokes in one authorized request. A new
// foreground request still requires a quiet desktop before producing its first contact.
const inputBySignal = new WeakMap<
  AbortSignal,
  {
    target: SyntheticPenTarget;
    input: PenInput;
    targetedMessage: boolean;
    foregroundWindow: number;
    batch?: PenBatch;
    nextStroke: number;
    lock?: WindowDragLock;
  }
>();

function matchesPenActivity(input: PenInput, next: PenActivity) {
  if (next.blocked) return false;
  const { observed, lastDispatch } = input;
  const changedTick = next.tick !== observed.tick;
  if (next.x === observed.x && next.y === observed.y && !changedTick) return true;
  // Win32 sometimes promotes our pen frame to mouse movement. Only allow a
  // movement to its exact screen pixel and input ticks from its settling window.
  if (!lastDispatch || next.x !== lastDispatch.point.x || next.y !== lastDispatch.point.y)
    return false;
  const since = (next.nowTick - lastDispatch.tick) | 0;
  const offset = (next.tick - lastDispatch.tick) | 0;
  return since >= 0 && since <= penSettleMs && (!changedTick || (offset >= 0 && offset <= since));
}

function validTarget(pid: number, windowId: number) {
  return (
    Number.isInteger(pid) &&
    pid > 0 &&
    pid <= 0xffffffff &&
    Number.isSafeInteger(windowId) &&
    windowId > 0
  );
}

export function samePenGeometry(a: SyntheticPenGeometry, b: SyntheticPenGeometry) {
  return (
    a.thread === b.thread &&
    a.dpi === b.dpi &&
    sameRect(a.outer, b.outer) &&
    sameRect(a.client, b.client) &&
    sameRect(a.capture, b.capture) &&
    sameRect(a.desktop, b.desktop)
  );
}

function sameRect(a: PixelRect, b: PixelRect) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function contains(rect: PixelRect, point: Pixel) {
  return (
    point.x >= rect.x &&
    point.y >= rect.y &&
    point.x < rect.x + rect.width &&
    point.y < rect.y + rect.height
  );
}

export async function readSyntheticPenGeometry(pid: number, windowId: number) {
  if (!validTarget(pid, windowId)) return;
  try {
    const pen = await openWindowsPen(pid, windowId);
    try {
      return pen?.window()?.geometry;
    } finally {
      pen?.close();
    }
  } catch {
    return;
  }
}

/** Dispatch one pen contact. Acceptance by Windows is not application readback. */
export async function injectSyntheticPenPath(
  target: SyntheticPenTarget,
  points: readonly PenPoint[],
  options: SyntheticPenOptions,
): Promise<SyntheticPenResult> {
  if (options.signal.aborted) return { status: "refused", code: "cancelled" };
  // Windows can promote pen contact to system mouse movement even on a no-activate window.
  if (!options.foreground) return { status: "refused", code: "background_unavailable" };
  return runWindowsGesture(target, points, options, false);
}

export function dispatchBackgroundPointer(
  target: SyntheticPenTarget,
  points: readonly PenPoint[],
  options: SyntheticPenOptions,
): Promise<SyntheticPenResult> {
  return runWindowsGesture(target, points, options, true);
}

function priorStroke(
  target: SyntheticPenTarget,
  options: SyntheticPenOptions,
  targetedMessage: boolean,
) {
  const prior = inputBySignal.get(options.signal);
  return prior?.targetedMessage === targetedMessage &&
    prior.batch === options.batch &&
    prior.target.pid === target.pid &&
    prior.target.windowId === target.windowId &&
    samePenGeometry(prior.target.geometry, target.geometry) &&
    prior.target.screenshot.width === target.screenshot.width &&
    prior.target.screenshot.height === target.screenshot.height
    ? prior
    : undefined;
}

async function runWindowsGesture(
  target: SyntheticPenTarget,
  points: readonly PenPoint[],
  options: SyntheticPenOptions,
  targetedMessage: boolean,
): Promise<SyntheticPenResult> {
  if (options.signal.aborted) return { status: "refused", code: "cancelled" };
  if (!validTarget(target.pid, target.windowId) || busy)
    return { status: "refused", code: "pointer_unavailable" };
  busy = true;
  let result: SyntheticPenResult | undefined;
  try {
    const previous = priorStroke(target, options, targetedMessage);
    const lock = targetedMessage ? (previous?.lock ?? createWindowDragLock()) : undefined;
    const pen = lock
      ? await openWindowsWindowDrag(target.pid, target.windowId, lock)
      : await openWindowsPen(target.pid, target.windowId);
    if (!pen)
      return {
        status: "refused",
        code: targetedMessage ? "background_unavailable" : "pointer_unavailable",
      };
    try {
      result = await runSyntheticPenPath(
        pen,
        target,
        points,
        options,
        undefined,
        undefined,
        targetedMessage,
        lock,
      );
      return result;
    } finally {
      pen.close();
    }
  } catch {
    inputBySignal.delete(options.signal);
    return result?.status === "refused"
      ? result
      : { status: result ? "interrupted" : "refused", code: "pointer_unavailable" };
  } finally {
    busy = false;
  }
}

function matchesStroke(expected: readonly PenPoint[], actual: readonly PenPoint[]) {
  const origin = expected[0]?.atMs;
  return (
    expected.length === actual.length &&
    expected.every(
      (point, index) =>
        point.x === actual[index].x &&
        point.y === actual[index].y &&
        point.atMs - origin === actual[index].atMs,
    )
  );
}

function mapPenStroke(target: SyntheticPenTarget, points: readonly PenPoint[], offset: number) {
  const { capture, client, desktop } = target.geometry;
  const { width, height } = target.screenshot;
  if (
    points.length < 2 ||
    points.length > maxFrames ||
    points[0]?.atMs !== offset ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > capture.width ||
    height > capture.height
  )
    return;
  const mapped: PenPoint[] = [];
  let lastTime = 0;
  for (const { x, y, atMs } of points) {
    const time = atMs - offset;
    if (
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      !Number.isFinite(time) ||
      x < 0 ||
      y < 0 ||
      x >= width ||
      y >= height ||
      time < lastTime ||
      time > maxDuration
    )
      return;
    const point = {
      atMs: time,
      x: capture.x + Math.floor((x * capture.width) / width),
      y: capture.y + Math.floor((y * capture.height) / height),
    };
    if (!contains(client, point) || !contains(desktop, point)) return;
    mapped.push(point);
    lastTime = time;
  }
  return mapped;
}

export async function runSyntheticPenPath(
  pen: WindowsPen,
  target: SyntheticPenTarget,
  points: readonly PenPoint[],
  options: SyntheticPenOptions,
  now = () => performance.now(),
  sleep = (ms: number, signal: AbortSignal) => delay(ms, undefined, { signal }),
  targetedMessage = false,
  lock?: WindowDragLock,
): Promise<SyntheticPenResult> {
  const { signal, foreground, batch } = options;
  const prior = priorStroke(target, options, targetedMessage);
  inputBySignal.delete(signal);
  const indexInBatch = prior?.nextStroke ?? 0;
  const planned = batch?.[indexInBatch];
  if (batch && (batch.length > maxStrokes || !planned || !matchesStroke(planned, points)))
    return { status: "refused", code: "invalid_path" };
  const screenPoints = mapPenStroke(target, points, 0);
  if (!screenPoints) return { status: "refused", code: "invalid_path" };
  const preflight =
    batch && indexInBatch === 0
      ? batch.map((stroke) => mapPenStroke(target, stroke, stroke[0]?.atMs))
      : [screenPoints];
  if (preflight.some((stroke) => !stroke)) return { status: "refused", code: "invalid_path" };

  let issued = false;
  let contact: Pixel | undefined;
  let failure: SyntheticPenFailure = "pointer_unavailable";
  const fail = (code: SyntheticPenFailure): SyntheticPenResult => ({
    status: issued ? "interrupted" : "refused",
    code,
  });
  try {
    const initial = pen.window();
    if (!initial || !samePenGeometry(initial.geometry, target.geometry)) return fail("stale_frame");
    if (!foreground && !targetedMessage) return fail("background_unavailable");
    const foregroundWindow = initial.foreground;
    if (!foregroundWindow || (foreground && foregroundWindow !== target.windowId))
      return fail("foreground_changed");
    const activity = pen.activity();
    if (prior && prior.foregroundWindow !== foregroundWindow) return fail("foreground_changed");
    const known = prior?.input;
    function allowsBackgroundActivity(next: PenActivity, observed?: PenActivity) {
      if (next.blocked) return false;
      if (contains(target.geometry.outer, next)) {
        return observed
          ? next.tick === observed.tick && next.x === observed.x && next.y === observed.y
          : ((next.nowTick - next.tick) | 0) >= 750;
      }
      // If the target owns the keyboard, activity can conflict even with the mouse outside it.
      return (
        foregroundWindow !== target.windowId ||
        (observed ? next.tick === observed.tick : ((next.nowTick - next.tick) | 0) >= 750)
      );
    }
    if (
      !activity ||
      activity.blocked ||
      !(targetedMessage
        ? allowsBackgroundActivity(activity, known?.observed)
        : known
          ? matchesPenActivity(known, activity)
          : ((activity.nowTick - activity.tick) | 0) >= 750)
    )
      return fail("user_input");
    const input: PenInput = { observed: activity, lastDispatch: known?.lastDispatch };

    function guard(point?: Pixel): SyntheticPenFailure | undefined {
      if (signal.aborted) return "cancelled";
      try {
        options.guard?.();
      } catch {
        return "cancelled";
      }
      const current = pen.window();
      if (!current || !samePenGeometry(initial!.geometry, current.geometry)) return "stale_frame";
      if (current.foreground !== foregroundWindow) return "foreground_changed";
      if (point && !pen.hit(point)) return "target_obscured";
      const next = pen.activity();
      if (
        !next ||
        !(targetedMessage
          ? allowsBackgroundActivity(next, input.observed)
          : matchesPenActivity(input, next))
      )
        return "user_input";
      input.observed = next;
    }

    // Resolve all first-batch points before pressing. Addressed input keeps the
    // same recipient and coordinate mapping through every stroke.
    if (signal.aborted) return fail("cancelled");
    const allPoints = preflight.flatMap((stroke) => stroke!);
    if (!(pen.preflight?.(allPoints) ?? allPoints.every((point) => pen.hit(point))))
      return fail(targetedMessage ? "background_unavailable" : "target_obscured");
    if (!pen.start()) return fail("pointer_unavailable");
    const started = now();
    let lastFrame = -Infinity;
    for (const [index, point] of screenPoints.entries()) {
      const nextFrame = Math.max(started + point.atMs, lastFrame + minFrameInterval);
      let wait = nextFrame - now();
      while (wait > 0) {
        if (contact) {
          const denied = guard(contact);
          if (denied) return fail(denied);
        }
        await sleep(Math.min(wait, guardInterval), signal);
        wait = nextFrame - now();
      }
      const denied = guard(point);
      if (denied) return fail(denied);
      // Treat an attempted down as uncertain and retain its position for cleanup.
      if (index === 0) contact = point;
      issued = true;
      failure = "pointer_injection_failed";
      if (!targetedMessage) input.lastDispatch = { point, tick: input.observed.nowTick };
      if (!pen.send(index === 0 ? "down" : "move", point)) return fail(failure);
      lastFrame = now();
      contact = point;
      options.onPoint?.(point);
    }
    await sleep(minFrameInterval, signal);
    const denied = guard(contact);
    if (denied) return fail(denied);
    if (!targetedMessage) input.lastDispatch = { point: contact!, tick: input.observed.nowTick };
    if (!pen.send("up", contact!)) return fail(failure);
    contact = undefined;
    if (!batch || indexInBatch + 1 < batch.length)
      inputBySignal.set(signal, {
        target,
        input,
        targetedMessage,
        foregroundWindow,
        batch,
        nextStroke: indexInBatch + 1,
        lock,
      });
    return { status: "dispatched" };
  } catch {
    return fail(signal.aborted ? "cancelled" : failure);
  } finally {
    // The backend releases only the existing contact or addressed button press.
    // The caller also tears down the synthetic device even when Windows rejects cancellation.
    if (contact) {
      try {
        pen.send("cancel", contact);
      } catch {
        // Keep the original uncertain result.
      }
    }
  }
}
