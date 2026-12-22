import { verifyNativeWindow } from "../../platform/windows/nativeWindowIdentity.ts";
import { findLocalizedNativeApp } from "../../platform/windows/cua/localizedApps.ts";
import {
  injectSyntheticPenPath,
  readSyntheticPenGeometry,
  samePenGeometry,
  type Pixel,
  type SyntheticPenResult,
} from "../../platform/windows/input/syntheticPointer.ts";
import {
  ComputerObservation,
  DesktopToolError,
  isComputerAuthorizationBlocked,
} from "../../platform/toolContract.ts";
import {
  nativeAppCatalog,
  describeNativeApp,
  isNativeAppName,
  exactNativeApps,
  matchNativeApp,
  nativeLaunchWindowAliases,
} from "./nativeLaunch.ts";
import { effectOutcome, withFollowupCaptureError } from "../observation/outcome.ts";
import {
  type WindowIdentity,
  clean,
  type BoundWindow,
  text,
  type LocalizedWindow,
  idMatches,
  type NativeApprovalBinding,
  nativeIds,
  chromeExecutable,
  rows,
  toWindow,
  number,
  rawImage,
  maxAxElements,
  type Element,
  nativeElements,
  incompleteAx,
  type AxComparison,
  compareAx,
  boundedCaptureJson,
  axElementRow,
  unchangedAxIndexes,
  object,
  uniqueAxControls,
} from "./nativeObservation.ts";
import { connectNativeTransport } from "../../platform/windows/cua/nativeTransport.ts";
import { type ComputerTarget } from "../../platform/computer/target.ts";
import {
  planInput,
  invalid,
  staleAddressRecovery,
  offScreenRecovery,
  selectionReadbackFirstMs,
  pendingSelectionControl,
  selectionRetryStartDeadlineMs,
  selectionReadbackRetryMs,
  selectionRetryTimeoutMs,
  type NativeDispatch,
  isDrag,
  canReadAfterInput,
  pendingSelectionKey,
} from "./nativeInput.ts";
import { type DailyVisualLookup } from "../browser/router.ts";
import { type NativeToolReply } from "../../platform/windows/cua/nativeReply.ts";
import {
  actionReceipt,
  publicCode,
  selectionPostconditionEligible,
  selectionReadbackEligible,
} from "./nativeReceipt.ts";
import { setTimeout as sleep } from "node:timers/promises";
import { markNativeCapture } from "./nativeScreenshot.ts";
import { validateNativeArguments } from "./nativeProtocol.ts";
import { isAbsolute, basename } from "node:path";

type NativeOptions = {
  resolveDriver: (signal: AbortSignal) => Promise<string>;
  verifyWindow?: typeof verifyNativeWindow;
  findLocalizedApp?: typeof findLocalizedNativeApp;
  waitForForegroundIdle?: (signal: AbortSignal) => Promise<boolean>;
  dispatchPointer?: typeof injectSyntheticPenPath;
  dispatchBackgroundPointer?: typeof injectSyntheticPenPath;
  readPointerGeometry?: typeof readSyntheticPenGeometry;
};

const unavailable = () =>
  new ComputerObservation(
    JSON.stringify({
      ok: false,
      code: "hermes_native_unavailable",
      error: "The host could not obtain a compatible local cua-driver.",
    }),
  );

const stopped = () => new DesktopToolError("computer_stopped");
function nativeAppWindowLookup(candidate: ReturnType<typeof nativeAppCatalog>[number]) {
  if (candidate.kind !== "desktop") return;
  const { publisher_identity: app } = describeNativeApp(candidate);
  if (isNativeAppName(app)) return { action: "list_windows", app } as const;
}
const json = (value: unknown, resetScreen = false) =>
  new ComputerObservation(JSON.stringify(value), undefined, resetScreen ? "reset" : undefined);
const refused = (action: unknown, code: string, error: string, resetScreen = false) =>
  json({ ok: false, action, code, error, ...effectOutcome("refused") }, resetScreen);
const appMatches = (window: WindowIdentity, app: unknown) =>
  typeof app !== "string" || !app.trim() || clean(window.app_name).includes(clean(app));
const exactWindowApp = (window: WindowIdentity, app: string) => {
  const name = clean(window.app_name);
  const selector = clean(app);
  return name === selector || (name.endsWith(".exe") && name.slice(0, -4) === selector);
};
const boundAppMatches = (window: BoundWindow, app: unknown) =>
  appMatches(window, app) || clean(text(app)) === window.localized?.selector;
const localizedLookupFailure = "Windows could not verify the exact registered app name.";
const selectExactWindow =
  "Multiple windows match. Use a scoped list_windows to identify the intended window. If the task and available evidence do not resolve the choice and clarify is available, use it before continuing. Recheck the selected window using both PID and window ID before input.";
const screenCapture = (args: Record<string, unknown>) =>
  args.action === "capture" &&
  ["screen", "fullscreen", "full screen", "all"].includes(clean(text(args.app))) &&
  args.pid === undefined &&
  args.window_id === undefined;

async function resolveDriverUntilAborted(options: NativeOptions, signal: AbortSignal) {
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(stopped());
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([options.resolveDriver(signal), cancelled.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export function createNativeSession(options: NativeOptions) {
  const lifetime = new AbortController();
  let active: BoundWindow | undefined;
  const localizedWindows = new WeakMap<WindowIdentity, LocalizedWindow>();
  let transport: ReturnType<typeof connectNativeTransport> | undefined;
  const possiblyStarted = new Set<string>();
  let verifiedLaunch: { aliases: Set<string>; windows: WindowIdentity[] } | undefined;
  let running = false;
  const cachedPlans = new Map<string, { steps: unknown[]; target: ComputerTarget }>();
  const planForWindow = (window: BoundWindow, args: Record<string, unknown>) =>
    planInput(
      window,
      args,
      (args.delivery_mode === "foreground"
        ? options.dispatchPointer
        : options.dispatchBackgroundPointer) !== undefined,
    );

  // Expand before classifying capabilities or presenting a command for approval.
  function prepare(args: Record<string, unknown>) {
    if (args.action !== "sequence" || typeof args.plan_id !== "string" || args.steps !== undefined)
      return args;
    const plan = cachedPlans.get(args.plan_id);
    if (!plan) throw new DesktopToolError("invalid_arguments");
    return { ...args, steps: structuredClone(plan.steps) };
  }

  function close() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    active = undefined;
    verifiedLaunch = undefined;
    cachedPlans.clear();
    transport?.close(running);
  }

  // Allow only known window-local actions through the per-window scheduler.
  // Even background drag can route through global input on Windows. Type/key,
  // modifiers, set_value, and unverified or compound actions also stay desktop-wide.
  function backgroundWindow(args: Record<string, unknown>) {
    if (
      args.delivery_mode === "foreground" ||
      args.bring_to_front === true ||
      args.raise_window === true ||
      (Array.isArray(args.modifiers) && args.modifiers.length > 0) ||
      ![
        "capture",
        "focus_app",
        "click",
        "double_click",
        "right_click",
        "middle_click",
        "scroll",
      ].includes(String(args.action))
    )
      return;
    let pin: Pick<WindowIdentity, "pid" | "window_id"> | undefined;
    if (typeof args.pid === "number" && typeof args.window_id === "number") {
      pin = { pid: args.pid, window_id: args.window_id };
    } else if (
      active &&
      idMatches(active, args) &&
      boundAppMatches(active, args.app) &&
      !screenCapture(args) &&
      args.action !== "focus_app" &&
      (args.action !== "capture" ||
        (args.pid === undefined && args.window_id === undefined && !text(args.app).trim()))
    ) {
      pin = active;
    }
    if (pin) return `${pin.pid}:${pin.window_id}`;
  }

  function invalidateWindow(pin: Pick<WindowIdentity, "pid" | "window_id">) {
    if (active && idMatches(active, pin)) active = undefined;
    if (verifiedLaunch?.windows.some((window) => idMatches(window, pin)))
      verifiedLaunch = undefined;
  }

  function exactExecutable(app: unknown) {
    return isNativeAppName(app) && /\.exe$/i.test(app.trim());
  }

  function windowQuery(args: Record<string, unknown>) {
    return {
      ...(typeof args.app === "string" && args.app.trim() && { app: args.app }),
      ...(args.pid !== undefined && { pid: args.pid }),
      // A named executable can have a minimized main window. Never broaden an
      // unscoped desktop enumeration, and filter executable matches again below.
      on_screen_only: !(
        args.pid !== undefined ||
        args.window_id !== undefined ||
        exactExecutable(args.app)
      ),
    };
  }

  async function listWindows(args: Record<string, unknown>, signal: AbortSignal) {
    return transport!.tool("list_windows", windowQuery(args), signal);
  }

  function discoveryScope(args: Record<string, unknown>) {
    if (args.action === "list_apps")
      return JSON.stringify(["native", "apps", clean(text(args.app)), args.pid ?? null]);
    if (args.action !== "list_windows" || (args.window_title === undefined && launchedWindow(args)))
      return;
    // Scope discovery to this app selector and exact window filter, including registered aliases.
    return JSON.stringify([
      "native",
      "windows",
      windowQuery(args),
      args.window_id ?? null,
      ...(args.window_title !== undefined ? [clean(text(args.window_title))] : []),
    ]);
  }

  function inputPreflight(
    args: Record<string, unknown>,
    dailyLookup?: DailyVisualLookup,
  ): ReturnType<typeof invalid> | undefined {
    const action = args.action;
    if (["wait", "list_apps", "list_windows", "launch_app"].includes(String(action))) return;
    const exact =
      typeof args.pid === "number" && typeof args.window_id === "number"
        ? { pid: args.pid, window_id: args.window_id }
        : undefined;
    const window = active;
    const selected =
      exact ??
      (window && idMatches(window, args) && boundAppMatches(window, args.app) ? window : undefined);
    const daily = selected && dailyLookup?.(selected);
    const wasDaily = !!(selected && window?.dailyObserved && idMatches(window, selected));
    if (action === "capture") {
      if (screenCapture(args) && args.mode === "ax")
        return invalid(
          "Full-screen capture has no accessibility tree. Select a window for AX.",
          "no_accessibility_tree",
        );
      if ((daily || wasDaily) && !exact && !screenCapture(args))
        return invalid(
          "Capture this window using both its PID and window ID.",
          "daily_page_identity_required",
        );
      return;
    }
    if (action === "focus_app" && !text(args.app).trim())
      return invalid("Select the app to focus.");
    if (daily || wasDaily) {
      if (!exact)
        return invalid(
          "Use the exact PID and window ID from a current capture.",
          "daily_page_identity_required",
        );
      if (
        daily?.state !== "confirmed" ||
        !window ||
        !idMatches(window, exact) ||
        window.dailyPage?.generation !== daily.generation ||
        window.dailyPage.instance !== daily.instance
      )
        return invalid(
          "Input requires a fresh capture of the exact verified page. If the page cannot be confirmed, use readback only.",
          "daily_page_capture_required",
        );
    }
    if (action === "focus_app") return;
    if (!window)
      return invalid(
        "Capture the intended window or use focus_app first.",
        "input_target_required",
      );
    const launched = launchedWindow(args);
    if (
      !idMatches(window, args) ||
      !(launched ? stillMatchesLaunch(window, launched) : boundAppMatches(window, args.app))
    )
      return invalid(
        "The request names a different window. Capture the intended window before issuing input.",
        "input_target_mismatch",
      );
    if (action === "sequence" || action === "wait_until") {
      if (daily || wasDaily)
        return invalid(
          "Use the browser tools for a verified Chrome page.",
          "native_window_required",
        );
      if (action === "wait_until") return;
      if (!Array.isArray(args.steps))
        return invalid(
          "The saved action plan could not be expanded for approval.",
          "plan_unavailable",
        );
      for (const step of args.steps as Record<string, unknown>[]) {
        if (step.action === "wait_until") continue;
        // This validates the entire tail (including blocked keys/text and unsupported drag paths)
        // before any input. The symbolic control itself is resolved again immediately before use.
        const check =
          step.selector === undefined
            ? planForWindow(window, step)
            : planForWindow(
                {
                  ...window,
                  elements: new Map([
                    [0, { index: 0, role: "", label: "", axState: {}, token: "validation:0" }],
                  ]),
                },
                { ...step, element: 0 },
              );
        if ("error" in check) return check;
      }
      return;
    }
    const plan = planForWindow(window, args);
    if ("error" in plan) return plan;
  }

  // This classifies only established failures. Do not resolve a driver, enumerate
  // windows, or call a page's revalidator before the user authorizes observation.
  function preflight(args: Record<string, unknown>, dailyLookup?: DailyVisualLookup) {
    const failure = inputPreflight(args, dailyLookup);
    if (!failure) return;
    if (failure.code === "background_unavailable")
      return json({
        ok: false,
        action: args.action,
        ...failure,
        dispatched: false,
        committed: "not_committed",
        ...(args.delivery_mode === "background" && { requested_delivery_mode: "background" }),
        ...effectOutcome(
          "refused",
          args.delivery_mode === undefined
            ? {
                guidance:
                  "If the task permits foreground interaction, verify the same window and request a separate foreground drag with normal approval. This refusal does not authorize that action.",
              }
            : undefined,
        ),
      });
    const recovery = staleAddressRecovery(failure.code, active, args.delivery_mode, args.mode);
    return recovery
      ? json({
          ok: false,
          action: args.action,
          ...failure,
          ...recovery,
          ...effectOutcome("refused"),
        })
      : refused(args.action, failure.code, failure.error);
  }

  async function approvalBinding(
    args: Record<string, unknown>,
    signal: AbortSignal,
    dailyLookup?: DailyVisualLookup,
  ): Promise<NativeApprovalBinding | undefined> {
    if (
      screenCapture(args) ||
      ["launch_app", "list_apps", "list_windows", "wait"].includes(String(args.action))
    )
      return;
    const isInput = args.action !== "capture" && args.action !== "focus_app";
    const launched = launchedWindow(args);
    const bound =
      active && idMatches(active, args) && (launched || boundAppMatches(active, args.app))
        ? active
        : undefined;
    // Input can only go to the active window. A target specified by exact IDs, or a
    // capture with no selector that means the active window, can also be checked.
    const implicit =
      args.pid === undefined && args.window_id === undefined && !text(args.app).trim();
    const pin =
      (isInput || implicit) && bound
        ? nativeIds(bound)
        : typeof args.pid === "number" && typeof args.window_id === "number"
          ? { pid: args.pid, window_id: args.window_id }
          : undefined;
    if (!pin) return;
    const verify = options.verifyWindow ?? verifyNativeWindow;
    const read = async () => {
      signal.throwIfAborted();
      const identity = await verify(pin.pid, pin.window_id).catch(() => undefined);
      signal.throwIfAborted();
      return identity;
    };
    const daily = dailyLookup?.(pin);
    // Clear the prior capture even if the replacement is declined or the
    // implicit OS identity check fails before the driver is reached.
    if (daily && args.action === "capture") active = undefined;
    const identity = await read();
    let invalidated = false;
    let geometry = identity?.geometry;
    const changed = () => {
      invalidated = true;
      invalidateWindow(pin);
      return new DesktopToolError("changed");
    };
    if (
      !identity ||
      (bound?.instance !== undefined &&
        idMatches(bound, pin) &&
        bound.instance !== identity.instance) ||
      (daily?.state === "confirmed" && daily.instance !== identity.instance)
    )
      throw changed();
    const page = daily?.state === "confirmed" ? daily : undefined;
    const contextId = page
      ? page.generation
      : identity.reusable
        ? JSON.stringify(identity.context)
        : undefined;
    const idLabel = `PID ${pin.pid} · HWND ${pin.window_id}`;
    return {
      pin,
      daily,
      nativeChrome: chromeExecutable(identity.label),
      geometry: () => geometry,
      target: {
        id: identity.instance,
        contextId,
        label: page
          ? `Chrome 用户资料 · ${idLabel} · ${new URL(page.url).origin}`
          : `Windows · ${identity.label} · ${idLabel}`,
      },
      ...(!daily &&
        identity.reusable && {
          sessionScope: JSON.stringify(["native", identity.instance, identity.context]),
        }),
      async revalidate() {
        if (invalidated) throw new DesktopToolError("changed");
        const current = await read();
        if (
          !current ||
          current.instance !== identity.instance ||
          (!page && current.context !== identity.context)
        )
          throw changed();
        geometry = current.geometry;
      },
    };
  }

  function launchedWindow(args: Record<string, unknown>) {
    if (args.pid === undefined || args.window_id === undefined) return;
    if (!verifiedLaunch?.aliases.has(clean(text(args.app)))) return;
    return verifiedLaunch.windows.find((window) => idMatches(window, args));
  }

  function stillMatchesLaunch(window: WindowIdentity, launched: WindowIdentity) {
    const driverName = clean(launched.app_name);
    return !!driverName && clean(window.app_name) === driverName && idMatches(window, launched);
  }

  async function readWindowIdentity(window: WindowIdentity, signal: AbortSignal) {
    const verify = options.verifyWindow ?? verifyNativeWindow;
    const identity = await verify(window.pid, window.window_id).catch(() => undefined);
    signal.throwIfAborted();
    return identity;
  }

  function matchesRegistration(
    identity: Awaited<ReturnType<typeof verifyNativeWindow>>,
    localized: Pick<LocalizedWindow, "aumid" | "executable">,
  ) {
    return (
      identity?.aumid?.toLowerCase() === localized.aumid.toLowerCase() &&
      identity.label.toLowerCase() === localized.executable.toLowerCase()
    );
  }

  async function revalidateLocalized(
    window: WindowIdentity,
    localized: LocalizedWindow,
    signal: AbortSignal,
  ) {
    const identity = await readWindowIdentity(window, signal);
    if (!matchesRegistration(identity, localized) || identity?.instance !== localized.instance)
      throw new DesktopToolError("changed");
  }

  async function findWindows(args: Record<string, unknown>, signal: AbortSignal) {
    const launched = launchedWindow(args);
    // Only omit the driver app filter when a verified launch supplied both IDs and the alias.
    const reply = await listWindows(launched ? nativeIds(launched) : args, signal);
    const title = clean(text(args.window_title));
    const onScreenOnly = windowQuery(args).on_screen_only;
    const matchingTitles = new WeakSet<WindowIdentity>();
    const parse = (result: NativeToolReply) =>
      rows(result.state.windows ?? result.state._legacy_windows ?? result.value).flatMap(
        (record) => {
          const windows = toWindow(record);
          // Match the original caption, not the display text truncated by toWindow.
          if (title && typeof record.title === "string" && clean(record.title) === title)
            for (const window of windows) matchingTitles.add(window);
          return windows;
        },
      );
    const matchesTitle = (window: WindowIdentity) =>
      !title || (matchingTitles.has(window) && (!onScreenOnly || window.is_on_screen !== false));
    const windows = parse(reply).filter((window) =>
      launched
        ? stillMatchesLaunch(window, launched)
        : idMatches(window, args) &&
          (exactExecutable(args.app)
            ? exactWindowApp(window, text(args.app))
            : appMatches(window, args.app)),
    );
    const matched = () => windows.filter(matchesTitle);
    const selector = text(args.app, 257).trim();
    if (reply.failed || launched || !isNativeAppName(selector))
      return { reply, windows: matched() };
    const exact = windows.filter((window) => exactWindowApp(window, selector));
    if (exact.length) return { reply, windows: exact.filter(matchesTitle) };
    const localized = await (options.findLocalizedApp ?? findLocalizedNativeApp)(selector, signal);
    signal.throwIfAborted();
    if (localized.status === "not_found") return { reply, windows: matched() };
    if (localized.status !== "found") return { reply, windows: [], issue: localized.status };
    const scoped = await listWindows({ ...args, app: localized.executable }, signal);
    const registered: WindowIdentity[] = [];
    if (scoped.failed) return { reply: scoped, windows: registered };
    for (const window of parse(scoped)) {
      if (!idMatches(window, args) || !matchesTitle(window)) continue;
      const identity = await readWindowIdentity(window, signal);
      if (identity && matchesRegistration(identity, localized)) {
        registered.push(window);
        localizedWindows.set(window, {
          aumid: localized.aumid,
          executable: localized.executable,
          selector: clean(selector),
          instance: identity.instance,
        });
      }
    }
    return { reply: scoped, windows: registered };
  }

  async function readCatalog(signal: AbortSignal) {
    const reply = await transport!.tool("list_apps", {}, signal);
    return { reply, records: reply.state.apps ?? reply.value };
  }

  async function matchInstalledApps(
    records: unknown,
    app: string,
    signal: AbortSignal,
    selected?: string,
  ) {
    const catalog = nativeAppCatalog(records);
    const exact = exactNativeApps(catalog, app);
    if (exact.length)
      return selected ? exact.filter((candidate) => candidate.app_id === selected) : exact;
    if (!isNativeAppName(app)) return matchNativeApp(catalog, app, selected);
    const localized = await (options.findLocalizedApp ?? findLocalizedNativeApp)(app, signal);
    signal.throwIfAborted();
    if (localized.status === "not_found") return matchNativeApp(catalog, app, selected);
    if (localized.status !== "found") return localized.status;
    return catalog.filter(
      (candidate) =>
        candidate.kind === "uwp" &&
        candidate.identity.toLowerCase() === localized.aumid.toLowerCase() &&
        (!selected || candidate.app_id === selected),
    );
  }

  async function windowsForPid(pid: number, signal: AbortSignal) {
    const reply = await listWindows({ pid }, signal);
    if (reply.failed) return;
    return rows(reply.state.windows ?? reply.state._legacy_windows ?? reply.value)
      .flatMap(toWindow)
      .filter((window) => window.pid === pid);
  }

  async function launch(
    args: Record<string, unknown>,
    signal: AbortSignal,
    approval?: () => void,
    dailyLookup?: DailyVisualLookup,
    markDispatched?: () => void,
  ) {
    const app = String(args.app);
    const selected = text(args.app_id, 64) || undefined;
    active = undefined;
    verifiedLaunch = undefined;
    const first = await readCatalog(signal);
    if (first.reply.failed)
      return refused(
        "launch_app",
        "app_catalog_unavailable",
        "The installed apps could not be checked.",
      );
    const matches = await matchInstalledApps(first.records, app, signal, selected);
    if (matches === "unavailable")
      return refused("launch_app", "app_catalog_unavailable", localizedLookupFailure);
    if (matches === "ambiguous")
      return refused(
        "launch_app",
        "app_ambiguous",
        "Several Windows registrations share this exact name. No launch was attempted.",
      );
    if (!matches.length)
      return refused(
        "launch_app",
        selected ? "app_registration_changed" : "app_not_installed",
        selected
          ? "The selected app ID no longer matches an installed registration. List apps again before asking for another approval."
          : "No installed app matches that name in the Windows app catalog.",
      );
    if (matches.length !== 1)
      return json({
        ok: false,
        action: "launch_app",
        code: "app_ambiguous",
        candidates: matches.slice(0, 12).map(describeNativeApp),
        message:
          "Several installed apps match; no launch was attempted. Use the task and candidate details to identify the intended app. If the choice is still necessary and unclear and clarify is available, use it to ask the user to choose before continuing. Then use launch_app with the same app name and selected app_id; the host will recheck the registration and require approval.",
      });
    const candidate = matches[0];

    // Recheck the complete selection just before launch. A changed registration or new alias
    // collision cannot silently substitute a different executable after the user's approval.
    const check = await readCatalog(signal);
    if (check.reply.failed)
      return refused(
        "launch_app",
        "app_catalog_unavailable",
        "The installed apps could not be rechecked.",
      );
    const current = await matchInstalledApps(check.records, app, signal, selected);
    if (current === "unavailable")
      return refused("launch_app", "app_catalog_unavailable", localizedLookupFailure);
    if (current === "ambiguous" || current.length !== 1 || current[0].app_id !== candidate.app_id)
      return refused(
        "launch_app",
        "app_registration_changed",
        "The installed application changed during verification. Recheck the app name before trying again.",
      );

    const verified = current[0];
    let windows = verified.pid ? await windowsForPid(verified.pid, signal) : [];
    if (!windows)
      return refused(
        "launch_app",
        "existing_window_unverified",
        "The installed app has a running process, but its windows could not be checked. No launch was attempted.",
      );
    const reused = windows.length > 0;
    let launchPid = reused ? verified.pid : undefined;
    if (!reused) {
      if (possiblyStarted.has(verified.app_id))
        return refused(
          "launch_app",
          "launch_already_requested",
          "A launch was already requested for this app. Check its running windows before trying again.",
        );
      signal.throwIfAborted();
      let dispatched = false;
      const recovery = nativeAppWindowLookup(verified);
      const launchUnverified = (code: string, message: string, pid?: number) => {
        const lookup = recovery
          ? `For a read-only check, call list_windows with app ${JSON.stringify(recovery.app)} and omit pid. Verify the returned window before acting.`
          : "Use list_windows for a read-only check.";
        const outcome = effectOutcome("unverified", {
          guidance: `${lookup} Do not launch the app again to verify it.`,
        });
        return json(
          {
            ...outcome,
            verdict: { ...outcome.verdict, recommended: "list_windows" },
            ok: code !== "delivery_unknown",
            action: "launch_app",
            verified: false,
            launch_requested: true,
            code,
            ...(pid !== undefined && { pid }),
            ...(recovery && { read_only_lookup: recovery }),
            message,
          },
          true,
        );
      };
      const recoverLostTransport = (error: unknown) => {
        if (
          !dispatched ||
          signal.aborted ||
          !(error instanceof DesktopToolError) ||
          error.code !== "computer_stopped"
        )
          throw error;
        approval?.();
        discardTransport();
      };
      let reply: NativeToolReply;
      try {
        approval?.();
        reply = await transport!.tool("launch_app", verified.route, signal, () => {
          dispatched = true;
          possiblyStarted.add(verified.app_id);
          markDispatched?.();
        });
        approval?.();
      } catch (error) {
        recoverLostTransport(error);
        return launchUnverified(
          "delivery_unknown",
          "The launch was requested, but the host could not verify the outcome.",
        );
      }
      const launchReceipt = actionReceipt("launch_app", reply);
      if (!launchReceipt.ok)
        return json(
          {
            ...launchReceipt,
            code: "launch_failed",
            driver_code: launchReceipt.code,
            message: "The driver did not confirm the launch. Do not launch again to verify it.",
          },
          true,
        );
      const state = reply.state;
      launchPid = number(state.pid);
      const returned = rows(state.windows).flatMap(toWindow);
      if (!launchPid || launchPid < 1)
        return launchUnverified(
          "launch_window_unverified",
          "Launch was requested, but the driver supplied no trustworthy process. The operation may have succeeded.",
        );
      // Independently look up the returned process and any exact receipt HWND. Do not bind an
      // unrelated application with a similar title or retarget to the frontmost window.
      let observed: WindowIdentity[] | undefined;
      try {
        observed = await windowsForPid(launchPid, signal);
        for (let attempt = 0; attempt < 5 && !observed?.length; attempt++) {
          await sleep(250, undefined, { signal });
          observed = await windowsForPid(launchPid, signal);
        }
        approval?.();
      } catch (error) {
        recoverLostTransport(error);
        return launchUnverified(
          "launch_window_unverified",
          "The launch reported a process, but its window could not be checked after the driver stopped.",
          launchPid,
        );
      }
      windows = returned.length
        ? (observed ?? []).filter((window) =>
            returned.some(
              (match) => match.pid === window.pid && match.window_id === window.window_id,
            ),
          )
        : (observed ?? []);
      if (!windows.length)
        return launchUnverified(
          "launch_window_unverified",
          "The process was launched, but its window could not be independently verified.",
          launchPid,
        );
    }
    verifiedLaunch = {
      aliases: new Set(nativeLaunchWindowAliases(verified, app).map(clean).filter(Boolean)),
      windows: windows.slice(0, 25),
    };
    const result = {
      ok: true,
      action: "launch_app",
      verified: true,
      launched: !reused,
      reused_existing: reused,
      app: describeNativeApp(verified),
      pid: launchPid,
      windows: verifiedLaunch.windows.map(nativeIds),
      verdict: { status: "confirmed", recommended: "capture" },
      ...(windows.length > 1 && {
        code: "window_ambiguous",
        message:
          "The verified app has multiple windows. Do not launch again. Use the returned PID and window IDs to scope any list_windows call. Use clarify if available and the task and observations still do not identify the intended window. Recheck the selected PID and window ID before input.",
      }),
    };
    if (windows.length !== 1) return json(result, !reused);
    const window = windows[0];
    active = { ...window, elements: new Map() };
    if (args.capture_after !== true) return json(result, true);
    return followupCapture(
      { ...nativeIds(window), mode: args.mode ?? "som", delivery_mode: args.delivery_mode },
      signal,
      result,
      undefined,
      approval,
      dailyLookup,
    );
  }

  async function selectWindow(args: Record<string, unknown>, signal: AbortSignal) {
    const { reply, windows, issue } = await findWindows(args, signal);
    if (reply.failed) return;
    return issue ?? (windows.length > 1 ? "ambiguous" : windows[0]);
  }

  async function checkExecution(
    approved: NativeApprovalBinding | undefined,
    signal: AbortSignal,
    approval?: () => void,
  ) {
    const guard = () => {
      signal.throwIfAborted();
      approval?.();
    };
    guard();
    await approved?.revalidate();
    if (approved?.daily?.state === "confirmed") {
      await approved.daily.revalidate(signal, guard);
      await approved.revalidate();
    }
    guard();
  }

  async function foregroundBusy(action: unknown, signal: AbortSignal, approval?: () => void) {
    approval?.();
    const idle = (await options.waitForForegroundIdle?.(signal)) === true;
    signal.throwIfAborted();
    approval?.();
    if (!idle)
      return json({
        ok: false,
        action,
        code: "foreground_busy",
        error: "Windows foreground input was busy. No input was dispatched.",
        dispatched: false,
        committed: "not_committed",
        ...effectOutcome("refused", {
          guidance:
            "If foreground input is still needed later, verify the target and request a separate action.",
        }),
      });
  }

  function discardTransport() {
    active = undefined;
    verifiedLaunch = undefined;
    transport?.close();
    transport = undefined;
  }

  async function mutationReceipt(
    action: unknown,
    tool: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    approval?: () => void,
    originalDelivery?: unknown,
    markDispatched?: () => void,
  ) {
    signal.throwIfAborted();
    let dispatched = false;
    try {
      const reply = await transport!.tool(tool, args, signal, () => {
        dispatched = true;
        markDispatched?.();
      });
      approval?.();
      return actionReceipt(action, reply, args.delivery_mode, originalDelivery);
    } catch (error) {
      if (
        !dispatched ||
        signal.aborted ||
        !(error instanceof DesktopToolError) ||
        error.code !== "computer_stopped"
      )
        throw error;
      approval?.();
      discardTransport();
      return actionReceipt(
        action,
        { state: { code: "delivery_unknown" }, failed: true, refused: false },
        args.delivery_mode,
        originalDelivery,
      );
    }
  }

  async function followupCapture(
    args: Record<string, unknown>,
    signal: AbortSignal,
    receipt: Record<string, unknown>,
    approved?: NativeApprovalBinding,
    approval?: () => void,
    dailyLookup?: DailyVisualLookup,
    baseline?: BoundWindow,
    selection?: { key: string; dispatchedAt: number },
    receiveAx?: (frame: BoundWindow) => void,
  ) {
    try {
      return await capture(
        args,
        signal,
        receipt,
        approved,
        approval,
        dailyLookup,
        baseline,
        selection,
        receiveAx,
      );
    } catch (error) {
      if (
        signal.aborted ||
        !(error instanceof DesktopToolError) ||
        (error.code !== "computer_stopped" &&
          error.code !== "changed" &&
          error.code !== "computer_screenshot_invalid")
      )
        throw error;
      active = undefined;
      approval?.();
      if (error.code === "computer_stopped") discardTransport();
      return json(
        withFollowupCaptureError(
          receipt,
          error.code === "changed"
            ? "window_identity_mismatch"
            : error.code === "computer_screenshot_invalid"
              ? error.code
              : "capture_failed",
          "The follow-up capture did not return a usable observation.",
        ),
        true,
      );
    }
  }

  async function capture(
    args: Record<string, unknown>,
    signal: AbortSignal,
    action?: Record<string, unknown>,
    approved?: NativeApprovalBinding,
    approval?: () => void,
    dailyLookup?: DailyVisualLookup,
    baseline?: BoundWindow,
    selection?: { key: string; dispatchedAt: number },
    receiveAx?: (frame: BoundWindow) => void,
    markDispatched?: () => void,
  ) {
    const previous = active;
    active = undefined;
    const mode = args.mode ?? "som";
    let offScreen: Record<string, unknown> | undefined;
    const captureFailure = (code: string, detail: string) => {
      const targetLost = code === "window_identity_mismatch" || code === "window_not_found";
      const context = targetLost
        ? {
            guidance:
              "Use list_windows scoped to the intended app and verify its current PID and window ID before taking further action.",
          }
        : offScreen;
      return action
        ? json(
            {
              ...withFollowupCaptureError(action, code, detail),
              ...(context && { followup_capture: context }),
            },
            true,
          )
        : json(
            {
              ok: false,
              action: "capture",
              code,
              error: detail,
              ...(!approved?.daily && effectOutcome("refused")),
              ...context,
            },
            true,
          );
    };
    // Never interpret partial content on a failed capture as a new input frame.
    const rejectedCapture = (state: Record<string, unknown>) =>
      captureFailure(
        approved?.daily
          ? "capture_failed"
          : (publicCode(state.code) ?? publicCode(state.reason_code) ?? "capture_failed"),
        "The driver did not complete the capture. No observation was delivered.",
      );
    const entireScreen = screenCapture({ ...args, action: "capture" });
    if (entireScreen) {
      if (mode === "ax")
        return refused(
          "capture",
          "no_accessibility_tree",
          "Full-screen capture has no accessibility tree. Select a window for AX.",
        );
      const reply = await transport!.tool(
        "get_desktop_state",
        { max_image_dimension: 1280 },
        signal,
        markDispatched,
      );
      if (reply.failed) return rejectedCapture(reply.state);
      const png = rawImage(reply);
      if (!png)
        return captureFailure("capture_failed", "The driver did not return a desktop screenshot.");
      return new ComputerObservation(
        JSON.stringify({
          mode,
          target: "desktop",
          addressing: { element: false, coordinate: false },
          replaces_previous_observation: true,
          message: "Full-screen capture (image only; no element or input binding).",
        }),
        await markNativeCapture(png, []),
        { key: JSON.stringify(["native", "desktop", mode]) },
      );
    }
    const implicit =
      args.pid === undefined && args.window_id === undefined && !text(args.app).trim();
    const pinned = approved?.pin ?? (implicit && previous ? nativeIds(previous) : undefined);
    const window = await selectWindow(pinned ? { ...args, ...pinned } : args, signal);
    if (window === "unavailable")
      return captureFailure("app_catalog_unavailable", localizedLookupFailure);
    if (window === "ambiguous") return captureFailure("window_ambiguous", selectExactWindow);
    if (!window)
      return captureFailure(
        "window_not_found",
        "The driver could not find that window. Use list_windows to get its current PID and window ID.",
      );
    const daily = dailyLookup?.(window);
    if (
      daily &&
      (!approved?.daily || args.pid !== window.pid || args.window_id !== window.window_id)
    )
      return json(
        {
          ok: false,
          code: "daily_page_identity_required",
          error: "Capture this Chrome window with its exact PID and window ID.",
        },
        true,
      );
    const localized =
      localizedWindows.get(window) ??
      (previous && !text(args.app).trim() && idMatches(previous, window)
        ? previous.localized
        : undefined);
    const checkCapture = async () => {
      try {
        if (localized) await revalidateLocalized(window, localized, signal);
        await checkExecution(approved, signal, approval);
      } catch (error) {
        if (
          signal.aborted ||
          isComputerAuthorizationBlocked(error) ||
          (action && error instanceof DesktopToolError && error.code === "computer_stopped") ||
          (!action && !approved?.daily)
        )
          throw error;
        return approved?.daily
          ? captureFailure(
              "daily_page_changed",
              "The approved Chrome page could not be verified. No observation was delivered.",
            )
          : captureFailure("window_identity_mismatch", "The approved window context changed.");
      }
    };
    const checkBefore = await checkCapture();
    if (checkBefore) return checkBefore;
    const verify = options.verifyWindow ?? verifyNativeWindow;
    const identityBefore = !approved
      ? await verify(window.pid, window.window_id).catch(() => undefined)
      : undefined;
    if (window.is_on_screen === false)
      offScreen = {
        visibility: "off_screen",
        ...(mode !== "ax" && offScreenRecovery(window, args.delivery_mode, dailyLookup)),
      };
    if (offScreen && mode === "vision")
      return captureFailure(
        "capture_failed",
        "The selected window is off screen. No screenshot was captured.",
      );
    const includeScreenshot = mode !== "ax" && !offScreen;
    const geometryBefore = approved?.geometry() ?? identityBefore?.geometry;
    const readGeometry = options.readPointerGeometry;
    // Chrome remains outside the new pointer routes even when no browser tool has
    // bound it, or when a previous browser binding was cleared.
    const nativeChrome = approved?.nativeChrome ?? chromeExecutable(identityBefore?.label);
    const pointerBefore =
      includeScreenshot && geometryBefore && !approved?.daily && !nativeChrome
        ? await readGeometry?.(window.pid, window.window_id)
        : undefined;
    const readWindow = (readSignal: AbortSignal) => {
      readSignal.throwIfAborted();
      approval?.();
      return transport!.tool(
        "get_window_state",
        {
          ...nativeIds(window),
          include_screenshot: includeScreenshot,
          include_accessibility_tree: mode !== "vision",
          ...(mode !== "vision" && { tree_format: "elements", max_elements: maxAxElements }),
          ...(includeScreenshot && { max_image_dimension: 1280 }),
        },
        readSignal,
        ...(markDispatched ? ([markDispatched] as const) : []),
      );
    };
    const verifyReply = ({ state, failed }: NativeToolReply) => {
      if (failed) return rejectedCapture(state);
      if (state.pid !== window.pid || state.window_id !== window.window_id)
        return captureFailure(
          "window_identity_mismatch",
          "The driver did not confirm the selected window's identity.",
        );
      if (
        approved?.daily?.state === "confirmed" &&
        approved.daily.matchesCapture?.(state) === false
      )
        return captureFailure(
          "daily_page_changed",
          "The capture disagreed with the approved page.",
        );
    };
    const waitFor = async (offset: number) => {
      const delay = selection && selection.dispatchedAt + offset - performance.now();
      if (delay && delay > 0) await sleep(delay, undefined, { signal });
    };
    if (selection) {
      await waitFor(selectionReadbackFirstMs);
      const blocked = await checkCapture();
      if (blocked) return blocked;
    }
    let reply = await readWindow(signal);
    const readFailure = verifyReply(reply);
    if (readFailure) return readFailure;
    const pendingControl = selection && pendingSelectionControl(reply.state, selection.key);
    if (selection && pendingControl) {
      // A native tree can be sampled early and still take several hundred ms to arrive.
      // Limit when the retry starts separately from how long it can run.
      const deadline = selection.dispatchedAt + selectionRetryStartDeadlineMs;
      if (performance.now() < deadline) {
        await waitFor(selectionReadbackRetryMs);
        const blocked = await checkCapture();
        if (blocked) return blocked;
        if (performance.now() < deadline) {
          const timeout = AbortSignal.timeout(selectionRetryTimeoutMs);
          const bounded = AbortSignal.any([signal, timeout]);
          try {
            reply = await readWindow(bounded);
          } catch (error) {
            if (
              signal.aborted ||
              !timeout.aborted ||
              !(error instanceof DesktopToolError) ||
              error.code !== "computer_stopped"
            )
              throw error;
            // The timed-out retry closed the transport. Keep the first read as evidence only.
            discardTransport();
            const blocked = await checkCapture();
            if (blocked) return blocked;
            return json(
              {
                ...action,
                mode,
                ...window,
                replaces_previous_observation: true,
                addressing: { element: false, coordinate: false },
                followup_capture: {
                  code: "selection_readback_timeout",
                  first_observation: {
                    role: pendingControl.role,
                    label: pendingControl.label,
                    selected: false,
                  },
                  guidance:
                    "The first read saw this control unselected. The supplemental read timed out. Capture the same window for fresh addresses and selection state.",
                },
              },
              true,
            );
          }
          const retryFailure = verifyReply(reply);
          if (retryFailure) return retryFailure;
        }
      }
    }
    const { state } = reply;
    const elements = mode === "vision" ? new Map<number, Element>() : nativeElements(state);
    const png = includeScreenshot ? rawImage(reply) : undefined;
    const observations =
      mode === "vision"
        ? []
        : rows(state.observations)
            .slice(0, 25)
            .map((entry) => ({ role: text(entry.role, 70), label: text(entry.label, 240) }));
    const indexed = [...elements.values()];
    const entries = Array.isArray(state.elements) ? state.elements : undefined;
    const supportsAx = mode !== "vision" && entries !== undefined;
    const truncated =
      mode !== "vision" &&
      (incompleteAx(state, entries ?? []) ||
        (entries !== undefined && entries.length !== indexed.length));
    const completeAx = supportsAx && !truncated;
    const hasAx =
      (supportsAx && (entries.length === 0 || indexed.length > 0)) ||
      observations.some(({ role, label }) => role || label);
    if (!png && !hasAx) {
      const blocked = await checkCapture();
      if (blocked) return blocked;
      return mode === "ax"
        ? captureFailure(
            "no_accessibility_tree",
            "The driver did not return accessibility data for this window.",
          )
        : captureFailure(
            "capture_failed",
            "The driver did not return a usable observation in the requested mode.",
          );
    }
    // The same approval is rechecked after capture; never compare across instances or browser bindings.
    let comparison: AxComparison | undefined;
    if (baseline) {
      comparison =
        !supportsAx ||
        !baseline.supportsAx ||
        !baseline.instance ||
        !baseline.captureContextId ||
        !approved ||
        baseline.captureContextId !== approved.target.contextId ||
        baseline.instance !== approved.target.id ||
        !idMatches(baseline, window) ||
        approved.daily ||
        baseline.dailyObserved
          ? { status: "unsupported", changes: [] }
          : completeAx && baseline.completeAx
            ? compareAx(baseline.elements.values(), indexed)
            : { status: "incomplete", changes: [] };
    }
    const summary = boundedCaptureJson(
      {
        ...action,
        mode,
        ...window,
        window_title: text(state.window_title) || window.title,
        ...(action && offScreen ? { followup_capture: offScreen } : offScreen),
        ...(approved?.daily?.state === "unverified" && {
          page_input: "observation_only",
          selection_guidance:
            "The host could not verify the selected page. Use this observation as readback only; do not switch routes to send input.",
        }),
        ...(png && { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }),
        elements: indexed.map(axElementRow),
        observations,
        ...(mode !== "ax" && !png && { screenshot_unavailable: true }),
        ...(mode === "som" && !hasAx && { ax_unavailable: true }),
        ...(truncated && { truncated: true }),
      },
      Boolean(png),
      approved?.daily?.state !== "unverified",
      comparison,
      action &&
        mode === "ax" &&
        baseline &&
        comparison &&
        comparison.status !== "incomplete" &&
        comparison.status !== "unsupported"
        ? unchangedAxIndexes(baseline.elements, indexed)
        : undefined,
    );
    const published = indexed.slice(0, summary.elementCount);
    const observation = await markNativeCapture(
      png,
      mode === "som"
        ? published.flatMap(({ index, frame }) => (frame ? [{ index, ...frame }] : []))
        : [],
    );
    signal.throwIfAborted();
    const pointerAfter =
      pointerBefore && observation ? await readGeometry?.(window.pid, window.window_id) : undefined;
    const identityAfter = identityBefore
      ? await verify(window.pid, window.window_id).catch(() => undefined)
      : undefined;
    signal.throwIfAborted();
    const target =
      approved?.target ??
      (identityAfter &&
      identityBefore &&
      identityAfter.instance === identityBefore.instance &&
      identityAfter.context === identityBefore.context
        ? {
            id: identityAfter.instance,
            contextId: identityAfter.reusable ? JSON.stringify(identityAfter.context) : undefined,
          }
        : undefined);
    const checkAfter = await checkCapture();
    if (checkAfter) return checkAfter;
    const result = new ComputerObservation(
      summary.encoded,
      observation,
      observation && target?.contextId
        ? { key: JSON.stringify(["native", target.id, target.contextId, mode]) }
        : "reset",
    );
    active = {
      ...window,
      elements: new Map(published.map((element) => [element.index, element])),
      completeAx: completeAx && published.length === indexed.length,
      supportsAx,
      pixelFrame:
        png && observation
          ? { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
          : undefined,
      revision: number(state.ui_tree_revision),
      geometry:
        geometryBefore === (approved?.geometry() ?? identityAfter?.geometry)
          ? geometryBefore
          : undefined,
      pointerGeometry:
        pointerBefore && pointerAfter && samePenGeometry(pointerBefore, pointerAfter)
          ? pointerBefore
          : undefined,
      instance: localized?.instance ?? target?.id,
      captureContextId: target?.contextId,
      localized,
      capture: text(state.capture_id, 120) || undefined,
      ...(approved?.daily?.state === "confirmed" &&
        (observation || published.length > 0) && { dailyPage: approved.daily }),
      ...(approved?.daily && { dailyObserved: true }),
    };
    if (receiveAx && mode === "ax" && completeAx)
      receiveAx({ ...active, elements, completeAx: true });
    return result;
  }

  function clearFrame(window: BoundWindow): BoundWindow {
    return {
      ...window,
      elements: new Map(),
      completeAx: undefined,
      supportsAx: undefined,
      captureContextId: undefined,
      revision: undefined,
      pixelFrame: undefined,
      capture: undefined,
      geometry: undefined,
      pointerGeometry: undefined,
      dailyPage: undefined,
    };
  }

  const isConfirmedInput = (receipt: {
    ok: boolean;
    verdict: { status: string };
    committed?: string;
  }) =>
    receipt.ok && receipt.verdict.status === "confirmed" && receipt.committed !== "not_committed";

  async function dispatchInput(
    args: Record<string, unknown>,
    window: BoundWindow,
    plan: NativeDispatch,
    signal: AbortSignal,
    approved?: NativeApprovalBinding,
    approval?: () => void,
    deadline?: { signal: AbortSignal; requested: AbortSignal },
    markDispatched?: () => void,
  ) {
    const delivery = args.delivery_mode;
    if (!isDrag(args.action))
      return mutationReceipt(
        args.action,
        plan.tool,
        plan.args,
        signal,
        approval,
        delivery,
        markDispatched,
      );
    if (!approved || !approval || !window.geometry || !idMatches(window, approved.pin))
      throw new DesktopToolError("not_allowed");
    // Both callers verify the target and approval immediately before dispatch (after focus,
    // if requested). Later segments must get their own verification before reading geometry.
    const matchesDragGeometry = () => {
      if (approved.geometry() === window.geometry) return true;
      active = clearFrame(window);
      return false;
    };
    const gesture = plan.gesture;
    if (!gesture) {
      if (!matchesDragGeometry())
        return {
          ok: false,
          action: args.action,
          code: "window_geometry_changed",
          committed: "not_committed",
          ...effectOutcome("refused"),
        };
      return mutationReceipt(
        args.action,
        plan.tool,
        plan.args,
        signal,
        approval,
        delivery,
        markDispatched,
      );
    }
    const foreground = delivery === "foreground";
    const dispatchPointer = foreground
      ? options.dispatchPointer
      : options.dispatchBackgroundPointer;
    if (!dispatchPointer || !window.pointerGeometry || !window.pixelFrame)
      throw new DesktopToolError("not_allowed");
    const route = foreground ? "foreground" : "background";
    const driver = transport!;
    let latest: Pixel | undefined;
    let moved: Pixel | undefined;
    let pending: Promise<void> | undefined;
    let lastUpdate = -Infinity;
    let overlayFailed = false;
    function sendOverlay(final = false) {
      if (!latest || pending || signal.aborted || overlayFailed) return;
      if (moved?.x === latest.x && moved?.y === latest.y) return;
      if (!final && performance.now() - lastUpdate < 50) return;
      moved = latest;
      lastUpdate = performance.now();
      pending = driver
        .moveOverlay(latest.x, latest.y, AbortSignal.any([signal, AbortSignal.timeout(200)]))
        .catch(() => {
          overlayFailed = true;
        })
        .finally(() => {
          pending = undefined;
        });
    }
    const segments: { index: number; ok: boolean; status: string; code?: string }[] = [];
    let completed = 0;
    let attempted = false;
    let acceptedPoint = false;
    const summary = (code?: string) => {
      const canOfferForeground =
        !attempted && !foreground && delivery === undefined && code === "background_unavailable";
      return {
        ok: completed === gesture.length,
        action: args.action,
        code,
        requested_delivery_mode: route,
        ...(attempted && {
          delivery_mode: route,
          path: foreground ? "synthetic_pen" : "window_message",
        }),
        ...(args.action === "drag_path" && {
          path_style: args.path_style ?? "continuous",
          completed,
          total: gesture.length,
          segments,
        }),
        dispatched: completed > 0 || acceptedPoint ? true : attempted ? undefined : false,
        committed: !attempted
          ? "not_committed"
          : completed === gesture.length
            ? "unproven"
            : completed > 0 || acceptedPoint
              ? "partial"
              : "unknown",
        ...effectOutcome(
          attempted ? "unverified" : "refused",
          attempted
            ? {
                guidance:
                  "Windows input dispatch does not prove the effect. Observe the same window. Do not replay this action.",
              }
            : canOfferForeground
              ? {
                  guidance:
                    "If the task permits foreground interaction, verify the same window and request a separate foreground drag with normal approval.",
                }
              : undefined,
        ),
      };
    };
    try {
      for (const [index, stroke] of gesture.entries()) {
        if (index > 0) {
          await pending;
          try {
            if (window.localized) await revalidateLocalized(window, window.localized, signal);
            await checkExecution(approved, signal, approval);
          } catch (error) {
            if (deadline?.signal.aborted && !deadline.requested.aborted)
              return summary("sequence_timeout");
            if (!(error instanceof DesktopToolError) || error.code !== "changed") throw error;
            return summary("window_identity_mismatch");
          }
        }
        if (!matchesDragGeometry()) return summary("window_geometry_changed");
        const offset = stroke[0].atMs;
        let result: SyntheticPenResult;
        try {
          const pointerOptions = {
            foreground,
            signal,
            batch: gesture,
            guard: approval,
            onPoint(point: Pixel) {
              acceptedPoint = true;
              markDispatched?.();
              latest = point;
              sendOverlay();
            },
          };
          result = await dispatchPointer(
            {
              pid: window.pid,
              windowId: window.window_id,
              screenshot: window.pixelFrame,
              geometry: window.pointerGeometry,
            },
            stroke.map((point) => ({ ...point, atMs: point.atMs - offset })),
            pointerOptions,
          );
        } catch (error) {
          // An exception at the platform boundary cannot prove that no frame was accepted.
          attempted = true;
          if (deadline?.signal.aborted && !deadline.requested.aborted)
            return summary("sequence_timeout");
          if (signal.aborted) throw error;
          return summary("pointer_injection_failed");
        }
        if (result.status !== "refused") {
          attempted = true;
          if (!acceptedPoint && result.status === "dispatched") markDispatched?.();
        }
        if (result.status === "dispatched") completed++;
        const code = "code" in result ? result.code : undefined;
        segments.push({ index, ok: result.status === "dispatched", status: result.status, code });
        if (deadline?.signal.aborted && !deadline.requested.aborted)
          return summary("sequence_timeout");
        signal.throwIfAborted();
        approval();
        if (code) return summary(code);
      }
      return summary();
    } finally {
      // Gesture release is completed by the platform before any overlay flush. The
      // overlay never owns a contact and shares the driver's single-flight channel.
      await pending;
      sendOverlay(true);
      await pending;
      if (overlayFailed && transport === driver) discardTransport();
    }
  }

  async function findExactControl(
    window: BoundWindow,
    selector: Record<string, unknown>,
    signal: AbortSignal,
    approved: NativeApprovalBinding,
    approval: () => void,
  ): Promise<{ code: string } | { element?: Element; revision?: number }> {
    active = clearFrame(window);
    if (window.localized) await revalidateLocalized(window, window.localized, signal);
    await checkExecution(approved, signal, approval);
    const reply = await transport!.tool(
      "get_window_state",
      {
        ...nativeIds(window),
        include_screenshot: false,
        include_accessibility_tree: true,
        tree_format: "elements",
        max_elements: maxAxElements,
      },
      signal,
    );
    await checkExecution(approved, signal, approval);
    const state = reply.state;
    if (reply.failed) return { code: "capture_failed" };
    if (state.pid !== window.pid || state.window_id !== window.window_id) {
      active = undefined;
      return { code: "window_identity_mismatch" };
    }
    // Selector uniqueness needs the complete driver walk, regardless of what fits
    // in the user-facing capture. Treat a walk at the cap as incomplete.
    if (!Array.isArray(state.elements) || incompleteAx(state, state.elements))
      return { code: "condition_incomplete" };
    const exact = rows(state.elements).filter(
      (entry) =>
        entry.label === selector.label &&
        (selector.role === undefined || entry.role === selector.role),
    );
    if (exact.length > 1) return { code: "condition_ambiguous" };
    const elements = nativeElements(state);
    const match = exact[0];
    const element = match && elements.get(number(match.element_index) ?? -1);
    if (element && element.token !== match?.element_token) return { code: "condition_ambiguous" };
    return { element, revision: number(state.ui_tree_revision) };
  }

  async function waitUntil(
    args: Record<string, unknown>,
    window: BoundWindow,
    requested: AbortSignal,
    approved: NativeApprovalBinding,
    approval: () => void,
  ) {
    const deadline = AbortSignal.timeout(number(args.timeout_ms) ?? 3000);
    const signal = AbortSignal.any([requested, deadline]);
    try {
      while (true) {
        const match = await findExactControl(
          window,
          object(args.selector),
          signal,
          approved,
          approval,
        );
        if ("code" in match) return { ok: false, code: match.code, ...effectOutcome("refused") };
        if (match.element) return { ok: true, ...effectOutcome("confirmed") };
        await sleep(250, undefined, { signal });
      }
    } catch (error) {
      if (requested.aborted || !deadline.aborted) throw error;
      discardTransport();
      return { ok: false, code: "condition_timeout", ...effectOutcome("refused") };
    }
  }

  async function runSequence(
    args: Record<string, unknown>,
    initialWindow: BoundWindow,
    requested: AbortSignal,
    approved: NativeApprovalBinding,
    approval: () => void,
    dailyLookup?: DailyVisualLookup,
    markDispatched?: () => void,
  ): Promise<ComputerObservation> {
    const planId = typeof args.plan_id === "string" ? args.plan_id : undefined;
    const saved = planId ? cachedPlans.get(planId) : undefined;
    if (
      saved &&
      (saved.target.id !== approved.target.id ||
        saved.target.contextId !== approved.target.contextId)
    )
      return refused(
        "sequence",
        "plan_target_changed",
        "The action plan belongs to a different window context.",
      );
    const steps = args.steps as Record<string, unknown>[];
    const results: Record<string, unknown>[] = [];
    const expectsSelection = steps.some((step) => step.expect_selected === true);
    const sameContext = (frame: BoundWindow) =>
      Boolean(approved.target.contextId) &&
      frame.captureContextId === approved.target.contextId &&
      frame.instance === approved.target.id &&
      idMatches(frame, approved.pin) &&
      !frame.dailyObserved;
    if (expectsSelection && !approved.target.contextId)
      return refused(
        "sequence",
        "condition_context_required",
        "Selection verification requires a reusable native window context.",
      );
    let freshReadback:
      | { frame: BoundWindow; observation: ComputerObservation; baseline?: BoundWindow }
      | undefined;
    let lastCaptureFailed = false;
    let pendingStep: Record<string, unknown> | undefined;
    const deadline = AbortSignal.timeout(30_000);
    const signal = AbortSignal.any([requested, deadline]);
    let attempted: string | undefined;
    let mutating = false;
    let mutated = false;
    const stopWithoutObservation = (receipt: Record<string, unknown>) => {
      if (active) active = clearFrame(active);
      return json(receipt, true);
    };
    const record = (entry: Record<string, unknown>) =>
      results.push({ index: results.length, ...entry });
    const summary = (ok: boolean, code?: string) => {
      const uncertain = results.some((entry) => object(entry.verdict).status === "unverified");
      return {
        ok,
        action: "sequence",
        code,
        completed: results.filter((entry) => entry.ok === true).length,
        total: steps.length,
        steps: results,
        ...effectOutcome(uncertain ? "unverified" : ok ? "confirmed" : "refused"),
        ...(!ok && (mutated || mutating || uncertain) && { do_not_replay: true }),
      };
    };
    const getObservedSelection = (key: string) =>
      freshReadback ? uniqueAxControls(freshReadback.frame.elements.values()).get(key) : undefined;
    const captureSelectionFrame = async (
      baseline?: BoundWindow,
      selection?: { key: string; dispatchedAt: number },
    ) => {
      let observed: BoundWindow | undefined;
      const observation = await followupCapture(
        { ...nativeIds(initialWindow), mode: "ax", delivery_mode: args.delivery_mode },
        signal,
        {},
        approved,
        approval,
        dailyLookup,
        baseline,
        selection,
        (frame) => {
          observed = frame;
        },
      );
      freshReadback =
        observed && sameContext(observed) ? { frame: observed, observation, baseline } : undefined;
      lastCaptureFailed = !freshReadback;
      const payload = object(JSON.parse(observation.text));
      return (
        publicCode(object(payload.followup_capture_error).code) ??
        (object(payload.followup_capture).code === "selection_readback_timeout"
          ? "selection_readback_timeout"
          : undefined)
      );
    };
    const reuseReadback = (receipt: ReturnType<typeof summary> & Record<string, unknown>) => {
      const cached = freshReadback;
      if (args.capture_after !== true || args.mode !== "ax" || !cached) return;
      const payload = object(JSON.parse(cached.observation.text));
      const {
        action: _action,
        elements: _elements,
        observations,
        selected_controls: _selection,
        selected_controls_truncated: _selectionLimit,
        comparison: _comparison,
        changes: _changes,
        addressing: _addressing,
        replaces_previous_observation: _replaces,
        element_format: _format,
        ...metadata
      } = payload;
      const controls = cached.frame.elements;
      const baseline = cached.baseline;
      const rows = [...controls.values()];
      const summary = boundedCaptureJson(
        {
          ...receipt,
          ...metadata,
          elements: rows.map(axElementRow),
          observations: Array.isArray(observations) ? observations : [],
        },
        false,
        true,
        baseline?.completeAx && sameContext(baseline)
          ? compareAx(baseline.elements.values(), rows)
          : undefined,
        baseline?.completeAx && sameContext(baseline)
          ? unchangedAxIndexes(baseline.elements, rows)
          : undefined,
      );
      if (active) {
        const published = rows.slice(0, summary.elementCount);
        active = {
          ...active,
          elements: new Map(published.map((element) => [element.index, element])),
          completeAx: published.length === rows.length,
        };
      }
      return new ComputerObservation(summary.encoded, undefined, "reset");
    };
    const finishStopped = (readAfterUnverifiedStep = false) => {
      const result = summary(false, deadline.aborted ? "sequence_timeout" : undefined);
      const reused = reuseReadback(result);
      if (reused) return reused;
      if (lastCaptureFailed || (freshReadback && args.capture_after !== true))
        return stopWithoutObservation(result);
      if (
        args.capture_after === true &&
        (readAfterUnverifiedStep || (args.mode === "ax" && mutated)) &&
        transport &&
        active &&
        idMatches(active, initialWindow) &&
        !signal.aborted
      )
        return followupCapture(
          {
            ...nativeIds(initialWindow),
            mode: args.mode ?? "som",
            delivery_mode: args.delivery_mode,
          },
          requested,
          result,
          approved,
          approval,
          dailyLookup,
          initialWindow,
        );
      return freshReadback ? stopWithoutObservation(result) : json(result, true);
    };
    try {
      for (const step of steps) {
        attempted = String(step.action);
        mutating = false;
        signal.throwIfAborted();
        if (step.action === "wait_until") {
          freshReadback = undefined;
          const result = await waitUntil(step, initialWindow, signal, approved, approval);
          signal.throwIfAborted();
          record({ action: step.action, ...result });
          if (!result.ok) return finishStopped();
          continue;
        }
        const input =
          args.delivery_mode === "background" ? { ...step, delivery_mode: "background" } : step;
        let addressed = input;
        let fresh: BoundWindow | undefined;
        const selecting = step.expect_selected === true;
        const selector = object(step.selector);
        const key = selecting ? JSON.stringify([selector.role, selector.label]) : undefined;
        if (step.selector !== undefined) {
          const readFailure =
            selecting && !freshReadback ? await captureSelectionFrame() : undefined;
          const frame = freshReadback?.frame;
          let match: { code: string } | { element?: Element; revision?: number };
          if (frame && frame.completeAx && sameContext(frame)) {
            const exact = [...frame.elements.values()].filter((entry) =>
              selector.role !== undefined
                ? entry.comparisonKey === JSON.stringify([selector.role, selector.label])
                : entry.label === selector.label,
            );
            match =
              exact.length > 1
                ? { code: "condition_ambiguous" }
                : { element: exact[0], revision: frame.revision };
            fresh = frame;
          } else if (selecting) {
            match = { code: readFailure ?? "condition_incomplete" };
          } else {
            match = await findExactControl(initialWindow, selector, signal, approved, approval);
          }
          if ("code" in match || !match.element) {
            record({
              action: step.action,
              ok: false,
              code: "code" in match ? match.code : "element_not_found",
              ...(selecting && { postcondition: { status: "unknown" } }),
              ...effectOutcome("refused"),
            });
            return finishStopped();
          }
          if (selecting) {
            if (match.element.axState.selected === true) {
              if (fresh?.localized) await revalidateLocalized(fresh, fresh.localized, signal);
              await checkExecution(approved, signal, approval);
              record({
                action: step.action,
                ok: true,
                postcondition: { status: "already_satisfied", selected: true },
              });
              continue;
            }
            if (match.element.axState.selected !== false) {
              record({
                action: step.action,
                ok: false,
                code: "selection_unknown",
                ...effectOutcome("refused"),
                postcondition: { status: "unknown" },
              });
              return finishStopped();
            }
          }
          addressed = { ...input, element: match.element.index };
          fresh ??= {
            ...clearFrame(initialWindow),
            elements: new Map([[match.element.index, match.element]]),
            revision: match.revision,
          };
        }
        const window = fresh ?? active;
        if (!window || !idMatches(window, initialWindow)) throw new DesktopToolError("changed");
        const plan = planForWindow(window, addressed);
        if ("error" in plan) {
          record({
            action: step.action,
            ok: false,
            code: plan.code,
            ...staleAddressRecovery(plan.code, window, args.delivery_mode, args.mode),
            ...effectOutcome("refused"),
          });
          return finishStopped();
        }
        if (window.localized) await revalidateLocalized(window, window.localized, signal);
        await checkExecution(approved, signal, approval);
        mutating = true;
        freshReadback = undefined;
        lastCaptureFailed = false;
        const result = await dispatchInput(
          input,
          window,
          plan,
          signal,
          approved,
          approval,
          { signal: deadline, requested },
          markDispatched,
        );
        mutating = false;
        if (transport && active) active = clearFrame(window);
        const confirmed = isConfirmedInput(result);
        mutated ||= result.verdict.status !== "refused" || result.do_not_replay === true;
        if (selecting) {
          const eligible =
            selectionPostconditionEligible in result && result[selectionPostconditionEligible];
          const entry = { ...result, action: step.action, ok: false, input_ok: result.ok };
          if (!eligible || !key || !transport) {
            record({ ...entry, postcondition: { status: "unknown" } });
            return finishStopped(canReadAfterInput(step.action, args.mode, result));
          }
          pendingStep = entry;
          const dispatchedAt = performance.now();
          const failure = await captureSelectionFrame(window, { key, dispatchedAt });
          const control = getObservedSelection(key);
          const selected = control?.axState.selected;
          record({
            ...entry,
            ok: selected === true,
            postcondition:
              selected === true
                ? { status: "satisfied", selected }
                : selected === false
                  ? { status: "unsatisfied", selected }
                  : { status: "unknown", ...(typeof failure === "string" && { code: failure }) },
          });
          pendingStep = undefined;
          if (selected !== true) return finishStopped();
          continue;
        }
        record({
          action: step.action,
          ok: confirmed,
          code: result.code,
          ...("reason_code" in result && { reason_code: result.reason_code }),
          ...("dispatch" in result && { dispatch: result.dispatch }),
          committed: result.committed,
          ...("segments" in result && { segments: result.segments }),
          ...(result.do_not_replay && { do_not_replay: true }),
          ...effectOutcome(
            confirmed
              ? "confirmed"
              : result.verdict.status === "confirmed"
                ? "unverified"
                : result.verdict.status,
            result.verdict.guidance ? { guidance: result.verdict.guidance } : undefined,
          ),
        });
        if (!confirmed) return finishStopped(canReadAfterInput(step.action, args.mode, result));
      }
    } catch (error) {
      if (requested.aborted) throw error;
      if (
        pendingStep &&
        (deadline.aborted ||
          (error instanceof DesktopToolError &&
            ["changed", "computer_stopped"].includes(error.code)))
      ) {
        discardTransport();
        const code = deadline.aborted ? "sequence_timeout" : (error as DesktopToolError).code;
        record({ ...pendingStep, postcondition: { status: "unknown", code } });
        return json(summary(false, code), true);
      }
      if (deadline.aborted) {
        discardTransport();
        record({
          action: attempted,
          ok: false,
          code: "sequence_timeout",
          ...effectOutcome(mutating ? "unverified" : "refused"),
        });
        return json(summary(false, "sequence_timeout"), true);
      }
      if (
        !(error instanceof DesktopToolError) ||
        !["changed", "computer_stopped"].includes(error.code)
      )
        throw error;
      if (!results.length && !mutating) throw error;
      discardTransport();
      record({
        action: attempted,
        ok: false,
        code: error.code,
        ...effectOutcome(mutating ? "unverified" : "refused"),
      });
      return json(summary(false), true);
    }
    if (planId && approved.target.contextId !== undefined) {
      if (!cachedPlans.has(planId) && cachedPlans.size >= 8)
        cachedPlans.delete(cachedPlans.keys().next().value!);
      cachedPlans.set(planId, { steps: structuredClone(steps), target: { ...approved.target } });
    }
    const result = { ...summary(true), ...(planId && { plan_saved: cachedPlans.has(planId) }) };
    const reused = reuseReadback(result);
    if (reused) return reused;
    if (freshReadback && args.capture_after !== true) return stopWithoutObservation(result);
    return args.capture_after === true
      ? followupCapture(
          {
            ...nativeIds(initialWindow),
            mode: args.mode ?? "som",
            delivery_mode: args.delivery_mode,
          },
          requested,
          result,
          approved,
          approval,
          dailyLookup,
          initialWindow,
        )
      : json(result, true);
  }

  return {
    close,
    prepare,
    backgroundWindow,
    discoveryScope,
    approvalBinding,
    preflight,
    async call(
      args: Record<string, unknown>,
      requested: AbortSignal,
      approved?: NativeApprovalBinding,
      approval?: () => void,
      dailyLookup?: DailyVisualLookup,
      markDispatched?: () => void,
    ): Promise<ComputerObservation> {
      validateNativeArguments(args);
      if (lifetime.signal.aborted || requested.aborted) throw stopped();
      if (running) throw new DesktopToolError("busy");
      const blocked = preflight(args, dailyLookup);
      if (blocked) return blocked;
      running = true;
      const signal = AbortSignal.any([requested, lifetime.signal]);
      requested.addEventListener("abort", close, { once: true });
      try {
        if (args.action === "wait") {
          await sleep(
            (number(args.seconds) ?? (typeof args.seconds === "number" ? args.seconds : 1)) * 1000,
            undefined,
            { signal },
          );
          return json({ ok: true, action: "wait" });
        }
        if (approved) {
          approval?.();
          await approved.revalidate();
          approval?.();
        }
        if (!transport) {
          const driver = await resolveDriverUntilAborted(options, signal);
          if (signal.aborted) throw stopped();
          if (!driver || !isAbsolute(driver) || basename(driver).toLowerCase() !== "cua-driver.exe")
            return unavailable();
          transport = connectNativeTransport(driver, signal, stopped);
          await transport.ready();
        }
        if (args.action === "sequence" || args.action === "wait_until") {
          if (!active || !approved || !approval || !idMatches(active, approved.pin))
            throw new DesktopToolError("not_allowed");
          if (args.action === "sequence")
            return await runSequence(
              args,
              active,
              signal,
              approved,
              approval,
              dailyLookup,
              markDispatched,
            );
          const result = await waitUntil(args, active, signal, approved, approval);
          return json({ action: "wait_until", ...result }, true);
        }
        if (args.action === "capture")
          return await capture(
            args,
            signal,
            undefined,
            approved,
            approval,
            dailyLookup,
            undefined,
            undefined,
            undefined,
            markDispatched,
          );
        if (args.action === "launch_app")
          return await launch(args, signal, approval, dailyLookup, markDispatched);
        if (args.action === "list_windows") {
          const { reply, windows, issue } = await findWindows(args, signal);
          if (reply.failed) return json(actionReceipt(args.action, reply));
          if (issue === "unavailable")
            return refused(args.action, "app_catalog_unavailable", localizedLookupFailure);
          if (issue === "ambiguous")
            return refused(args.action, "window_ambiguous", selectExactWindow);
          const window = windows.length === 1 ? windows[0] : undefined;
          return json({
            count: Math.min(windows.length, 100),
            windows: windows.slice(0, 100).map((row) => ({
              ...row,
              ...(row.is_on_screen === false && { visibility: "off_screen" }),
            })),
            ...offScreenRecovery(window, args.delivery_mode, dailyLookup),
          });
        }
        if (args.action === "list_apps") {
          const { reply, records } = await readCatalog(signal);
          if (reply.failed) return json(actionReceipt(args.action, reply));
          const selector = text(args.app).trim();
          const matches = selector
            ? await matchInstalledApps(records, selector, signal)
            : nativeAppCatalog(records);
          if (matches === "unavailable")
            return refused(args.action, "app_catalog_unavailable", localizedLookupFailure);
          if (matches === "ambiguous")
            return refused(
              args.action,
              "app_ambiguous",
              "Several Windows registrations share this exact name.",
            );
          const installed = matches.map(describeNativeApp);
          const known = new Set(installed.map((item) => item.pid).filter(Boolean));
          const running = rows(records)
            .filter((item) => item.running === true && !known.has(number(item.pid)))
            .map((item) => ({
              name: text(item.name ?? item.app_name, 256),
              pid: number(item.pid),
              running: true,
            }))
            .filter((item) => !selector || clean(item.name).includes(clean(selector)));
          const apps = [...installed, ...running]
            .filter((item) => args.pid === undefined || item.pid === args.pid)
            .slice(0, 100);
          const candidate =
            matches.length === 1 ? exactNativeApps(matches, selector)[0] : undefined;
          const lookup =
            candidate?.running &&
            apps.length === 1 &&
            "app_id" in apps[0] &&
            apps[0].app_id === candidate.app_id
              ? nativeAppWindowLookup(candidate)
              : undefined;
          return json({ count: apps.length, apps, ...(lookup && { read_only_lookup: lookup }) });
        }
        if (args.action === "focus_app") {
          const previous = active;
          active = undefined;
          if (!text(args.app).trim())
            return refused(args.action, "invalid_arguments", "Select the app to focus.");
          const window = await selectWindow(approved ? { ...args, ...approved.pin } : args, signal);
          if (window === "unavailable")
            return refused(args.action, "app_catalog_unavailable", localizedLookupFailure);
          if (window === "ambiguous")
            return refused(args.action, "window_ambiguous", selectExactWindow);
          if (!window)
            return refused(args.action, "window_not_found", "That app has no matching window.");
          const localized = localizedWindows.get(window);
          if (args.raise_window === true) {
            const selected = !approved ? await readWindowIdentity(window, signal) : undefined;
            const busy = await foregroundBusy(args.action, signal, approval);
            if (busy) return busy;
            if (!approved) {
              const current = await readWindowIdentity(window, signal);
              if (
                !selected ||
                current?.instance !== selected.instance ||
                current.context !== selected.context
              )
                return refused(
                  args.action,
                  "window_identity_mismatch",
                  "The selected window changed before changing focus.",
                );
            }
          }
          if (localized) await revalidateLocalized(window, localized, signal);
          const daily = dailyLookup?.(window);
          if (daily) {
            if (
              daily.state !== "confirmed" ||
              approved?.daily !== daily ||
              previous?.dailyPage !== daily
            )
              return refused(
                args.action,
                "daily_page_capture_required",
                "Capture the exact verified page before changing focus.",
              );
            try {
              await checkExecution(approved, signal, approval);
            } catch (error) {
              if (signal.aborted) throw error;
              return refused(
                args.action,
                "daily_page_changed",
                "The approved page changed before changing focus.",
              );
            }
          }
          if (args.raise_window === true) {
            if (!daily) await checkExecution(approved, signal, approval);
            const receipt = await mutationReceipt(
              args.action,
              "bring_to_front",
              nativeIds(window),
              signal,
              approval,
              args.delivery_mode,
              markDispatched,
            );
            if (!receipt.ok) return json(receipt, true);
            active = {
              ...window,
              elements: new Map(),
              instance: localized?.instance ?? approved?.target.id,
              localized,
              ...(daily && { dailyObserved: true }),
            };
            if (daily && args.capture_after !== true) {
              try {
                await checkExecution(approved, signal, approval);
              } catch (error) {
                active = undefined;
                if (signal.aborted) throw error;
                return json(
                  withFollowupCaptureError(
                    receipt,
                    "daily_page_changed",
                    "The exact page could not be verified after the focus request. No new observation was delivered.",
                  ),
                  true,
                );
              }
            }
            return args.capture_after === true
              ? await followupCapture(
                  {
                    ...nativeIds(window),
                    mode: args.mode ?? "som",
                    delivery_mode: args.delivery_mode,
                  },
                  signal,
                  receipt,
                  approved,
                  approval,
                  dailyLookup,
                )
              : json(receipt, true);
          }
          active = daily
            ? previous
            : {
                ...window,
                elements: new Map(),
                instance: localized?.instance ?? approved?.target.id,
                localized,
              };
          const result = {
            ok: true,
            action: args.action,
            message: "Selected the background input target without changing foreground focus.",
            ...window,
          };
          return args.capture_after === true
            ? await followupCapture(
                {
                  ...nativeIds(window),
                  mode: args.mode ?? "som",
                  delivery_mode: args.delivery_mode,
                },
                signal,
                result,
                approved,
                approval,
                dailyLookup,
              )
            : json(result, true);
        }
        const window = active;
        if (!window)
          return refused(
            args.action,
            "input_target_required",
            "Capture the intended window or use focus_app first.",
          );
        const launched = launchedWindow(args);
        if (
          !idMatches(window, args) ||
          !(launched ? stillMatchesLaunch(window, launched) : boundAppMatches(window, args.app))
        )
          return refused(
            args.action,
            "input_target_mismatch",
            "The request names a different window. Capture the intended window before issuing input.",
          );
        const daily = dailyLookup?.(window);
        const page = approved?.daily?.state === "confirmed" ? approved.daily : undefined;
        if (
          (daily || window.dailyObserved) &&
          (!page || page !== daily || window.dailyPage !== page)
        )
          return refused(
            args.action,
            "daily_page_capture_required",
            "The page binding changed. Capture the exact verified page before sending input.",
          );
        const plan = planForWindow(window, args);
        if ("error" in plan) return refused(args.action, plan.code, plan.error);
        if (launched) {
          const { reply, windows } = await findWindows(args, signal);
          if (reply.failed || windows.length !== 1) {
            active = undefined;
            return refused(
              args.action,
              "input_target_mismatch",
              "The launch target could not be verified again. Capture the intended window before issuing input.",
            );
          }
        }
        let preliminaryFocus:
          | { status: ReturnType<typeof actionReceipt>["verdict"]["status"] }
          | undefined;
        const checkDispatch = async () => {
          try {
            if (window.localized) await revalidateLocalized(window, window.localized, signal);
            await checkExecution(approved, signal, approval);
          } catch (error) {
            active = undefined;
            if (!page || signal.aborted || isComputerAuthorizationBlocked(error)) throw error;
            return json(
              {
                ok: false,
                action: args.action,
                code: "daily_page_changed",
                error: "The approved Chrome page could not be verified. No input was dispatched.",
                verdict: { status: "refused" },
                ...(preliminaryFocus && {
                  preliminary_focus: preliminaryFocus,
                  dispatched: false,
                  committed: "not_committed",
                  do_not_replay: true,
                }),
              },
              true,
            );
          }
        };
        if (args.delivery_mode === "foreground") {
          const busy = await foregroundBusy(args.action, signal, approval);
          if (busy) return busy;
        }
        if (args.bring_to_front === true) {
          const checkBeforeFocus = await checkDispatch();
          if (checkBeforeFocus) return checkBeforeFocus;
          const focused = await mutationReceipt(
            "bring_to_front",
            "bring_to_front",
            nativeIds(window),
            signal,
            approval,
            args.delivery_mode,
            markDispatched,
          );
          if (!focused.ok) {
            active = undefined;
            return json(focused, true);
          }
          preliminaryFocus = { status: focused.verdict.status };
        }
        const checkBeforeInput = await checkDispatch();
        if (checkBeforeInput) return checkBeforeInput;
        const input = await dispatchInput(
          args,
          window,
          plan,
          signal,
          approved,
          approval,
          undefined,
          markDispatched,
        );
        const dispatchedAt = performance.now();
        const receipt =
          preliminaryFocus && !isConfirmedInput(input)
            ? { ...input, preliminary_focus: preliminaryFocus, do_not_replay: true as const }
            : input;
        if (!transport || !active) return json(receipt, true);
        // Input consumes the observation. A page-bound action needs a new verified capture;
        // a native window can still address non-positional input without element or pixel data.
        active = clearFrame(window);
        if (
          args.capture_after === true &&
          (receipt.ok || canReadAfterInput(args.action, args.mode, receipt))
        ) {
          const key =
            selectionReadbackEligible in receipt && receipt[selectionReadbackEligible]
              ? pendingSelectionKey(args, window, approved)
              : undefined;
          return await followupCapture(
            { ...nativeIds(window), mode: args.mode ?? "som", delivery_mode: args.delivery_mode },
            signal,
            receipt,
            approved,
            approval,
            dailyLookup,
            window,
            key ? { key, dispatchedAt } : undefined,
          );
        }
        return json(receipt);
      } catch (error) {
        if (error instanceof DesktopToolError && error.code === "changed") throw error;
        close();
        if (error instanceof DesktopToolError) throw error;
        throw stopped();
      } finally {
        requested.removeEventListener("abort", close);
        running = false;
      }
    },
  };
}
